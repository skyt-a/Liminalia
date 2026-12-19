export const SERVICE_WORKER = "lm-sw.js";

/** フォントファイルの拡張子パターン。 */
const FONT_FILE = /\.(?:woff2?|ttf|otf|eot)$/i;

/**
 * ビルド出力内のファイル（`/` 区切りの相対パス）を Service Worker のインストール時にプリキャッシュするかどうかを判定する。
 * プリキャッシュ対象はエンジン、シナリオ、プロジェクトデータのみ。
 * アセット（assets/。build.browser.offline が "all" の場合は別途追加）、zip、Service Worker 本体、およびフォントは利用時にオンデマンドでキャッシュする
 * （Web フォントパッケージは unicode-range により数百ファイルに分割されており、ブラウザは実際に使用する文字のチャンクしか取得しないため）。
 */
export function precacheAtInstall(rel: string): boolean {
  return rel !== SERVICE_WORKER && !rel.startsWith("assets/") && !rel.endsWith(".zip") && !FONT_FILE.test(rel);
}

/** オフラインプレイ用のキャッシュ構成（build.browser.offline）。 */
export interface OfflineCache {
  /** Cache Storage のキャッシュ名（プロジェクトおよびビルド単位。新ビルドの有効化時に同一プロジェクトの古いキャッシュを削除する）。 */
  cache: string;
  /** 同一プロジェクトのキャッシュ名を識別するプレフィックス。 */
  prefix: string;
  /** インストール時にプリキャッシュする相対 URL 一覧（エンジン、シナリオ、データ。"all" 指定時はアセットも含み、フォントは利用時にキャッシュする）。 */
  precache: string[];
}

/**
 * ブラウザ版ビルド用の Service Worker コードを生成する。
 * - 復号（key 指定時）: assets/、project/、packs/ への fetch をインターセプトし、マジックバイト LMEN で始まる暗号化データを復号して返す。小さな復号データと大きな未復号 Blob を合計 128 MiB までキャッシュする。
 * - オフライン対応（offline 指定時）: インストール時にエンジン、シナリオ、データ（"all" ならアセットも）を Cache Storage にプリキャッシュし、未キャッシュのアセットとフォントは利用時にキャッシュする。
 *   HTML ページはネットワーク優先（3 秒でタイムアウトしてキャッシュにフォールバック）で取得し、コンテンツハッシュ付きリソース（engine/ や ?v= 付きアセット）および project/ はキャッシュ優先で返す
 *   （キャッシュはビルド単位で分離されるため、プレイ中にサーバー側が更新されてもエンジン・シナリオ・データのバージョン整合性が保たれる）。
 *   暗号化ファイルは暗号化状態のまま Cache Storage に保存し、レスポンス返却時に復号する。
 * - バージョン更新: 初回インストール時は即時有効化する。旧バージョン稼働中に新バージョンがインストールされた場合は、ページ側から "lm-skip-waiting" メッセージが届くまで待機する
 *   （プレイヤーが更新通知からリロードするまで旧バージョンで動作させる）。?lm-latest 付きのリクエスト（更新確認用）はキャッシュを介さずネットワークへ通す。
 * - Range リクエスト: 音声・動画の Range リクエストにはデータから該当範囲を切り出して 206 Partial Content を返す（未キャッシュ時はネットワークへそのまま中継しつつ、バックグラウンドで全体を取得してキャッシュする）。
 */
