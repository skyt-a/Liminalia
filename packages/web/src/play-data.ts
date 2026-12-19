/**
 * 「テストプレイのセーブデータを削除…」（Studio の「…」メニューおよび ⌘K）の実行モジュール。
 * テストプレイ用プレイヤーはゲーム側オリジンで動作するため、Studio は非表示 iframe でゲーム側オリジンの play-data.html（runPlayDataPage）を開いて削除を実行する。
 * セーブストア（system/idb-store.ts の IndexedDB および旧版・未フラッシュ分の localStorage）から
 * キーが "liminalia:<プロジェクトID>:" で始まるエントリ（セーブ、既読、解放状態、コンフィグ）のみを削除し、Studio 設定（"liminalia.studio." 等）には触れない。
 * 起動中のテストプレイ画面には削除したキーを BroadcastChannel で通知してメモリ上のキャッシュからも消去する。
 */

/** idb-store.ts と共通の DB・ストア・ジャーナル名（test/play-data.test.ts で整合性を検証）。 */
export const PLAY_DB = "liminalia";
export const PLAY_DB_STORE = "saves";
export const PLAY_JOURNAL = "liminalia-journal";
export const PLAY_CHANNEL = "liminalia-saves";

export interface PlayDataStores {
  /** IndexedDB ストア操作インターフェース（非対応または未作成時は null）。 */
  idb: { keys(): Promise<string[]>; remove(keys: string[]): Promise<void>; close(): void } | null;
  local: Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length"> | null;
  /** 開いているテストプレイタブへキー削除をブロードキャストする関数。 */
  post(message: { key: string; value: null }): void;
}

/** 指定プロジェクトのテストプレイ用セーブデータをすべて削除し、削除したキー件数を返す。 */
export async function clearPlayData(projectId: string, stores: PlayDataStores): Promise<number> {
  const prefix = `liminalia:${projectId}:`;
  const removed = new Set<string>();
  if (stores.idb) {
    try {
      const keys = (await stores.idb.keys()).filter((k) => k.startsWith(prefix));
      await stores.idb.remove(keys);
      for (const k of keys) removed.add(k);
    } finally {
      stores.idb.close();
    }
  }
  const ls = stores.local;
  if (ls) {
    const keys: string[] = [];
    for (let i = 0; i < ls.length; i++) {
      const k = ls.key(i);
      if (k?.startsWith(prefix)) keys.push(k);
    }
    for (const k of keys) {
      ls.removeItem(k);
      removed.add(k);
    }
    // IndexedDB への反映前に残っている localStorage 上のジャーナルからも該当プロジェクト分を除去する
    try {
      const journal = JSON.parse(ls.getItem(PLAY_JOURNAL) ?? "null") as Record<string, unknown> | null;
      if (journal) {
        const rest = Object.fromEntries(Object.entries(journal).filter(([k]) => !k.startsWith(prefix)));
        for (const k of Object.keys(journal)) if (k.startsWith(prefix)) removed.add(k);
        if (Object.keys(rest).length === 0) ls.removeItem(PLAY_JOURNAL);
        else ls.setItem(PLAY_JOURNAL, JSON.stringify(rest));
      }
    } catch {
      // 破損したジャーナル JSON は残さずキーごと削除する
      ls.removeItem(PLAY_JOURNAL);
    }
  }
  for (const key of removed) stores.post({ key, value: null });
  return removed.size;
}

/** ブラウザの実ストレージ接続を構築する。IndexedDB が未作成の場合は新規作成せずスキップする。 */
export async function browserPlayDataStores(): Promise<PlayDataStores> {
  let local: PlayDataStores["local"] = null;
  try {
    local = globalThis.localStorage ?? null;
  } catch {
    // ストレージ制限環境等で localStorage にアクセスできない場合は IndexedDB のみ削除対象とする
    local = null;
  }
  const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(PLAY_CHANNEL);
  return {
    idb: await openPlayDb(),
    local,
    post: (m) => channel?.postMessage(m),
  };
}

async function openPlayDb(): Promise<PlayDataStores["idb"]> {
  if (typeof indexedDB === "undefined") return null;
  // indexedDB.databases() 非対応ブラウザでは既存 DB がある前提で open を試みる
  const list = await indexedDB.databases?.().catch(() => null);
  if (list && !list.some((d) => d.name === PLAY_DB)) return null;
  const db = await new Promise<IDBDatabase | null>((resolve) => {
    const r = indexedDB.open(PLAY_DB);
    // DB が未作成で upgradeneeded が発火した場合はトランザクションを中断して新規作成を防ぐ
    r.onupgradeneeded = () => r.transaction?.abort();
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => resolve(null);
    r.onblocked = () => resolve(null);
  });
  if (!db) return null;
  if (!db.objectStoreNames.contains(PLAY_DB_STORE)) {
    db.close();
    return null;
  }
  const request = <T>(r: IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  return {
    keys: async () => (await request(db.transaction(PLAY_DB_STORE).objectStore(PLAY_DB_STORE).getAllKeys())).map(String),
    remove: (keys) =>
      new Promise<void>((resolve, reject) => {
        if (keys.length === 0) return resolve();
        const tx = db.transaction(PLAY_DB_STORE, "readwrite");
        const store = tx.objectStore(PLAY_DB_STORE);
        for (const k of keys) store.delete(k);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      }),
    close: () => db.close(),
  };
}

/**
 * play-data.html のエントリ処理（ゲーム側オリジン、?project=<id>）。meta[name="liminalia-origins"] から親 Studio のオリジンを解決したうえで
 * セーブデータを削除し、結果（liminalia:play-data-cleared）を親フレームへ postMessage する（開発サーバー限定、製品ビルドには含まれない）。
 */
export async function runPlayDataPage(): Promise<void> {
  const id = new URLSearchParams(location.search).get("project");
  const meta = document.querySelector<HTMLMetaElement>('meta[name="liminalia-origins"]');
  let parentOrigin = location.origin;
  try {
    const o = meta ? (JSON.parse(meta.content) as { studio?: number }) : null;
    if (o && Number.isInteger(o.studio)) parentOrigin = `${location.protocol}//${location.hostname}:${o.studio}`;
  } catch {
    // オリジン情報のパースに失敗した場合は同一オリジンの親フレームにのみ応答する
  }
  if (window.parent === window) return;
  const reply = (m: { type: "liminalia:play-data-cleared"; count: number | null; error?: string }) => window.parent.postMessage(m, parentOrigin);
  if (!id || !/^[\w.-]+$/.test(id)) return reply({ type: "liminalia:play-data-cleared", count: null, error: "project" });
  try {
    reply({ type: "liminalia:play-data-cleared", count: await clearPlayData(id, await browserPlayDataStores()) });
  } catch (e) {
    reply({ type: "liminalia:play-data-cleared", count: null, error: e instanceof Error ? e.message : String(e) });
  }
}
