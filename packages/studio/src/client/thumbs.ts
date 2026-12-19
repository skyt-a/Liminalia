/**
 * Studio 内の各種一覧（素材グリッド・顔アイコン・表情差分グリッド）向けサムネイル生成・キャッシュ管理。
 * 原寸画像を長辺 `size` px に縮小して `blob:` URL 等で返し、一覧に多数の高解像度画像が並んでも数百 MB のデコード済みメモリを占有しないようにする。
 *
 * 高速化とメモリ抑制の仕組み:
 * - `IntersectionObserver` で表示領域付近に入った `<img>` のみ読み込みを開始し、スクロールやフォルダ移動で画面外へ出た待機・取得処理は中断する。
 * - 既知サイズ（`width` / `height`）が `size` 以下なら縮小せず元 URL をそのまま使用する。
 * - サーバー側縮小 API、`createImageBitmap` のリサイズ展開、`OffscreenCanvas.convertToBlob` を優先利用してメインスレッド負荷を抑える。
 * - `Cache Storage`（`liminalia-studio-thumbs-v1`）に縮小 WebP を永続キャッシュし、インメモリの `blob:` URL は LRU 上限超過時に `URL.revokeObjectURL` で解放する。
 */

export interface ThumbOptions {
  /** 事前に判明している元画像の幅（px。`size` 以下なら縮小を省略し、超過時はリサイズデコードに使用）。 */
  width?: number | undefined;
  /** 事前に判明している元画像の高さ（px）。 */
  height?: number | undefined;
  /** `Cache Storage` 用の安定キャッシュキー（パス・バイトサイズ・更新時刻など。省略時は URL を使用）。 */
  cacheKey?: string | undefined;
  /** `false` 指定時は `Cache Storage` へ永続保存しない（更新時刻未取得の初回一覧表示時など）。 */
  persist?: boolean;
  /** `IntersectionObserver` の画面内進入を待たずに即座に読み込みを開始するか。 */
  eager?: boolean | undefined;
}

