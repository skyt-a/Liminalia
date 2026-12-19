/** IndexedDB の薄いラッパー。blobs ストアは sha → バイナリデータ、overlay ストアは "ワークスペース\\0パス" → ローカル変更差分、kv ストアは汎用設定を保持する。 */
export interface OverlayRecord {
  deleted: boolean;
  data: Uint8Array | null;
  sha: string | null;
  size: number;
  mtimeMs: number;
}

let opened: Promise<IDBDatabase> | null = null;
/** 現在有効な DB 接続（クローズ済み接続と区別するために保持）。 */
let live: IDBDatabase | null = null;

/** クローズされた DB 接続のキャッシュを破棄し、次回アクセス時に再接続させる。 */
function forget(db: IDBDatabase): void {
  if (live !== db) return;
  live = null;
  opened = null;
}

/**
 * IndexedDB 接続を取得する。ブラウザ側から接続が閉じられた場合（ストレージ整理、別タブでの DB バージョン更新、iOS のバックグラウンド凍結など）は次回要求時に開き直す。
 * オープン失敗時も失敗した Promise をキャッシュに残さず破棄し、次回再試行できるようにする。
 */
function database(): Promise<IDBDatabase> {
  if (opened) return opened;
  const p: Promise<IDBDatabase> = new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open("liminalia-mobile", 1);
    r.onupgradeneeded = () => {
      for (const name of ["blobs", "overlay", "kv"]) r.result.createObjectStore(name);
    };
    r.onsuccess = () => {
      const db = r.result;
      live = db;
      db.onclose = () => forget(db);
      db.onversionchange = () => {
        forget(db);
        db.close();
      };
      resolve(db);
    };
    r.onerror = () => reject(r.error);
  }).catch((e: unknown) => {
    if (opened === p) opened = null;
    throw e;
  });
  opened = p;
  return p;
}

/** 閉じた接続でトランザクションを開始して InvalidStateError になった場合、1回だけ再接続してリトライする。 */
async function transaction(stores: string | string[], mode: IDBTransactionMode = "readonly"): Promise<IDBTransaction> {
  for (let attempt = 0; ; attempt++) {
    const db = await database();
    try {
      return db.transaction(stores, mode);
    } catch (e) {
      if (attempt > 0 || (e as DOMException).name !== "InvalidStateError") throw e;
      forget(db);
      if (live === null) opened = null;
    }
  }
}

function done<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function finished(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new DOMException("aborted", "AbortError"));
  });
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
  return done((await transaction("kv")).objectStore("kv").get(key)) as Promise<T | undefined>;
}

export async function kvSet(key: string, value: unknown): Promise<void> {
  const tx = await transaction("kv", "readwrite");
  tx.objectStore("kv").put(value, key);
  await finished(tx);
}

export async function kvDelete(key: string): Promise<void> {
  const tx = await transaction("kv", "readwrite");
  tx.objectStore("kv").delete(key);
  await finished(tx);
}

/** kv ストアから指定 prefix で始まるキー一覧を取得する。 */
export async function kvKeys(prefix: string): Promise<string[]> {
  const keys = await done((await transaction("kv")).objectStore("kv").getAllKeys(IDBKeyRange.bound(prefix, `${prefix}￿`)));
  return keys.map(String);
}

export async function blobGet(sha: string): Promise<Uint8Array | undefined> {
  return done((await transaction("blobs")).objectStore("blobs").get(sha)) as Promise<Uint8Array | undefined>;
}

export async function blobSet(sha: string, data: Uint8Array): Promise<void> {
  const tx = await transaction("blobs", "readwrite");
  tx.objectStore("blobs").put(data, sha);
  await finished(tx);
}

/** blobs ストアに保存されている全 SHA キー一覧を取得する。 */
export async function blobKeys(): Promise<string[]> {
  return (await done((await transaction("blobs")).objectStore("blobs").getAllKeys())).map(String);
}

/** 指定 SHA の blob を削除し、解放された合計バイト数を返す。 */
export async function blobDelete(shas: string[]): Promise<number> {
  if (shas.length === 0) return 0;
  const tx = await transaction("blobs", "readwrite");
  const store = tx.objectStore("blobs");
  let bytes = 0;
  // アセットはサイズが大きいためカーソルで1件ずつサイズを取得して削除する（一括取得すると完了まで全データをメモリに抱えてしまうため）
  const next = (i: number) => {
    if (i >= shas.length) return;
    const r = store.openCursor(shas[i]!);
    r.onsuccess = () => {
      const cursor = r.result;
      if (cursor) {
        bytes += (cursor.value as Uint8Array | undefined)?.byteLength ?? 0;
        cursor.delete();
      }
      next(i + 1);
    };
  };
  next(0);
  await finished(tx);
  return bytes;
}

const range = (workspace: string) => IDBKeyRange.bound(`${workspace}\0`, `${workspace}\0￿`);

/** 指定ワークスペースのローカル変更差分（overlay）をすべて読み込む。 */
export async function overlayAll(workspace: string): Promise<Map<string, OverlayRecord>> {
  const store = (await transaction("overlay")).objectStore("overlay");
  const [keys, values] = await Promise.all([done(store.getAllKeys(range(workspace))), done(store.getAll(range(workspace)))]);
  const out = new Map<string, OverlayRecord>();
  keys.forEach((k, i) => out.set(String(k).slice(workspace.length + 1), values[i] as OverlayRecord));
  return out;
}

/** ローカル変更差分を書き込む（値が null のエントリはレコードを削除する）。 */
export async function overlayWrite(workspace: string, changes: Map<string, OverlayRecord | null>): Promise<void> {
  if (changes.size === 0) return;
  const tx = await transaction("overlay", "readwrite");
  const store = tx.objectStore("overlay");
  for (const [path, record] of changes) {
    const key = `${workspace}\0${path}`;
    if (record) store.put(record, key);
    else store.delete(key);
  }
  await finished(tx);
}

/** 指定ワークスペースのローカル変更差分をすべて消去する。 */
export async function overlayClear(workspace: string): Promise<void> {
  const tx = await transaction("overlay", "readwrite");
  tx.objectStore("overlay").delete(range(workspace));
  await finished(tx);
}

/** ローカル変更差分を別名のワークスペースへ移動する（新規ブランチ作成・切り替え時などに使用）。 */
export async function overlayMove(from: string, to: string): Promise<void> {
  const all = await overlayAll(from);
  await overlayWrite(to, all);
  await overlayWrite(from, new Map([...all.keys()].map((k) => [k, null])));
}
