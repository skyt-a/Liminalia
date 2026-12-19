import type { KeyValueStore } from "./storage.ts";

/**
 * Web ブラウザ版および iOS アプリ版の IndexedDB セーブストレージ実装。
 * localStorage は容量上限が約 5MB と小さくサムネイル付きセーブ数十枠で枯渇するため、大容量の IndexedDB をバックエンドに使用する。
 *
 * アーキテクチャは Android 版（SharedPreferences）やデスクトップ版（ファイル）と同様のメモリキャッシュ同期方式:
 * 起動時に対象プロジェクトの全エントリをメモリへ読み込み、以降の読み書きはインメモリ Map で同期応答しつつ（KeyValueStore 互換）、書き込み分を非同期で IndexedDB へ反映する。
 * - 旧バージョンが localStorage に保存したデータ（"liminalia:<プロジェクトID>:" 接頭辞）は、起動時に検出して IndexedDB へ移行・削除する
 * - 非同期書き込み完了前のページ終了に備え、バックグラウンド中に書き込まれた値および pagehide 時点で未完了の値は localStorage の JOURNAL キーにも退避し、次回起動時に IndexedDB へ取り込む
 * - 同一プロジェクトを複数タブで開いている場合は BroadcastChannel で更新を通知し、インメモリキャッシュを同期する
 * - 初回のスロットセーブ時に navigator.storage.persist() でストレージの永続化をブラウザへ要求する
 */

const DB_NAME = "liminalia";
const DB_STORE = "saves";
/** 未フラッシュの書き込みを退避する localStorage キー（キー → 値のマップ。削除は null）。 */
export const JOURNAL = "liminalia-journal";
const CHANNEL = "liminalia-saves";

/** オープン済みの IndexedDB ストア。同期 KeyValueStore にフラッシュ待機（flush）と非同期書き込みエラー通知（onError）を追加したもの。 */
export interface IndexedStore extends KeyValueStore {
  readonly length: number;
  key(index: number): string | null;
  /** 現在保留中の全書き込みが IndexedDB へ反映されるまで待機する（書き込み失敗分は JOURNAL に退避される）。 */
  flush(): Promise<void>;
  /** 容量不足等で IndexedDB への書き込みに失敗した際に呼ばれるコールバック。 */
  onError: ((error: unknown) => void) | null;
}

/** テスト時に差し替え可能なブラウザ API 環境依存オブジェクト。 */
export interface IndexedStoreEnv {
  indexedDB: IDBFactory;
  localStorage?: Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length"> | null;
  /** ページがバックグラウンド状態か返す関数（バックグラウンド中の書き込みは即座に JOURNAL へも退避する）。 */
  hidden?: () => boolean;
  /** ページ離脱時（pagehide）のフック登録関数。 */
  onLeave?: (listener: () => void) => void;
  /** 複数タブ間で書き込みを同期するチャネル（BroadcastChannel ラッパー）。 */
  channel?: { post(message: unknown): void; listen(listener: (message: unknown) => void): void } | null;
  persist?: (() => Promise<unknown>) | null;
}

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB の書き込みが取り消されました"));
  });
}

function openDb(factory: IDBFactory): Promise<IDBDatabase> {
  const r = factory.open(DB_NAME, 1);
  r.onupgradeneeded = () => {
    if (!r.result.objectStoreNames.contains(DB_STORE)) r.result.createObjectStore(DB_STORE);
  };
  return request(r);
}

/**
 * IndexedDB を開き、キーが prefixes のいずれかで始まるエントリ（現プロジェクトおよび引き継ぎ対象プロジェクト分）をメモリへ読み込む。
 * 旧バージョンの localStorage エントリと未反映ジャーナル（JOURNAL）をマージ・移行したうえでストアを返す。
 * IndexedDB を利用できない環境では null を返す（呼び出し側で localStorage にフォールバックする）。
 */