const CACHE_NAME = "liminalia-studio-thumbs-v1";
const MAX_MEMORY_THUMBS = 640;
const MAX_BLOB_BYTES = 32 * 1024 * 1024;
const CACHE_LOOKUPS = 24;
const LIMIT = 12;
const ASSET_URL_RE = /^(?:https?:\/\/[^/]+)?\/assets\/([^/?#]+)\/([^?#]+)(?:\?([^#]*))?$/;

/** ローカル Studio 素材 URL であれば開発サーバーのサムネイル生成 API URL を組み立てる（対象外は `null`）。 */
function serverThumbUrl(url: string, size: number, cacheKey?: string): string | null {
  const m = ASSET_URL_RE.exec(url);
  if (!m) return null;
  let kind: string;
  let relPath: string;
  try {
    kind = decodeURIComponent(m[1]!);
    relPath = m[2]!.split("/").map(decodeURIComponent).join("/");
  } catch {
    // 不正なパーセントエンコードを含む URL は通常のクライアント縮小経路へフォールバックする
    return null;
  }
  const params = new URLSearchParams({ kind, path: relPath, size: String(size) });
  if (cacheKey) params.set("v", cacheKey);
  else if (m[3]) params.set("rev", m[3]);
  return `/__liminalia/studio/api/assets/thumb?${params.toString()}`;
}

/** 生成完了済みのインメモリサムネイル URL キャッシュ（LRU 順: 最近参照したエントリを末尾へ移動）。 */
const resolved = new Map<string, { src: string; bytes: number }>();
let blobBytes = 0;

interface ActiveJob {
  key: string;
  url: string;
  size: number;
  width?: number | undefined;
  height?: number | undefined;
  cacheKey?: string | undefined;
  persist: boolean;
  controller: AbortController;
  promise: Promise<string>;
  resolve: (src: string) => void;
  /** キャンセル可能な呼び出し元（`setThumb`）の参照カウント（`thumbUrl` 直接呼び出し時は `pinned: true` でキャンセル保護）。 */
  refs: number;
  pinned: boolean;
  started: boolean;
  bytes: number;
  queue?: Jobs | undefined;
  earlier?: ActiveJob | undefined;
  later?: ActiveJob | undefined;
  cancelled: boolean;
}

const inflight = new Map<string, ActiveJob>();
let running = 0;
let reading = 0;
// 直近で表示された画像を優先する。スクロール中の取り消しと繰り上げにはキュー全体の探索が要らない。
class Jobs {
  last: ActiveJob | undefined;

  add(job: ActiveJob): void {
    if (job === this.last) return;
    job.queue?.remove(job);
    job.queue = this;
    job.earlier = this.last;
    if (this.last) this.last.later = job;
    this.last = job;
  }

  remove(job: ActiveJob): void {
    if (job.later) job.later.earlier = job.earlier;
    else this.last = job.earlier;
    if (job.earlier) job.earlier.later = job.later;
    job.earlier = job.later = job.queue = undefined;
  }
}
const lookups = new Jobs();
const waiting = new Jobs();

let cachePromise: Promise<Cache | null> | null = null;
function openThumbCache(): Promise<Cache | null> {
  if (cachePromise) return cachePromise;
  cachePromise = Promise.resolve().then(() => {
    // 制限された環境では caches の参照や open 自体が同期的に例外を投げることもある。
    return typeof caches !== "undefined" && typeof caches.open === "function" ? caches.open(CACHE_NAME) : null;
  }).catch(() => {
    // 失敗時も照会待ちの枠を解放し、メモリだけで続行する。
    return null;
  });
  return cachePromise;
}

function cacheRequestUrl(key: string): string {
  return `https://liminalia-thumbs.local/${encodeURIComponent(key)}`;
}

function forget(key: string): void {
  const hit = resolved.get(key);
  if (!hit) return;
  resolved.delete(key);
  blobBytes -= hit.bytes;
  // 縮小に失敗したときに返す呼び出し元の blob: URL は破棄しない。
  if (hit.bytes) URL.revokeObjectURL(hit.src);
}

function createUrl(job: ActiveJob, blob: Blob): string {
  if (!blob.size || blob.size > MAX_BLOB_BYTES) return job.url;
  const src = URL.createObjectURL(blob);
  job.bytes = blob.size;
  return src;
}

function readMemory(key: string): string | undefined {
  const hit = resolved.get(key);
  if (hit === undefined) return undefined;
  resolved.delete(key);
  resolved.set(key, hit);
  return hit.src;
}

function finish(job: ActiveJob, src: string): void {
  if (inflight.get(job.key) === job) inflight.delete(job.key);
  if (job.cancelled) {
    if (job.bytes) URL.revokeObjectURL(src);
    job.resolve(job.url);
    return;
  }
  forget(job.key);
  resolved.set(job.key, { src, bytes: job.bytes });
  blobBytes += job.bytes;
  while (resolved.size > MAX_MEMORY_THUMBS || blobBytes > MAX_BLOB_BYTES) forget(resolved.keys().next().value!);
  job.resolve(src);
}

function pump(): void {
  // ディスク上のキャッシュを調べる列と画像を変換する列を分け、ヒットは変換待ちを飛ばす。
  while (reading < CACHE_LOOKUPS && lookups.last) {
    const job = lookups.last;
    lookups.remove(job);
    reading++;
    void tryCacheFastPath(job).then((src) => {
      reading--;
      if (src !== null || job.cancelled) finish(job, src ?? job.url);
      else waiting.add(job);
      pump();
    });
  }
  while (running < LIMIT && waiting.last) {
    const job = waiting.last;
    waiting.remove(job);
    job.started = true;
    running++;
    void shrinkOrCache(job).then((src) => finish(job, src), () => finish(job, job.url)).finally(() => {
      running--;
      pump();
    });
  }
}

function shouldSkipShrink(url: string, size: number, width?: number, height?: number): boolean {
  if (/\.svg(\?|$)/i.test(url)) return true;
  if (width !== undefined && height !== undefined && width > 0 && height > 0 && Math.max(width, height) <= size) return true;
  return false;
}

function enqueue(url: string, size: number, opts: ThumbOptions | undefined, pinned: boolean): { job: ActiveJob | null; immediate?: string } {
  if (shouldSkipShrink(url, size, opts?.width, opts?.height)) return { job: null, immediate: url };
  const key = `${size}\n${opts?.cacheKey ?? url}`;
  const hit = readMemory(key);
  if (hit !== undefined) return { job: null, immediate: hit };
  let job = inflight.get(key);
  if (job) {
    if (pinned) job.pinned = true;
    else job.refs++;
    // すでに待機キューにあるジョブが再要求された場合はキュー末尾（最優先位置）へ引き上げる
    job.queue?.add(job);
    return { job };
  }
  let resolve!: (src: string) => void;
  const promise = new Promise<string>((r) => {
    resolve = r;
  });
  job = {
    key,
    url,
    size,
    width: opts?.width,
    height: opts?.height,
    cacheKey: opts?.cacheKey,
    persist: opts?.persist ?? Boolean(opts?.cacheKey),
    controller: new AbortController(),
    promise,
    resolve,
    refs: pinned ? 0 : 1,
    pinned,
    started: false,
    bytes: 0,
    cancelled: false,
  };
  inflight.set(key, job);
  (job.persist ? lookups : waiting).add(job);
  pump();
  return { job };
}

async function tryCacheFastPath(job: ActiveJob): Promise<string | null> {
  if (!job.persist) return null;
  const cache = await openThumbCache();
  if (!cache || job.cancelled) return null;
  try {
    const hit = await cache.match(cacheRequestUrl(job.key));
    if (!hit || job.cancelled) return null;
    const blob = await hit.blob();
    if (job.cancelled || blob.size === 0) return null;
    return createUrl(job, blob);
  } catch {
    // キャッシュ読み出しに失敗した場合は通常の取得・生成フローへ進む
    return null;
  }
}

function releaseJob(job: ActiveJob): void {
  job.refs = Math.max(0, job.refs - 1);
  if (job.pinned || job.refs > 0) return;
  cancelJob(job);
}

function cancelJob(job: ActiveJob): void {
  job.cancelled = true;
  job.queue?.remove(job);
  if (inflight.get(job.key) === job) inflight.delete(job.key);
  if (job.started) job.controller.abort();
  job.resolve(job.url);
}

/** 画像を長辺 `size` px に縮小したサムネイル URL を非同期取得する（元画像が `size` 以下なら元 URL を返す）。 */
export function thumbUrl(url: string, size = 256, opts?: ThumbOptions): Promise<string> {
  const { job, immediate } = enqueue(url, size, opts, true);
  if (immediate !== undefined) return Promise.resolve(immediate);
  return job!.promise;
}

async function decodeBitmap(blob: Blob, size: number, knownW?: number, knownH?: number): Promise<{ bitmap: ImageBitmap; resized: boolean }> {
  if (knownW && knownH && knownW > 0 && knownH > 0) {
    const scale = Math.min(1, size / Math.max(knownW, knownH));
    if (scale < 1) {
      const resizeWidth = Math.max(1, Math.round(knownW * scale));
      const resizeHeight = Math.max(1, Math.round(knownH * scale));
      try {
        const bitmap = await createImageBitmap(blob, { resizeWidth, resizeHeight, resizeQuality: "medium" });
        return { bitmap, resized: true };
      } catch {
        // createImageBitmap のリサイズオプション非対応環境では標準デコードにフォールバックする
      }
    }
  }
  return { bitmap: await createImageBitmap(blob), resized: false };
}

async function encodeWebp(bitmap: ImageBitmap, width: number, height: number): Promise<Blob | null> {
  if (typeof OffscreenCanvas !== "undefined") {
    try {
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.imageSmoothingQuality = "medium";
        ctx.drawImage(bitmap, 0, 0, width, height);
        return await canvas.convertToBlob({ type: "image/webp", quality: 0.82 });
      }
    } catch {
      // OffscreenCanvas 非対応環境では通常の HTMLCanvasElement にフォールバックする
    }
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, width, height);
  return await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/webp", 0.82));
}

async function shrinkOrCache(job: ActiveJob): Promise<string> {
  const cache = job.persist ? await openThumbCache() : null;
  const cacheUrl = cache ? cacheRequestUrl(job.key) : null;
  if (job.cancelled) return job.url;
  try {
    // 開発サーバーの縮小 API が利用可能な場合は数 KB の縮小済みレスポンスを直接取得し、原寸画像の転送と 4K デコードを省く
    const apiUrl = serverThumbUrl(job.url, job.size, job.cacheKey);
    if (apiUrl) {
      try {
        const tr = await fetch(apiUrl, { signal: job.controller.signal });
        if (tr.status === 200 && tr.headers.get("X-Liminalia-Thumb") === "1" && !job.cancelled) {
          const thumbBlob = await tr.blob();
          if (thumbBlob.size > 0 && !job.cancelled) {
            if (cache && cacheUrl) {
              void cache.put(cacheUrl, new Response(thumbBlob, { headers: { "Content-Type": thumbBlob.type || "image/png" } })).catch(() => {
                // Cache Storage への書き込み失敗は無視してメモリ上の URL を返す
              });
            }
            return createUrl(job, thumbBlob);
          }
        }
      } catch {
        // サーバー縮小が中断または非対応だった場合はクライアント側縮小へフォールバックする
      }
    }
    if (job.cancelled) return job.url;
    const res = await fetch(job.url, { priority: "low", signal: job.controller.signal });
    if (!res.ok || job.cancelled) return job.url;
    const sourceBlob = await res.blob();
    if (job.cancelled) return job.url;
    const { bitmap, resized } = await decodeBitmap(sourceBlob, job.size, job.width, job.height);
    try {
      if (job.cancelled) return job.url;
      const scale = resized ? 1 : Math.min(1, job.size / Math.max(bitmap.width, bitmap.height));
      if (!resized && scale === 1) return job.url;
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      const blob = await encodeWebp(bitmap, w, h);
      if (!blob || job.cancelled) return job.url;
      if (cache && cacheUrl) {
        void cache.put(cacheUrl, new Response(blob, { headers: { "Content-Type": blob.type || "image/webp" } })).catch(() => {
          // クォータ超過などによる Cache Storage 保存失敗は無視してメモリ上の URL を返す
        });
      }
      return createUrl(job, blob);
    } finally {
      bitmap.close();
    }
  } catch {
    // 縮小処理できない画像（未対応形式・読み込みエラー・中断）は元の URL をそのまま返す
    return job.url;
  }
}

interface PendingThumb {
  url: string;
  size: number;
  opts?: ThumbOptions | undefined;
  job: ActiveJob | null;
  loaded: boolean;
}

const pending = new WeakMap<HTMLImageElement, PendingThumb>();
const imageListeners = new WeakMap<HTMLImageElement, () => void>();
let observer: IntersectionObserver | null = null;

function detachImageListeners(img: HTMLImageElement): void {
  const off = imageListeners.get(img);
  if (!off) return;
  imageListeners.delete(img);
  off();
}

/** 画像ロード完了まで要素を非表示に保ち、読み込み中の壊れ画像アイコンが一瞬表示されるのを防ぐ。 */
function applyThumbSrc(img: HTMLImageElement, src: string): void {
  detachImageListeners(img);
  img.dataset.thumbState = "loading";
  const onLoad = () => {
    detachImageListeners(img);
    img.dataset.thumbState = "ready";
  };
  const onError = () => {
    detachImageListeners(img);
    img.dataset.thumbState = "error";
  };
  img.addEventListener("load", onLoad, { once: true });
  img.addEventListener("error", onError, { once: true });
  imageListeners.set(img, () => {
    img.removeEventListener("load", onLoad);
    img.removeEventListener("error", onError);
  });
  img.src = src;
  if (img.complete && img.naturalWidth > 0) onLoad();
}

function startImg(img: HTMLImageElement, state: PendingThumb): void {
  if (state.loaded || state.job) return;
  const { job, immediate } = enqueue(state.url, state.size, state.opts, false);
  if (immediate !== undefined) {
    state.loaded = true;
    observer?.unobserve(img);
    if (img.dataset.src === state.url) applyThumbSrc(img, immediate);
    return;
  }
  state.job = job;
  void job!.promise.then((src) => {
    if (pending.get(img) !== state || state.job !== job) return;
    const cancelled = job!.cancelled;
    state.job = null;
    if (cancelled) return;
    state.loaded = true;
    observer?.unobserve(img);
    if (img.dataset.src === state.url) applyThumbSrc(img, src);
  });
}

function stopImg(state: PendingThumb): void {
  if (!state.job) return;
  const job = state.job;
  state.job = null;
  releaseJob(job);
}

function thumbObserver(): IntersectionObserver | null {
  if (observer) return observer;
  if (typeof IntersectionObserver === "undefined") return null;
  observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const img = entry.target as HTMLImageElement;
        const state = pending.get(img);
        if (!state || state.loaded) {
          observer?.unobserve(img);
          continue;
        }
        if (entry.isIntersecting) startImg(img, state);
        else stopImg(state);
      }
    },
    { rootMargin: "320px 0px" },
  );
  return observer;
}

