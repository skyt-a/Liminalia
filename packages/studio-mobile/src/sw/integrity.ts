/**
 * Cache Storage 内アセットの整合性検証。
 * 同意済みプラグインは Studio と同一オリジンで動作するため Cache Storage を書き換えられる。改ざんされたアセットが別プロジェクト、
 * 次回バージョン、またはエクスポートする配布ゲームに混入しないよう、ビルド時に埋め込んだ SHA-256 ハッシュ表（scripts/precache.ts の fileHashes）と照合してから使用する。
 * - ハッシュ表にあるパス: キャッシュが一致すれば使用し、不一致なら破棄してネットワークから再取得する。ネットワーク応答も不一致なら使用を拒否する
 * - HTML シェル・固定ファイル（HTML、files.json、manifest.json）: Service Worker 内に埋め込まれた固定データを正とし、Cache Storage の内容は使わない
 * - ハッシュ表にないパス: スクリプトとして実行されず直接開いても無害な静的アセット（フォント、画像、プレーンテキスト）のみキャッシュ利用を許可し、
 *   レスポンスヘッダーはキャッシュされたものではなくファイル拡張子から再生成する
 * 検証結果はキャッシュしない（メモリや IndexedDB も改ざん・再起動の影響を受けるため、応答ごとに毎回照合する）。
 */

export type FileHashes = Readonly<Record<string, string>>;

/** 後から読み込まれるプラグインコードに crypto.subtle を差し替えられても影響を受けないよう、初期化時点で関数参照を保持しておく。 */
const subtle = globalThis.crypto.subtle;
const digest = subtle.digest.bind(subtle);

export async function sha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const hash = new Uint8Array(await digest("SHA-256", bytes as BufferSource));
  let out = "";
  for (const b of hash) out += b.toString(16).padStart(2, "0");
  return out;
}

/** パスの各セグメントを URL エンコードする（ハッシュ表のキーは未エンコードのパス、fetch や Cache Storage の URL はエンコード済みパスを使用）。 */
export const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

/** URL の pathname をデコードしてハッシュ表のキーに変換する。不正なパーセントエンコードの場合は null を返す。 */
export function keyOf(pathname: string): string | null {
  try {
    return decodeURIComponent(pathname);
  } catch {
    // デコード不能な不正パスはハッシュ表でもキャッシュでも扱わず、後続のネットワーク処理に委ねる
    return null;
  }
}