export async function openIndexedStore(prefixes: readonly string[], env: IndexedStoreEnv): Promise<IndexedStore | null> {
  let db: IDBDatabase;
  try {
    db = await openDb(env.indexedDB);
  } catch {
    // IndexedDB をオープンできない環境では null を返す（呼び出し側が localStorage へフォールバック）
    return null;
  }
  const map = new Map<string, string>();
  const ours = (k: string) => prefixes.some((p) => k.startsWith(p));
  try {
    const tx = db.transaction(DB_STORE, "readonly");
    const store = tx.objectStore(DB_STORE);
    for (const prefix of prefixes) {
      const range = IDBKeyRange.bound(prefix, `${prefix}￿`);
      const [keys, values] = await Promise.all([request(store.getAllKeys(range)), request(store.getAll(range))]);
      keys.forEach((k, i) => {
        if (typeof k === "string" && typeof values[i] === "string") map.set(k, values[i]);
      });
    }
  } catch {
    // 初期読み込みに失敗した場合は DB を閉じて null を返す（呼び出し側が localStorage へフォールバック）
    db.close();
    return null;
  }

  const ls = env.localStorage ?? null;
  // 旧バージョンの localStorage 保存データと未反映ジャーナル（JOURNAL）を収集して取り込む
  const incoming = new Map<string, string | null>();
  const legacy: string[] = [];
  try {
    for (let i = 0; ls && i < ls.length; i++) {
      const k = ls.key(i);
      if (k && ours(k)) legacy.push(k);
    }
    for (const k of legacy) {
      const v = ls!.getItem(k);
      if (v !== null) incoming.set(k, v);
    }
    const journal = JSON.parse(ls?.getItem(JOURNAL) ?? "null") as Record<string, string | null> | null;
    if (journal && typeof journal === "object") for (const [k, v] of Object.entries(journal)) if (ours(k) && (typeof v === "string" || v === null)) incoming.set(k, v);
  } catch {
    // localStorage の読み取りや JSON パースに失敗した場合は移行をスキップする
  }
  if (incoming.size > 0) {
    try {
      const tx = db.transaction(DB_STORE, "readwrite");
      const store = tx.objectStore(DB_STORE);
      for (const [k, v] of incoming) {
        if (v === null) store.delete(k);
        else store.put(v, k);
      }
      await done(tx);
      for (const [k, v] of incoming) {
        if (v === null) map.delete(k);
        else map.set(k, v);
      }
      for (const k of legacy) ls?.removeItem(k);
      dropJournal(ls, ours);
    } catch (e) {
      // IndexedDB への移行書き込みに失敗した場合は localStorage 側に残して次回起動時に再試行し、今回のメモリキャッシュには反映する
      console.warn("前のセーブを IndexedDB へ移せません", e);
      for (const [k, v] of incoming) {
        if (v === null) map.delete(k);
        else map.set(k, v);
      }
    }
  }

  /** IndexedDB トランザクション未開始の保留中書き込み（キー → 値。削除は null）。 */
  const pending = new Map<string, string | null>();
  /** 現在 IndexedDB へ書き込み実行中のエントリ。 */
  const writing = new Map<string, string | null>();
  let scheduled: Promise<void> | null = null;
  let journaled = false;
  let asked = false;

  const unsaved = () => new Map([...writing, ...pending]);
  /** 未完了の書き込みエントリを localStorage の JOURNAL に退避する（未完了分が空なら JOURNAL キーを削除）。 */
  const writeJournal = () => {
    if (!ls) return;
    const rest = unsaved();
    try {
      // 別プロジェクトの未反映ジャーナルエントリは維持する
      const others = Object.fromEntries(Object.entries((JSON.parse(ls.getItem(JOURNAL) ?? "null") as Record<string, string | null> | null) ?? {}).filter(([k]) => !ours(k)));
      const all = { ...others, ...Object.fromEntries(rest) };
      if (Object.keys(all).length === 0) ls.removeItem(JOURNAL);
      else ls.setItem(JOURNAL, JSON.stringify(all));
      journaled = rest.size > 0;
    } catch {
      // localStorage 容量超過等でジャーナル退避に失敗した場合は無視する（IndexedDB 側への書き込みは進行中）
    }
  };

  const store: IndexedStore = {
    onError: null,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
      queue(k, v);
      if (!asked && k.includes(":slot:")) {
        asked = true;
        // ストレージ永続化リクエストはベストエフォートで行う（拒否されても通常のセーブ保存は可能）
        void env.persist?.()?.catch?.(() => undefined);
      }
    },
    removeItem: (k) => {
      if (!map.has(k)) return;
      map.delete(k);
      queue(k, null);
    },
    get length() {
      return map.size;
    },
    key: (i) => [...map.keys()][i] ?? null,
    flush: async () => {
      while (scheduled) await scheduled;
    },
  };

  const queue = (k: string, v: string | null) => {
    pending.set(k, v);
    env.channel?.post({ key: k, value: v });
    if (env.hidden?.()) writeJournal();
    scheduled ??= Promise.resolve().then(write);
  };

  /** 保留中の更新を単一の IndexedDB トランザクションでまとめて書き込む。書き込み中に追加された更新があれば完了後に続けて処理する。 */
  const write = async (): Promise<void> => {
    const batch = new Map(pending);
    pending.clear();
    for (const [k, v] of batch) writing.set(k, v);
    try {
      const tx = db.transaction(DB_STORE, "readwrite");
      const os = tx.objectStore(DB_STORE);
      for (const [k, v] of batch) {
        if (v === null) os.delete(k);
        else os.put(v, k);
      }
      await done(tx);
      for (const [k, v] of batch) if (writing.get(k) === v) writing.delete(k);
    } catch (e) {
      // 書き込み失敗時は未反映分を JOURNAL に退避し、エラーコールバックへ通知する
      console.warn("セーブを書き込めません", e);
      writeJournal();
      for (const k of batch.keys()) writing.delete(k);
      store.onError?.(e);
    }
    if (journaled) writeJournal();
    if (pending.size > 0) return write();
    scheduled = null;
  };

  env.onLeave?.(() => {
    if (pending.size > 0 || writing.size > 0) writeJournal();
  });
  if (env.channel) {
    // 別タブで行われた更新をメモリキャッシュへ反映する（IndexedDB への書き込み自体は送信元タブが行う）
    env.channel.listen((message) => {
      const m = message as { key?: unknown; value?: unknown } | null;
      if (!m || typeof m.key !== "string" || !ours(m.key)) return;
      if (typeof m.value === "string") map.set(m.key, m.value);
      else if (m.value === null) map.delete(m.key);
    });
  }
  return store;
}