export function serviceWorkerSource(key: Buffer | null, offline: OfflineCache | null = null): string {
  return `// Liminalia: ブラウザ版の Service Worker（lim build が作る。暗号にした素材を戻す build.browser.encrypt と、オフラインで遊ぶ build.browser.offline）
const KEY = ${key ? JSON.stringify(key.toString("base64")) : "null"};
const OFFLINE = ${offline ? JSON.stringify(offline) : "null"};
const PREFIXES = ["assets/", "project/", "packs/"];
const LIMIT = 128 * 1024 * 1024;
const kept = new Map();
let keptBytes = 0;
let keyPromise = null;
const cryptoKey = () => (keyPromise ??= crypto.subtle.importKey("raw", Uint8Array.from(atob(KEY), (c) => c.charCodeAt(0)), "AES-CTR", false, ["decrypt"]));
const scopeUrl = () => new URL(self.registration.scope);
self.addEventListener("install", (event) => {
  // はじめて入れたときはすぐ使う。前の版が動いているときは、ページが読み直すと決めるまで待つ（遊んでいる途中の版をそろえる）
  if (!self.registration.active) self.skipWaiting();
  if (OFFLINE) event.waitUntil(precache());
});
self.addEventListener("activate", (event) => event.waitUntil((async () => {
  if (OFFLINE) for (const name of await caches.keys()) if (name.startsWith(OFFLINE.prefix) && name !== OFFLINE.cache) await caches.delete(name);
  await self.clients.claim();
})()));
self.addEventListener("message", (event) => {
  if (event.data === "lm-claim") event.waitUntil(self.clients.claim());
  // 「新しいバージョンがあります」から読み直す（待っている新しい版に替わる）
  if (event.data === "lm-skip-waiting") event.waitUntil(self.skipWaiting());
});
/** 入れたときに控える（取れなかったものは、使ったときに控える）。 */
async function precache() {
  const cache = await caches.open(OFFLINE.cache);
  const base = scopeUrl();
  let next = 0;
  const worker = async () => {
    while (next < OFFLINE.precache.length) {
      const url = new URL(OFFLINE.precache[next++], base).toString();
      try {
        if (await cache.match(url)) continue;
        const res = await fetch(url, { credentials: "same-origin" });
        if (res.ok) await cache.put(url, res);
      } catch {}
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
}
self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  const scope = scopeUrl();
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  // 新しい版の確認（project/build.json?lm-latest）は、控えを通さずに取りに行く
  if (url.searchParams.has("lm-latest")) return;
  const rel = decodeURIComponent(url.pathname.slice(scope.pathname.length));
  const encrypted = KEY !== null && PREFIXES.some((p) => rel.startsWith(p));
  if (!encrypted && !OFFLINE) return;
  event.respondWith(serve(event, request, url, rel, encrypted));
});
/**
 * 新しいものを先に取りに行くもの（ページと、名前に中身の鍵が付かないもの）。project/ は書き出しごとの控えを先に使う（エンジンとそろえる）。
 * 新しい版が待っている間は、ページも控えを先に使う（読み直しても、前の版のエンジンと台本のまま）。
 */
function fresh(request, rel, url) {
  if (rel.startsWith("project/")) return false;
  if (self.registration.waiting && (request.mode === "navigate" || rel === "" || rel.endsWith(".html"))) return false;
  return request.mode === "navigate" || rel === "" || rel.endsWith(".html") || rel.endsWith(".webmanifest") || rel === "lm-sw.js" || (!rel.startsWith("engine/") && !url.search);
}
/** 控えの鍵（ページへの移動は、引数を外した index.html）。 */
function cacheKey(request, rel, url) {
  if (request.mode === "navigate" || rel === "") return new URL("index.html", scopeUrl()).toString();
  return url.toString();
}
/** 中身（Response）。オフラインなら控えから、無ければ取りに行って控える。 */
async function raw(event, request, rel, url) {
  if (!OFFLINE) return fetch(url.toString(), { credentials: "same-origin" });
  const cache = await caches.open(OFFLINE.cache);
  const key = cacheKey(request, rel, url);
  const network = async () => {
    const res = await fetch(request.mode === "navigate" ? request : url.toString(), request.mode === "navigate" ? undefined : { credentials: "same-origin" });
    if (res.ok && res.status === 200) event.waitUntil(cache.put(key, res.clone()));
    return res;
  };
  if (fresh(request, rel, url)) {
    let timer;
    try {
      return await Promise.race([network(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), 3000); })]);
    } catch (e) {
      const hit = await cache.match(key);
      if (hit) return hit;
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
  const hit = await cache.match(key);
  if (hit) return hit;
  return network();
}
// 同じ素材について複数のシークが並んでも、オフライン用の全体取得は一つだけ。
const filling = new Map();
function fill(event, cache, url) {
  const key = url.toString();
  if (!filling.has(key)) {
    const work = fetch(key, { credentials: "same-origin" }).then((res) =>
      res.ok && res.status === 200 ? cache.put(key, res) : undefined
    ).catch(() => undefined).finally(() => filling.delete(key));
    filling.set(key, work);
  }
  event.waitUntil(filling.get(key));
}
async function serve(event, request, url, rel, encrypted) {
  const range = /^bytes=(\\d*)-(\\d*)$/.exec(request.headers.get("range") || "");
  if (!encrypted) {
    if (range && OFFLINE) {
      const cache = await caches.open(OFFLINE.cache);
      const hit = await cache.match(url.toString());
      if (!hit) {
        fill(event, cache, url);
        return fetch(request);
      }
      return slice(await hit.blob(), hit.headers.get("content-type") || "application/octet-stream", range);
    }
    return raw(event, request, rel, url);
  }
  const id = url.pathname + url.search;
  if (range && (range[1] || range[2]) && !kept.has(id) && !loading.has(id) && (!OFFLINE || !fresh(request, rel, url))) {
    const cache = OFFLINE && await caches.open(OFFLINE.cache);
    const hit = cache && await cache.match(url.toString());
    if (!hit) {
      const response = await partial(event, request, url, cache, range);
      if (response) return response;
    }
  }
  const entry = await load(event, request, rel, url, id);
  if (entry.res) return entry.res.clone();
  return slice(entry.body, entry.type, range, entry.iv);
}

function bounds(range, size) {
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  return start > end || start >= size ? null : { start, end };
}
function invalid(size) {
  return new Response(null, { status: 416, headers: { "content-range": "bytes */" + size } });
}
function ranged(body, type, size, start, end) {
  return new Response(body, { status: 206, headers: { "content-type": type, "content-range": "bytes " + start + "-" + end + "/" + size, "accept-ranges": "bytes", "content-length": String(end - start + 1) } });
}
function vector(data) {
  return data.length >= 20 && data[0] === 0x4c && data[1] === 0x4d && data[2] === 0x45 && data[3] === 0x4e ? data.slice(4, 20) : null;
}

/** 先頭からの位置に合わせて AES-CTR のカウンターを進める。チャンク境界は 16 バイト単位とは限らない。 */
async function decode(bytes, iv, offset) {
  const counter = iv.slice();
  let carry = Math.floor(offset / 16);
  for (let i = counter.length - 1; i >= 0 && carry; i--) {
    carry += counter[i];
    counter[i] = carry & 255;
    carry = Math.floor(carry / 256);
  }
  const skip = offset % 16;
  const input = skip ? new Uint8Array(bytes.length + skip) : bytes;
  if (skip) input.set(bytes, skip);
  const result = await crypto.subtle.decrypt({ name: "AES-CTR", counter, length: 128 }, await cryptoKey(), input);
  return new Uint8Array(result, skip);
}
function decryptStream(stream, iv, start) {
  let offset = start;
  return stream.pipeThrough(new TransformStream({
    async transform(chunk, controller) {
      controller.enqueue(await decode(chunk, iv, offset));
      offset += chunk.length;
    }
  }));
}

/** 同じ版の暗号化ヘッダーを複数シークで共有する。If-Range で検証できない場合は通常取得に戻す。 */
const probes = new Map();
async function probe(event, url, cache) {
  const head = await fetch(url, { credentials: "same-origin", headers: { Range: "bytes=0-19" } });
  if (head.status === 200) return { entry: await whole(event, url, cache, head) };
  const total = /^bytes 0-19\\/(\\d+)$/.exec(head.headers.get("content-range") || "");
  const etag = head.headers.get("etag");
  if (head.status !== 206 || !total || head.headers.get("content-encoding") || !etag || !etag.startsWith('"')) {
    await head.body?.cancel();
    return null;
  }
  const header = new Uint8Array(await head.arrayBuffer());
  if (header.length !== 20 || !Number.isSafeInteger(Number(total[1])) || Number(total[1]) < 20) return null;
  return { iv: vector(header), total: Number(total[1]), etag };
}

async function whole(event, url, cache, res) {
  if (cache) event.waitUntil(cache.put(url.toString(), res.clone()).catch(() => undefined));
  const entry = await materialize(res);
  remember(url.pathname + url.search, entry);
  return entry;
}

async function partial(event, request, url, cache, range) {
  const id = url.toString();
  let job = probes.get(id);
  if (!job) {
    job = probe(event, url, cache).catch(() => null);
    probes.set(id, job);
    if (probes.size > 64) probes.delete(probes.keys().next().value);
  }
  const info = await job;
  if (!info?.etag && probes.get(id) === job) probes.delete(id);
  if (!info) return null;
  if (info.entry) return slice(info.entry.body, info.entry.type, range, info.entry.iv);
  const { iv, total, etag } = info;
  const prefix = iv ? 20 : 0;
  const size = total - prefix;
  const part = bounds(range, size);
  if (!part) return invalid(size);
  const { start, end } = part;
  const a = start + prefix, b = end + prefix;
  const res = await fetch(id, {
    credentials: "same-origin", signal: request.signal,
    headers: { Range: "bytes=" + a + "-" + b, "If-Range": etag }
  });
  if (res.status !== 206 || !res.body || res.headers.get("content-range") !== "bytes " + a + "-" + b + "/" + total
      || res.headers.get("content-encoding") || res.headers.get("etag") !== etag) {
    if (probes.get(id) === job) probes.delete(id);
    if (res.status === 200) {
      const entry = await whole(event, url, cache, res);
      return slice(entry.body, entry.type, range, entry.iv);
    }
    await res.body?.cancel();
    return null;
  }
  if (cache) fill(event, cache, url);
  const body = iv ? decryptStream(res.body, iv, start) : res.body;
  return ranged(body, res.headers.get("content-type") || "application/octet-stream", size, start, end);
}

function slice(body, type, range, iv) {
  const size = body.size ?? body.length;
  if (range && size > 0) {
    const part = bounds(range, size);
    if (!part) return invalid(size);
    const { start, end } = part;
    const data = body instanceof Uint8Array ? body.subarray(start, end + 1) : body.slice(start, end + 1);
    return ranged(iv ? decryptStream(data.stream(), iv, start) : data, type, size, start, end);
  }
  return new Response(iv ? decryptStream(body.stream(), iv, 0) : body, { headers: { "content-type": type, "accept-ranges": "bytes", "content-length": String(size) } });
}

/** 大容量ファイルは Blob のまま保持し、使う部分を返すときに復号する。 */
async function materialize(res) {
  const type = res.headers.get("content-type") || "application/octet-stream";
  const length = Number(res.headers.get("content-length"));
  // 小さな本文・画像は元の応答から直接読み、Blob との往復を省く。
  if (length > 0 && length <= 1024 * 1024 && !res.headers.get("content-encoding")) {
    const bytes = new Uint8Array(await res.arrayBuffer());
    const iv = vector(bytes);
    return { body: iv ? await decode(bytes.subarray(20), iv, 0) : bytes, type };
  }
  const blob = await res.blob();
  if (blob.size > 1024 * 1024) {
    const iv = vector(new Uint8Array(await blob.slice(0, 20).arrayBuffer()));
    return { body: iv ? blob.slice(20) : blob, type, iv };
  }
  const data = new Uint8Array(await blob.arrayBuffer());
  const iv = vector(data);
  return { body: iv ? await decode(data.subarray(20), iv, 0) : data, type };
}
function remember(id, entry) {
  const size = entry.body.size ?? entry.body.length;
  if (size > LIMIT || kept.has(id)) return;
  kept.set(id, entry);
  keptBytes += size;
  for (const [k, v] of kept) {
    if (keptBytes <= LIMIT && kept.size <= 1024) break;
    kept.delete(k);
    keptBytes -= v.body.size ?? v.body.length;
  }
}
const loading = new Map();
async function load(event, request, rel, url, id) {
  const hit = kept.get(id);
  if (hit) {
    kept.delete(id);
    kept.set(id, hit);
    return hit;
  }
  if (!loading.has(id)) {
    const work = raw(event, request, rel, url).then(async (res) => {
      if (!res.ok) return { res };
      const entry = await materialize(res);
      remember(id, entry);
      return entry;
    }).finally(() => loading.delete(id));
    loading.set(id, work);
  }
  return loading.get(id);
}

`;
}