/** `<img>` 要素に紐づく未完了のサムネイル取得と `IntersectionObserver` 監視をキャンセルする（要素破棄時に呼ぶ）。 */
export function cancelThumb(img: HTMLImageElement): void {
  detachImageListeners(img);
  const prev = pending.get(img);
  if (!prev) return;
  pending.delete(img);
  stopImg(prev);
  observer?.unobserve(img);
}

/** `<img>` 要素に遅延読み込みサムネイルを設定する（ビューポート近傍に入った時点で取得を開始し、失敗時は元画像へフォールバック）。 */
export function setThumb(img: HTMLImageElement, url: string, size = 256, opts?: ThumbOptions): HTMLImageElement {
  cancelThumb(img);
  img.dataset.src = url;
  img.dataset.thumbState = "loading";
  if (shouldSkipShrink(url, size, opts?.width, opts?.height)) {
    pending.delete(img);
    img.loading = "lazy";
    applyThumbSrc(img, url);
    return img;
  }
  const key = `${size}\n${opts?.cacheKey ?? url}`;
  const hit = readMemory(key);
  if (hit !== undefined) {
    pending.delete(img);
    applyThumbSrc(img, hit);
    return img;
  }
  const state: PendingThumb = { url, size, opts, job: null, loaded: false };
  pending.set(img, state);
  const obs = opts?.eager ? null : thumbObserver();
  if (obs) obs.observe(img);
  else startImg(img, state);
  return img;
}

/** 指定 URL に対応するメモリおよび `Cache Storage` 上のサムネイルキャッシュを破棄する（素材の上書きや圧縮適用後に呼ぶ）。 */
export function invalidateThumb(url: string, size = 256, cacheKey?: string): void {
  const key = `${size}\n${cacheKey ?? url}`;
  forget(key);
  const job = inflight.get(key);
  if (job) cancelJob(job);
  void openThumbCache().then((cache) => {
    if (!cache) return;
    void cache.delete(cacheRequestUrl(key)).catch(() => {
      // Cache Storage からの削除失敗は無視する
    });
  });
}

/** テスト用: インメモリキャッシュ・Blob URL・待機キューをすべて初期化する。 */
export function resetThumbsForTest(): void {
  for (const key of resolved.keys()) forget(key);
  for (const job of inflight.values()) cancelJob(job);
  cachePromise = null;
}