const extOf = (key: string) => {
  const name = key.slice(key.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
};

/** 拡張子 → Content-Type の対応表。ハッシュ検証済みアセットもキャッシュからの静的アセットもこの定義からヘッダーを生成する。 */
const TYPES: Readonly<Record<string, string>> = {
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  wasm: "application/wasm",
  json: "application/json; charset=utf-8",
  webmanifest: "application/manifest+json",
  txt: "text/plain; charset=utf-8",
  png: "image/png",
  webp: "image/webp",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  avif: "image/avif",
  ico: "image/x-icon",
  svg: "image/svg+xml",
  woff: "font/woff",
  woff2: "font/woff2",
};

/** ハッシュ表になくてもキャッシュから返してよい安全な拡張子集合（スクリプト実行されない形式。SVG は後述の CSP sandbox でスクリプトを無効化）。 */
const PASSIVE = new Set(["json", "webmanifest", "txt", "png", "webp", "jpg", "jpeg", "gif", "avif", "ico", "svg", "woff", "woff2"]);
export const passiveFile = (key: string) => PASSIVE.has(extOf(key));

/** パスの拡張子から安全なレスポンスヘッダーを生成する（nosniff を付与し、SVG には直接表示時のスクリプト実行を防ぐ CSP sandbox を設定）。 */
export function fileHeaders(key: string): Headers {
  const ext = extOf(key);
  const headers = new Headers({ "Content-Type": TYPES[ext] ?? "application/octet-stream", "X-Content-Type-Options": "nosniff" });
  if (ext === "svg") headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  return headers;
}

/** キャッシュされたレスポンスのボディのみを取り出し、拡張子から決めた安全なヘッダーで Response を再構築する。 */
async function withFileHeaders(key: string, response: Response): Promise<Response> {
  return new Response(await response.arrayBuffer(), { status: 200, headers: fileHeaders(key) });
}

/** 配信サーバー側でリダイレクト（/studio.html → /studio 等）されたレスポンスはナビゲーション応答としてそのまま返せないため、redirected フラグを外して再構築する。 */
export async function unredirected(r: Response): Promise<Response> {
  return r.redirected ? new Response(await r.blob(), { status: r.status, statusText: r.statusText, headers: r.headers }) : r;
}

/** ハッシュ検証を通過したバイト列から生成したレスポンス。again() で同一バイト列からキャッシュ保存用の別インスタンスを生成できる。 */
interface CheckedBytes {
  response: Response;
  /**
   * 検証済みバイト列から同一内容の Response をもう1つ生成する。
   * Response.clone() を使うと返却側ストリームの消費状況に cache.put が左右されるため、読み取り済みの ArrayBuffer から独立した Response を作る。
   */
  again(): Response;
}

/** レスポンスボディを1回だけ読み取って期待ハッシュと照合し、一致すればそのバイト列から再構築した CheckedBytes を返す（不一致なら null）。 */
async function checkedBytes(key: string, expected: string, response: Response): Promise<CheckedBytes | null> {
  if (response.status !== 200) return null;
  const bytes = await response.arrayBuffer();
  if ((await sha256Hex(bytes)) !== expected) return null;
  const make = () => new Response(bytes, { status: 200, headers: fileHeaders(key) });
  return { response: make(), again: make };
}

export async function checkedCopy(key: string, expected: string, response: Response): Promise<Response | null> {
  return (await checkedBytes(key, expected, response))?.response ?? null;
}

export type Checked =
  | { ok: true; response: Response; again(): Response; from: "cache" | "network" }
  /** 配信サーバー上に存在しない（status は配信サーバーの HTTP ステータス）。 */
  | { ok: false; reason: "missing"; status: number }
  /** 配信サーバーのレスポンス内容が期待する SHA-256 ハッシュと一致しない。 */
  | { ok: false; reason: "mismatch" };

export interface CheckSources {
  /** キャッシュからの取得関数（未キャッシュなら undefined、省略時はキャッシュを参照しない）。 */
  cached?: (() => Promise<Response | undefined>) | undefined;
  /** ハッシュ不一致だったキャッシュエントリを破棄する関数。 */
  discard?: () => Promise<unknown>;
  /** ネットワークからの取得関数（オフライン時の例外はそのまま呼び出し元へ伝播する）。 */
  network: () => Promise<Response>;
}

/** ハッシュ表と照合してアセットを取得する。キャッシュが一致すればそれを返し、不一致なら破棄してネットワークから再取得し、それも不一致なら mismatch を返す。 */
export async function checkedFile(key: string, expected: string, sources: CheckSources): Promise<Checked> {
  const cached = await sources.cached?.();
  if (cached) {
    const good = await checkedBytes(key, expected, cached);
    if (good) return { ok: true, ...good, from: "cache" };
    await sources.discard?.();
  }
  const fetched = await sources.network();
  if (fetched.status !== 200) return { ok: false, reason: "missing", status: fetched.status };
  const good = await checkedBytes(key, expected, fetched);
  return good ? { ok: true, ...good, from: "network" } : { ok: false, reason: "mismatch" };
}

/** 現バージョンのキャッシュ（cacheName）および旧バージョンのキャッシュ（liminalia-mobile-*）を識別するプレフィックス。無関係なキャッシュは参照しない。 */
const RELEASE_PREFIX = "liminalia-mobile-";

async function previousReleases(caches: CacheStorage, current: string): Promise<string[]> {
  return (await caches.keys()).filter((name) => name !== current && name.startsWith(RELEASE_PREFIX)).reverse();
}

/** 旧バージョンのキャッシュ群から同名エントリを新しい順に探す（install 時の再利用候補であり、内容は呼び出し側の checkedFile でハッシュ検証する）。 */
export async function previousCopy(caches: CacheStorage, current: string, key: string): Promise<Response | undefined> {
  for (const name of await previousReleases(caches, current)) {
    const hit = await (await caches.open(name)).match(encodePath(key));
    if (hit) return hit;
  }
  return undefined;
}

/** 現バージョンのキャッシュに指定キーが存在するか確認する（固定 HTML シェルを返す前にプリキャッシュ完了済みかを判定する用途のみで、ボディは使用しない）。 */
export async function hasCopy(caches: CacheStorage, current: string, key: string): Promise<boolean> {
  return !!(await (await caches.open(current)).match(encodePath(key)));
}

/** ハッシュ表外の非実行アセット（フォント・画像など）をキャッシュから取得する（現キャッシュになく /m/ 配下なら旧キャッシュも参照し、ヘッダーは拡張子から再生成）。 */
export async function passiveCopy(caches: CacheStorage, current: string, key: string): Promise<Response | undefined> {
  if (!passiveFile(key)) return undefined;
  const hit = await (await caches.open(current)).match(encodePath(key)) ?? (key.startsWith("/m/") ? await previousCopy(caches, current, key) : undefined);
  return hit && hit.status === 200 ? withFileHeaders(key, hit) : undefined;
}

/** エクスポート処理向けに検証済み配布アセットを提供するインターフェース。 */
export type ShippedFile = { ok: true; response: Response } | { ok: false; reason: "missing" | "mismatch" | "unlisted" };

export interface ShippedFiles {
  /** key は `/` 始まりの未エンコードパス。固定データ（pinned）または SHA-256 検証を通過したレスポンスのみを返す。 */
  get(key: string): Promise<ShippedFile>;
}

export interface ShippedEnv {
  cacheName: string;
  hashes: FileHashes;
  pinned: Readonly<Record<string, string>>;
  caches: CacheStorage;
  fetch: typeof fetch;
}

export function pinnedResponse(pinned: Readonly<Record<string, string>>, key: string): Response | undefined {
  if (!Object.hasOwn(pinned, key)) return undefined;
  return new Response(pinned[key], {
    headers: { "Content-Type": key.endsWith(".json") ? "application/json; charset=utf-8" : "text/html; charset=utf-8", "Cache-Control": "no-cache" },
  });
}

/**
 * エクスポート ZIP に同梱する配布アセットを取得するリーダーを生成する。
 * pinned に存在するパスは固定データを、ハッシュ表にあるパスは検証済みレスポンスを返し、未登録パスは unlisted として拒否する。
 * キャッシュが改ざん・不一致だった場合はネットワークから再取得して検証し、キャッシュも修復する。
 */
export function shippedFiles(env: ShippedEnv): ShippedFiles {
  return {
    async get(key) {
      const pinned = pinnedResponse(env.pinned, key);
      if (pinned) return { ok: true, response: pinned };
      if (!Object.hasOwn(env.hashes, key)) return { ok: false, reason: "unlisted" };
      const url = encodePath(key);
      const cache = await env.caches.open(env.cacheName);
      let hadCopy = false;
      const checked = await checkedFile(key, env.hashes[key]!, {
        cached: async () => {
          const hit = await cache.match(url);
          hadCopy = !!hit;
          return hit;
        },
        discard: () => cache.delete(url),
        network: async () => unredirected(await env.fetch(url, { cache: "no-cache", credentials: "same-origin" })),
      });
      if (!checked.ok) return { ok: false, reason: checked.reason };
      // クォータ超過等でキャッシュ修復に失敗しても、検証済みのレスポンス自体はエクスポートにそのまま使用できる
      if (checked.from === "network" && hadCopy) await cache.put(url, checked.again()).catch(() => undefined);
      return { ok: true, response: checked.response };
    },
  };
}