/**
 * オフライン対応のみ（非暗号化）のブラウザ版 index.html に Service Worker 登録スクリプトを埋め込む。
 * ページ読み込み完了後に登録し、登録できなくてもゲーム自体は動作する（file:// や非 HTTPS 環境では登録しない）。
 */
export function injectServiceWorkerRegister(html: string): string {
  const script = `<script>
if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
  addEventListener("load", function () { navigator.serviceWorker.register(${JSON.stringify(`./${SERVICE_WORKER}`)}).catch(function (e) { console.warn("Service Worker を入れられませんでした（オフラインでは遊べません）", e); }); });
}
</script>`;
  if (!html.includes("</body>")) throw new Error("index.html に </body> が見つかりません");
  return html.replace("</body>", `${script}\n</body>`);
}

/**
 * 暗号化ブラウザ版の index.html にあるエンジン読み込み用 <script type="module"> を、Service Worker 有効化後に動的ロードするスクリプトへ差し替える。
 * file:// や非 HTTPS 環境など Service Worker が利用できない場合はエラーメッセージを表示する。
 */
export function injectServiceWorkerLoader(html: string): string {
  const m = /<script type="module" crossorigin src="([^"]+)"><\/script>/.exec(html);
  if (!m) throw new Error("index.html にエンジンを読む <script type=\"module\"> が見つかりません");
  const loader = `<script>
(function () {
  var src = ${JSON.stringify(m[1])};
  var started = false;
  function boot() {
    if (started) return;
    started = true;
    var s = document.createElement("script");
    s.type = "module";
    s.crossOrigin = "";
    s.src = src;
    document.head.appendChild(s);
  }
  function fail(detail) {
    var p = document.createElement("p");
    p.style.cssText = "color:#ddd;font:16px sans-serif;padding:24px;line-height:1.7";
    p.textContent = "このゲームは https のページで開いてください（Service Worker が使えません）。 / Please open this game on an https page (Service Workers are unavailable). " + (detail || "");
    document.body.appendChild(p);
  }
  if (!("serviceWorker" in navigator)) return fail("");
  var sw = navigator.serviceWorker;
  sw.addEventListener("controllerchange", boot);
  sw.register(${JSON.stringify(`./${SERVICE_WORKER}`)}).then(function () {
    if (sw.controller) return boot();
    return sw.ready.then(function (reg) {
      if (sw.controller) return boot();
      if (reg.active) reg.active.postMessage("lm-claim");
      setTimeout(function () {
        if (sw.controller || started) return;
        // 強制の再読み込み（Shift を押して）で開いたページは Service Worker を通らないので、一度だけ読み直す
        if (!sessionStorage.getItem("lm-sw-reload")) {
          sessionStorage.setItem("lm-sw-reload", "1");
          location.reload();
        } else fail("");
      }, 3000);
    });
  }).catch(function (e) { fail(String(e && e.message || e)); });
})();
</script>`;
  return html.replace(m[0], loader);
}