function dropJournal(ls: IndexedStoreEnv["localStorage"], ours: (k: string) => boolean): void {
  if (!ls) return;
  try {
    const journal = JSON.parse(ls.getItem(JOURNAL) ?? "null") as Record<string, string | null> | null;
    if (!journal) return;
    const rest = Object.fromEntries(Object.entries(journal).filter(([k]) => !ours(k)));
    if (Object.keys(rest).length === 0) ls.removeItem(JOURNAL);
    else ls.setItem(JOURNAL, JSON.stringify(rest));
  } catch {
    // ジャーナル JSON が破損している場合はジャーナルキーごと削除する（IndexedDB 側の確定済みデータは維持される）
    ls.removeItem(JOURNAL);
  }
}

/** 実ブラウザの IndexedDB / localStorage / BroadcastChannel を束ねてストアを開く（IndexedDB 非対応時は null）。 */
export async function openBrowserIndexedStore(prefixes: readonly string[]): Promise<IndexedStore | null> {
  if (typeof indexedDB === "undefined") return null;
  let ls: Storage | null = null;
  try {
    ls = globalThis.localStorage ?? null;
  } catch {
    // ブラウザ設定等で localStorage アクセスが拒否された場合はジャーナル退避なしで動作させる
    ls = null;
  }
  let bc: BroadcastChannel | null = null;
  try {
    bc = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(CHANNEL);
  } catch {
    // BroadcastChannel 非対応環境ではタブ間同期なしで動作させる
    bc = null;
  }
  const channel = bc ? { post: (m: unknown) => bc.postMessage(m), listen: (fn: (m: unknown) => void) => bc.addEventListener("message", (e) => fn(e.data)) } : null;
  return openIndexedStore(prefixes, {
    indexedDB,
    localStorage: ls,
    hidden: () => typeof document !== "undefined" && document.visibilityState === "hidden",
    onLeave: (listener) => window.addEventListener("pagehide", listener),
    channel,
    persist: async () => {
      const storage = navigator.storage;
      if (!storage?.persist) return;
      if (await storage.persisted?.()) return;
      await storage.persist();
    },
  });
}
