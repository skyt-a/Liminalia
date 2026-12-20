/// <reference lib="webworker" />
import "../shims/buffer.ts";
import { fromThisPage, studioApiRequestAllowed } from "./from-this-page.ts";
import { MEDIA_TYPES } from "@liminalia/lang";
import { loadProject, projectFlow } from "@liminalia/project";
import { STUDIO_API, STUDIO_EVENT, STUDIO_LANGUAGE_HEADER, STUDIO_PAGE, STUDIO_RESTART } from "@liminalia/studio/protocol";
import { mobileErrorEn } from "../lang.ts";
import { playerInfo } from "../../../web/player-info.ts";
import { HOT_CHANNEL, MOBILE_API, PLUGINS_CHANGED_EVENT, PLUGINS_NEEDED_EVENT, SAVE_PROBLEM_EVENT, type PluginBundle, type PluginDecision, type SaveProblem, type SessionInfo, type WebExportBundle } from "../protocol.ts";
import { fontsourceStylesheet } from "../fontsource.ts";
import { vfsGet } from "../shims/vfs.ts";
import { createBackend, seedPackages, skippedPlugins, type Backend } from "./backend.ts";
import { activeBundle, bundleFailed, evaluateCommands, forgetOldPluginConsent, needsBundle, onPluginDecisionChange, pluginsInfo, releaseBundleWaiters, saveBundle, setConsent, waitForBundle } from "./plugins.ts";
import { pluginScope } from "./plugin-approval.ts";
import { pluginAsset, shareCheck } from "./plugin-use.ts";
import { workCssFiles } from "./work-css.ts";
import { exportWebGame, prepareWebExport, saveStudioOnlyPlugins, WebExportError } from "./export.ts";
import { FolderWorkspace, restoreSavedFolder, savedFolder } from "./folder.ts";
import { EditorTabs } from "./editor-tabs.ts";
import { prepareSample } from "./sample.ts";
import { ROOT } from "./root.ts";
import { mediaResponse } from "./media.ts";
import { withDocumentHeaders } from "./page-headers.ts";
import { checkedFile, encodePath, hasCopy, keyOf, passiveCopy, passiveFile, pinnedResponse, previousCopy, shippedFiles, unredirected } from "./integrity.ts";

/**
 * モバイル / ブラウザ版 Studio の Service Worker（ブラウザ内で開発サーバーの役割を担う）。
 *   - /__liminalia/studio/api/* : Studio 開発サーバー API（./backend.ts）
 *   - /__mobile/*               : ローカルフォルダ・プラグイン管理 API（../protocol.ts）
 *   - /?studio=1 など           : Web プレイヤー（player.html）、project/ と assets/ をワークスペースから配信
 *   - /__liminalia/cast         : 立ち絵の位置調整画面（caster.html）
 * Service Worker が停止・再起動されても状態を維持できるよう、セッション情報は IndexedDB から復元する（ready）。
 */
const sw = self as unknown as ServiceWorkerGlobalScope;
declare const __STARTUP_FILES__: string[];
declare const __BUILD__: string;
declare const __PRECACHE_FILES__: string[];
declare const __PINNED_FILES__: Record<string, string>;
declare const __FILE_HASHES__: Record<string, string>;

const CACHE = `liminalia-mobile-${__BUILD__}`;
/** ビルド時に埋め込んだ SHA-256 マップで整合性を検証してから配信アセットを返すリーダー（./integrity.ts。エクスポート処理でも共用）。 */
const shipped = shippedFiles({ cacheName: CACHE, hashes: __FILE_HASHES__, pinned: __PINNED_FILES__, caches, fetch: (input, init) => fetch(input, init) });
const expectedHash = (key: string | null): string | undefined => (key !== null && Object.hasOwn(__FILE_HASHES__, key) ? __FILE_HASHES__[key] : undefined);
const CASTER_PAGE = "/__liminalia/cast";
const hot = new BroadcastChannel(HOT_CHANNEL);
const notifyPlugins = (session: string) => hot.postMessage({ event: PLUGINS_CHANGED_EVENT, data: session });
onPluginDecisionChange(notifyPlugins);

let folder: FolderWorkspace | null = null;
let waitingFolder: string | null = null;
let backend: Backend | null = null;
let restoring: Promise<void> | null = null;
let activePlugins: PluginBundle | null = null;
let pluginError: string | null = null;
let openingFolder = false;
let updatingPluginConsent = false;
const editors = new EditorTabs();
const scopeOf = (ws: FolderWorkspace) => pluginScope(ws, () => ws === folder && ws.isMounted());
let mounting = 0;
const active = () => folder;

/** ワークスペース上に Studio 開発サーバーインスタンスを構築する（同意済みプラグインがバンドル済みであればそのコマンドも登録する）。 */
async function mountBackend(ws: FolderWorkspace): Promise<void> {
  if (folder !== ws) return;
  const generation = ++mounting;
  seedPackages();
  const bundle = await activeBundle(scopeOf(ws), loadProject(ROOT));
  if (folder !== ws || !ws.isMounted() || mounting !== generation) return;
  backend?.dispose();
  const evaluated = evaluateCommands(bundle);
  pluginError = evaluated.error;
  activePlugins = evaluated.error ? null : bundle;
  const b = createBackend(
    (event, data) => hot.postMessage({ event, data, folderSession: ws.session }),
    (path) => ws.bytes(path),
    evaluated.commands,
    () => sw.registration.waiting !== null,
  );
  backend = b;
  ws.onRemoteChange = (event, path) => b.emit(event, path);
  // 再起動直後の Service Worker はメモリ上にプラグインバンドルを持たないため（IndexedDB 非永続化）、開いている Studio 画面に再バンドルを要求する。
  // バンドル処理中に必要なファイル取得リクエストもこの Service Worker を経由するため、デッドロックを避けてここでは完了を待たない
  if (!bundle && (await needsBundle(scopeOf(ws), b.project))) hot.postMessage({ event: PLUGINS_NEEDED_EVENT, data: null, folderSession: ws.session });
}

/**
 * 通常の Studio API も、登録済みのコマンドを呼ぶ直前に照合する。
 * 照合中に別作品や新しい許可へ切り替わった要求は、別のサーバーに流用しない。
 */
const checkedBackend = shareCheck(async (original: Backend): Promise<Backend | null> => {
  const ws = active();
  const installed = activePlugins;
  if (!ws || backend !== original || openingFolder) return null;
  if (!installed) return original;
  const verified = await activeBundle(scopeOf(ws), original.project);
  if (active() !== ws || backend !== original || openingFolder) return null;
  if (verified === installed) return original;
  await mountBackend(ws);
  return active() === ws && !openingFolder && !activePlugins ? backend : null;
});

/**
 * 同意済みプラグインのバンドルがこの Service Worker インスタンス上にまだ存在しない場合（再起動後やソース更新時）、
 * 開いている Studio 画面に再バンドルを要求して完了を待機する（バンドル自体は IndexedDB に保存しない: ./plugins.ts）。
 */
async function pluginsReady(ws: FolderWorkspace): Promise<PluginBundle | null> {
  if (!backend || folder !== ws || openingFolder) return null;
  if (activePlugins && !await checkedBackend(backend)) return null;
  if (!activePlugins && backend && folder === ws) {
    await waitForBundle(scopeOf(ws), backend.project, () => hot.postMessage({ event: PLUGINS_NEEDED_EVENT, data: null, folderSession: ws.session }));
  }
  return folder === ws && !openingFolder ? activePlugins : null;
}

/** 全タブを閉じるとフォルダハンドルのアクセス権限が失効する場合があるため、失効時はワークスペースを閉じて再取得を促す。 */
async function checkFolder(): Promise<void> {
  const ws = active();
  if (ws?.id !== "local" || openingFolder) return;
  const saved = await savedFolder();
  if (saved?.permission === "granted" || ws !== active() || openingFolder) return;
  openingFolder = true;
  try {
    await editors.drain();
    waitingFolder = ws.name;
    ws.disconnect();
    folder = null;
    backend?.dispose();
    backend = null;
  } finally {
    openingFolder = false;
  }
  notifyPlugins(ws.session);
}

function ready(): Promise<void> {
  return (restoring ??= (async () => {
    const restored = await restoreSavedFolder(async (restoredFolder) => {
      folder = restoredFolder;
      await mountBackend(restoredFolder);
    });
    waitingFolder = restored.waitingFolder;
  })().catch((e) => {
    restoring = null;
    throw e;
  }));
}

/** ローカルフォルダへの保存失敗時のエラー情報。保存に成功したら null にリセットして画面へ通知する。 */
let saveProblem: SaveProblem | null = null;

const isQuota = (e: unknown) => e instanceof DOMException && (e.name === "QuotaExceededError" || e.name === "NS_ERROR_DOM_QUOTA_REACHED");
const saveKindOf = (_ws: FolderWorkspace, _e: unknown): SaveProblem["kind"] => "folder";

/** 未書き込み分は次回再試行する。別の要求でバナーの状態が変わっても、今回の書き込み結果を返す。 */
async function flushActive(): Promise<SaveProblem | null> {
  const ws = active();
  if (!ws) return null;
  let problem: SaveProblem | null = null;
  try {
    await ws.flush();
  } catch (e) {
    problem = { kind: saveKindOf(ws, e), message: e instanceof Error ? e.message : String(e) };
  }
  if (ws === active() && (problem || saveProblem)) {
    saveProblem = problem;
    hot.postMessage({ event: SAVE_PROBLEM_EVENT, data: problem, folderSession: ws.session });
  }
  return problem;
}

/** 別のワークスペースへ切り替える前に未保存変更をフラッシュする。書き出しに失敗した場合はデータ消失を防ぐため切り替えを中断する。 */
async function flushBeforeLeaving(): Promise<void> {
  const ws = active();
  if (!ws) return;
  try {
    await ws.flush();
  } catch (e) {
    throw Object.assign(new Error(e instanceof Error ? e.message : String(e)), { saveKind: saveKindOf(ws, e) });
  }
}

const script = (code: string) => new Response(code, { headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store" } });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
const isEn = (request: Request) => request.headers.get(STUDIO_LANGUAGE_HEADER) === "en";
const errText = (request: Request, ja: string) => (isEn(request) ? mobileErrorEn(ja) : ja);
/**
 * エラーレスポンスを生成する。kind に応じてフロントエンド側で表示メッセージと復旧アクションを決定する（../app/problem.ts）。
 * retryAt はレート制限解除時刻、ストレージ書き込みエラーの kind は quota / device / folder のいずれかとなる。
 */
function failure(e: unknown): Response {
  const message = e instanceof Error ? e.message : String(e);
  const saveKind = (e as { saveKind?: string } | null)?.saveKind;
  if (saveKind) return json(507, { error: message, kind: saveKind });
  if (e instanceof WebExportError) return json(422, { error: message, guidance: e.guidance });
  if (isQuota(e)) return json(507, { error: message, kind: "quota" });
  if (e instanceof TypeError && /fetch|network|load/i.test(message)) return json(503, { error: message, kind: "offline" });
  return json(500, { error: message });
}

// 409 は同じファイルの競合マージ専用。別の作業場なら本文を渡さず、保存失敗として手元の編集を残す。
const changedFolder = (request: Request) => json(412, { error: isEn(request)
  ? "The project changed. Copy your unsaved edits before closing this tab."
  : "作品が切り替わりました。未保存の編集を控えてから、このタブを閉じてください。" });
const busyFolder = (request: Request) => json(423, { error: errText(request, "フォルダを開いています") });

/** プレイヤーの途中再生やドラフト参照と、検査済みのダウンロードリンクは読取専用のまま許可する。 */
async function canReadWithoutEditor(event: FetchEvent): Promise<boolean> {
  const { request, clientId } = event;
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  if (!clientId || request.mode === "navigate") return true;
  const client = await sw.clients.get(clientId);
  if (!client) return false;
  const path = new URL(client.url).pathname.replace(/\/$/, "");
  return path !== STUDIO_PAGE && path !== STUDIO_RESTART && path !== CASTER_PAGE && path !== "/studio.html" && path !== "/caster.html";
}

async function control(event: FetchEvent, path: string, url: URL): Promise<Response> {
  const { request } = event;
  await ready();
  if (path === "/editor" || path === "/flush" || path === "/saving" || path === "/close" || path === "/rescan" || path === "/export/studio-only") {
    const ws = active();
    if (!ws || !await editors.matches(event.clientId, ws.session) || ws !== active()) return changedFolder(request);
    if (openingFolder) return busyFolder(request);
    if (path === "/editor" && request.method === "GET") return json(200, { folderSession: ws.session, draftScope: ws.draftScope });
  }
  switch (`${request.method} ${path}`) {
    case "GET /session": {
      await checkFolder();
      const info: SessionInfo = { sample: !!folder && folder.id !== "local", folder: backend ? folder?.name ?? null : null, waitingFolder, skippedPlugins: skippedPlugins() };
      return json(200, info);
    }
    case "POST /open-sample":
    case "POST /open-folder": {
      const sample = path === "/open-sample" ? (isEn(request) ? "sample-en" : "sample-ja") : null;
      const saved = sample ? null : await savedFolder();
      if (!sample && !saved) return json(400, { error: errText(request, "フォルダが選択されていません") });
      if (saved && saved.permission !== "granted") return json(403, { error: errText(request, "フォルダへの権限がありません") });
      if (openingFolder || updatingPluginConsent) return json(409, { error: errText(request, "フォルダを開いています") });
      openingFolder = true;
      const previous = active();
      try {
        const root = sample ? await prepareSample(sample, shipped, Object.keys(__FILE_HASHES__)) : saved?.handle;
        await editors.drain();
        await flushBeforeLeaving();
        folder = await FolderWorkspace.open(root!, false, sample ?? "local");
        backend?.dispose();
        backend = null;
        activePlugins = null;
        waitingFolder = null;
        saveProblem = null;
        await mountBackend(folder);
      } finally {
        openingFolder = false;
        if (previous && previous !== active()) notifyPlugins(previous.session);
      }
      return json(200, { ok: true });
    }
    case "POST /close": {
      if (openingFolder || updatingPluginConsent) return json(409, { error: errText(request, "フォルダを開いています") });
      const previous = active();
      openingFolder = true;
      try {
        await editors.drain();
        await flushBeforeLeaving();
        await FolderWorkspace.forget();
        backend?.dispose();
        backend = null;
        activePlugins = null;
        folder?.disconnect();
        folder = null;
        saveProblem = null;
      } finally {
        openingFolder = false;
        if (previous && previous !== active()) notifyPlugins(previous.session);
      }
      return json(200, { ok: true });
    }
    case "GET /saving":
      return json(200, { problem: saveProblem });
    case "POST /flush":
      return json(200, { problem: await flushActive() });

  }
  const current = active();
  if (!current) return json(412, { error: errText(request, "プロジェクトを開いていません") });
  const stale = () => json(409, { error: isEn(request)
    ? "The project or plugin files changed. Reopen the project and check the plugins again."
    : "プロジェクトかプラグインが変わりました。作品を開き直して、もう一度プラグインを確認してください。" });
  if (openingFolder && (path.startsWith("/plugins") || path === "/repo-file" || path.startsWith("/export"))) return stale();
  switch (`${request.method} ${path}`) {
    case "GET /export":
      return json(200, await prepareWebExport(current, isEn(request)));
    case "GET /export/font-css": {
      if (url.searchParams.get("folderSession") !== current.session) return stale();
      const path = url.searchParams.get("path") ?? "";
      const file = fontsourceStylesheet(path) === path ? await current.fontsourceFile(path) : null;
      if (!file) return json(404, { error: errText(request, "フォントのスタイルシートが見つかりませんでした") });
      return new Response(file, { headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      } });
    }
    case "POST /export/studio-only": {
      const body = await request.json().catch(() => {
        // 不正な JSON ボディも後続のバリデーションで 400 エラーとして統一的に返す
        return null;
      }) as { folderSession?: unknown; plugins?: unknown } | null;
      if (!Array.isArray(body?.plugins) || !body.plugins.length || !body.plugins.every((spec: unknown) => typeof spec === "string")) {
        return json(400, { error: errText(request, "Studio 専用プラグインの選択内容が正しくありません") });
      }
      const isActive = () => !openingFolder && current === active() && current.session === body.folderSession;
      if (openingFolder || current !== active()) return stale();
      const plugins = body.plugins;
      await editors.track(async () => {
        await saveStudioOnlyPlugins(current, plugins, isActive, isEn(request));
        await current.flush();
      });
      return json(200, { ok: true });
    }
    case "POST /export": {
      const body = (await request.json().catch(() => { /* 形式が不正ならセッション不一致として拒否する。 */ return null; })) as { folderSession?: unknown; stamp?: unknown; bundle?: WebExportBundle | null } | null;
      if (!body || openingFolder || current !== active() || current.session !== body.folderSession || typeof body.stamp !== "string") {
        // 設定上の書き出し不可の理由は従来どおり返すが、セッションが一致しない場合は作成しない。
        if (!body && !openingFolder && current === active()) await prepareWebExport(current, isEn(request));
        return json(409, { error: errText(request, "開いているプロジェクトが変わりました。もう一度「書き出し」を実行してください。") });
      }
      // 旧バージョンの UI から target=windows / mac が送られる場合があるが、ブラウザ版は Web 用 ZIP のみを出力する
      const target = url.searchParams.get("target") ?? "browser";
      if (target !== "browser") return json(400, { error: errText(request, "ブラウザ版はブラウザ向けの ZIP だけを書き出します。Windows 版と Mac 版は制作アプリの Liminalia Studio で書き出してください") });
      return exportWebGame(current, shipped, isEn(request), body.bundle ?? null, body.stamp, (done) => event.waitUntil(done));
    }
    case "GET /player":
      return json(200, playerInfo(backend!.project, { dev: true }));
    case "GET /plugins": {
      const info = await pluginsInfo(scopeOf(current), backend!.project);
      if (current !== active()) return stale();
      if (activePlugins && !info.built && backend) await checkedBackend(backend);
      return json(200, info);
    }
    case "POST /plugins/consent": {
      // 実行許可を渡すのは、プラグインを読み込んでいない入口の確認画面だけ。
      const client = event.clientId && await sw.clients.get(event.clientId);
      if (!client || client.type !== "window" || !/^\/app(?:\/index\.html|\/)?$/.test(new URL(client.url).pathname)) {
        return json(403, { error: errText(request, "別のページからの操作は許可されていません") });
      }
      const decision = await request.json().catch(() => { /* 不正な入力は変更済みとして拒否する。 */ return null; }) as PluginDecision | null;
      if (!decision || openingFolder || updatingPluginConsent || current !== active()) return stale();
      updatingPluginConsent = true;
      try {
        if (!await current.withFreshFiles(() => setConsent(scopeOf(current), loadProject(ROOT), decision))) return stale();
        await mountBackend(current);
      } finally {
        updatingPluginConsent = false;
        releaseBundleWaiters();
      }
      return json(200, { ok: true });
    }
    case "POST /plugins/bundle": {
      const bundle = await request.json() as PluginBundle;
      if (openingFolder || updatingPluginConsent || current !== active() || !await saveBundle(scopeOf(current), backend!.project, bundle)) return stale();
      try {
        await mountBackend(current);
      } finally {
        releaseBundleWaiters();
      }
      hot.postMessage({ event: STUDIO_EVENT, data: { type: "config-changed" }, folderSession: current.session });
      return json(200, { error: pluginError });
    }
    case "POST /plugins/bundle-failed": {
      const body = await request.json() as { stamp: string };
      if (openingFolder || updatingPluginConsent || current !== active() || !await bundleFailed(scopeOf(current), backend!.project, body?.stamp)) return stale();
      return json(200, { ok: true });
    }
    case "GET /plugins/active": {
      const bundle = await pluginsReady(current);
      if (current !== active() || openingFolder) return stale();
      return json(200, { folderSession: current.session, stamp: bundle?.stamp ?? null, active: !!bundle, css: !!bundle?.css.trim(), error: pluginError, skipped: skippedPlugins() });
    }
    case "GET /plugins/web.js":
      return script(pluginAsset(await pluginsReady(current), url.searchParams.get("stamp"))?.web ?? "export const commands = [], web = [];");
    case "GET /plugins/studio.js":
      return script(pluginAsset(await pluginsReady(current), url.searchParams.get("stamp"))?.studio ?? "export const studio = [];");
    case "GET /work-css":
      return json(200, await workCssFiles(backend!.project, (local) => (vfsGet(local) ? current.bytes(local) : Promise.resolve(null))));
    case "GET /plugins/bundle.css":
      return new Response(pluginAsset(await pluginsReady(current), url.searchParams.get("stamp"))?.css ?? "", { headers: { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "no-store" } });
    case "GET /repo-file": {
      const name = url.searchParams.get("path") ?? "";
      if (url.searchParams.get("folderSession") !== current.session) return stale();
      const file = await current.pluginFile(name);
      if (current !== active()) return stale();
      if (!file) return json(404, { error: errText(request, "ファイルが見つかりません") });
      // プロジェクト内のファイルをそのまま返すが、MIME スニッフィングや HTML としての描画・スクリプト実行はヘッダーで厳格に禁止する
      const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
      return new Response(file as BodyInit, { headers: { "Content-Type": TYPES[ext] ?? "application/octet-stream", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox", "Cache-Control": "no-store" } });
    }
    case "POST /rescan": {
      const all = url.searchParams.get("all") === "1";
      const changed = await current.rescan(all);
      if (current !== active()) return stale();
      if (activePlugins && backend) await checkedBackend(backend);
      return json(200, { changed });
    }
  }

  return json(404, { error: errText(request, "この操作には対応していません") });
}

/** 拡張子（ドットなし）→ Content-Type の対応表。メディアアセットはエクスポート処理と共通の @liminalia/lang の MEDIA_TYPES を使用する。 */
const TYPES: Record<string, string> = {
  lim: "text/plain; charset=utf-8",
  json: "application/json; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  css: "text/css",
  ...Object.fromEntries(Object.entries(MEDIA_TYPES).map(([ext, type]) => [ext.slice(1), type])),
};

/** ワークスペース内のファイルを配信する。音声・動画再生のため Range リクエストに対応する（Safari は Range 対応が必須）。 */
async function serveFile(request: Request, local: string): Promise<Response> {
  const current = active();
  if (!current || !vfsGet(local)) return new Response("Not Found", { status: 404 });
  const data = await current.responseBody(local);
  if (!data) return new Response("Not Found", { status: 404 });
  const ext = local.slice(local.lastIndexOf(".") + 1).toLowerCase();
  const headers = new Headers({ "Content-Type": TYPES[ext] ?? "application/octet-stream", "Cache-Control": "no-cache", "Accept-Ranges": "bytes", "X-Content-Type-Options": "nosniff" });
  // SVG を直接開いた場合でも内部スクリプトが実行されないよう CSP sandbox を付与する
  if (ext === "svg") headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  return mediaResponse(request, data, headers);
}

/** Web プレイヤーが参照する /project/* および /assets/* を配信する（開発サーバーの vite.config.ts と同一パス構成）。 */
async function serveProject(request: Request, pathname: string): Promise<Response> {
  await ready();
  if (!backend) return new Response("Not Found", { status: 404 });
  const p = backend.project;
  const rel = decodeURIComponent(pathname);
  if (rel === "/project/flow.json") return json(200, await projectFlow(p));
  if (rel === "/project/cast.json") return serveFile(request, p.paths.cast);
  if (rel === "/project/voice-lock.json") return serveFile(request, p.paths.voiceLock);
  const map: [string, string][] = [
    ["/project/scenario/", p.paths.scenario],
    ["/project/data/", p.paths.data],
    ["/project/lang/", p.paths.lang],
    ["/assets/", p.paths.assets],
  ];
  for (const [prefix, dir] of map) {
    if (rel.startsWith(prefix)) {
      const name = rel.slice(prefix.length);
      if (name.split("/").includes("..")) return new Response("Forbidden", { status: 403 });
      return serveFile(request, `${dir}/${name}`);
    }
  }
  return new Response("Not Found", { status: 404 });
}

/**
 * この Service Worker と同じビルドの HTML シェルを返す（新バージョンのデプロイ中もバージョンの不整合を防ぐ）。
 * 本文は常に Service Worker 内の固定データ（__PINNED_FILES__）から返し、プラグインから書き換えられ得る Cache Storage 上の HTML 本文は使用しない。
 * Cache Storage 側のエントリ有無は、このバージョンのアセット群がプリキャッシュ済みか（オフライン起動可能か）の判定にのみ利用する。
 */
async function page(name: string): Promise<Response> {
  const pinned = pinnedFile(name);
  if (pinned && await hasCopy(caches, CACHE, name)) return pinned;
  try {
    // The browser can evict Cache Storage while leaving the worker installed.
    const response = await unredirected(await fetch(name, { cache: "no-cache" }));
    if (response.ok) return pinned ?? response;
  } catch {
    // There is no installed shell to fall back to without a connection.
  }
  return offlinePage();
}

const pinnedFile = (name: string): Response | undefined => pinnedResponse(__PINNED_FILES__, name);

/** ネットワークから再取得する（HTTP キャッシュ上の古いレスポンスを使わず再検証させる）。 */
const fetchFresh = async (key: string) => unredirected(await fetch(encodePath(key), { cache: "no-cache" }));

/** 検証後に Cache Storage へ保存しておく対象アセットか判定する（プリキャッシュ対象とオンデマンドキャッシュの esbuild.wasm。デスクトップ用ランタイム等は対象外）。 */
const keepsCopy = (key: string) => key.startsWith("/m/") || key.startsWith("/export-player/") || key === "/esbuild.wasm";

/** ハッシュ表に登録されたアセットを検証して返す。キャッシュが不一致なら破棄してネットワークから再取得し、ネットワーク応答も不一致ならエラーにする。 */
async function serveChecked(key: string, expected: string): Promise<Response> {
  const url = encodePath(key);
  const cache = await caches.open(CACHE);
  const checked = await checkedFile(key, expected, {
    cached: () => cache.match(url),
    discard: () => cache.delete(url),
    network: () => fetchFresh(key),
  });
  if (checked.ok) {
    // 容量不足等でキャッシュ更新に失敗しても検証済みレスポンス自体は返せる（次回要求時に再度ネットワークから取得）。
    // また waitUntil には渡さない: キャッシュ書き込み失敗は致命的ではなく、リクエスト処理を引き延ばすと
    // 開いたままのタブで次世代 Service Worker への切り替えがブロックされるため
    if (checked.from === "network" && keepsCopy(key)) void cache.put(url, checked.again()).catch(() => {
      // キャッシュ保存失敗（クォータ超過など）は無視し、次回アクセス時に再取得する
    });
    return checked.response;
  }
  if (checked.reason === "missing") return new Response("Not Found", { status: checked.status, headers: { "Cache-Control": "no-store" } });
  console.warn(`${key} does not match this version of Liminalia Studio`);
  return new Response("This file does not match this version of Liminalia Studio.", { status: 502, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}

/**
 * オフラインかつ未キャッシュのページを開こうとした際のフォールバック画面を生成する。
 * 生テキストや JSON エラー画面で行き止まりにせず、再読み込みまたはエントリ画面への導線を表示する（UI 設定を読めないためブラウザ言語を使用）。
 */
function offlinePage(): Response {
  const ja = sw.navigator.language.toLowerCase().startsWith("ja");
  const t = ja
    ? { title: "オフラインです", note: "このページはまだ端末に保存されていません。電波のある所で読み込み直してください。", retry: "読み込み直す", home: "プロジェクトの一覧へ" }
    : { title: "You're offline", note: "This page isn't saved on this device yet. Reload it where you have a connection.", retry: "Reload", home: "Back to projects" };
  const html = `<!doctype html><html lang="${ja ? "ja" : "en"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="theme-color" content="#121113"><title>Liminalia Studio</title><style>
:root { color-scheme: dark; font-family: system-ui, sans-serif; }
body { margin: 0; min-height: 100dvh; display: grid; place-content: center; gap: 16px; padding: 24px; background: #121113; color: #eeeef0; text-align: center; }
h1 { margin: 0; font-size: 20px; }
p { margin: 0; color: #b5b2bc; font-size: 15px; line-height: 1.7; }
a { display: grid; place-items: center; min-height: 48px; padding: 0 20px; border-radius: 12px; font: inherit; font-size: 16px; font-weight: 700; text-decoration: none; }
.retry { border: 0; background: #6e56cf; color: #fff; }
.home { border: 0.5px solid #49474e; color: #eeeef0; }
</style></head><body><h1>${t.title}</h1><p>${t.note}</p><a class="retry" href="">${t.retry}</a><a class="home" href="/app/">${t.home}</a></body></html>`;
  // 再読み込みは同一 URL への通常リンクで実装し、インラインスクリプトやイベントハンドラ属性を使用しない
  return new Response(html, { status: 503, headers: {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'",
  } });
}

async function route(event: FetchEvent, url: URL): Promise<Response> {
  const { request } = event;
  const path = url.pathname.replace(/\/$/, "") || "/";
  if (path.startsWith(`${MOBILE_API}/`)) {
    // 外部サイトのフォーム送信やリンク遷移からのリクエストは拒否する（プラグイン同意や変更破棄などの CSRF を防止）
    if (!fromThisPage(request)) return json(403, { error: errText(request, "別のページからの操作は許可されていません") });
    return control(event, path.slice(MOBILE_API.length), url)
      .then(async (r) => {
        if (r.ok && path !== `${MOBILE_API}/flush` && path !== `${MOBILE_API}/saving`) await flushActive();
        return r;
      })
      .catch(failure);
  }
  if (path.startsWith(`${STUDIO_API}/`) || path.startsWith("/__liminalia/api/")) {
    // 外部サイトからのリンク遷移や iframe 埋め込みによる Studio API 呼び出しを拒否する（同一オリジンのダウンロードリンクのみ許可）
    if (!studioApiRequestAllowed(request)) return json(403, { error: errText(request, "別のページからの操作は許可されていません") });
    await ready();
    if (!backend) return json(412, { error: errText(request, "プロジェクトを開いていません") });
    // 更新系リクエストの前にローカルフォルダのシナリオ等に外部変更がないか軽量スキャンする（変更があればフロントエンド側のマージ同期へ回す）
    const ws = active();
    if (!ws || (!await editors.matches(event.clientId, ws.session) && !await canReadWithoutEditor(event)) || ws !== active()) return changedFolder(request);
    if (openingFolder) return busyFolder(request);
    if (request.method !== "GET") await ws.rescan(false);
    if (ws !== active()) return changedFolder(request);
    // コマンド未登録なら、通常の編集操作ではプラグインの再読込をしない。
    const checked = activePlugins?.commands && backend ? await checkedBackend(backend) : backend;
    if (ws !== active() || !ws.isMounted()) return changedFolder(request);
    if (openingFolder) return busyFolder(request);
    if (!checked || checked !== backend) return json(412, { error: isEn(request)
      ? "The plugins changed. Keep your edits and check the plugins again."
      : "プラグインが変わりました。編集中の内容を控えてから、もう一度確認してください。" });
    return editors.track(async () => {
      const response = await checked.dispatch(request);
      const problem = await flushActive();
      // PUT 成功や GET・409 の照合結果を受けると、エディタは控えを消去できる。
      // 原稿が VFS にしかない間は、いずれも実ファイルの確定値として返さない。
      if (path === `${STUDIO_API}/file`) {
        if (ws !== active() || !ws.isMounted()) return changedFolder(request);
        if (problem) return json(507, { error: problem.message, kind: problem.kind });
      }
      return response;
    });
  }
  if (request.mode === "navigate" && (path === STUDIO_PAGE || path === STUDIO_RESTART)) {
    await ready();
    await checkFolder();
    // フォルダを開けない状態でリダイレクトした際、エントリ画面側で再び /studio へ自動遷移して無限ループにならないよう ?choose=1 を付与する
    const current = active();
    if (current && backend) {
      const info = await pluginsInfo(scopeOf(current), backend.project);
      if (openingFolder || current !== active()) return Response.redirect(new URL("/app/?choose=1", url), 302);
      if (info.plugins.length && info.consent === null) return Response.redirect(new URL("/app/", url), 302);
      await editors.register(event.resultingClientId, current.session);
    }
    return backend ? page("/studio.html") : Response.redirect(new URL("/app/?choose=1", url), 302);
  }
  // 立ち絵の位置調整画面（キャラクター画面の「位置」タブ内 iframe）。対応 API の /__liminalia/api/ は上の分岐で処理する
  if (request.mode === "navigate" && path === CASTER_PAGE) {
    await ready();
    const current = active();
    if (!current || !backend) return Response.redirect(new URL("/app/", url), 302);
    // 旧タブで初めて「位置」を開いても、現在の別作品には紐付けない。
    if (url.searchParams.get("embed") === "1" && url.searchParams.get("folderSession") !== current.session) return changedFolder(request);
    if (openingFolder) return busyFolder(request);
    await editors.register(event.resultingClientId, current.session);
    return page("/caster.html");
  }
  if (path === "/" && request.mode === "navigate") {
    if (url.search === "") return Response.redirect("/app/", 302);
    return page("/player.html");
  }
  if (path === "/app" && request.mode === "navigate") return page("/app/");
  if (path.startsWith("/project/") || path.startsWith("/assets/")) return serveProject(request, path).catch(failure);
  // アプリ本体の静的アセット。Cache Storage はプラグインから改ざんされ得るため、固定データまたは SHA-256 検証を通過したもののみ返す（./integrity.ts）
  const key = keyOf(url.pathname);
  if (key !== null && Object.hasOwn(__PINNED_FILES__, key)) return page(key);
  const expected = expectedHash(key);
  if (key !== null && expected) return serveChecked(key, expected);
  // ハッシュ表にないパスは、フォントや画像などスクリプト実行リスクのない拡張子のみキャッシュからの応答を許可する（Content-Type は拡張子から決定）
  const passive = key !== null ? await passiveCopy(caches, CACHE, key) : undefined;
  if (passive) return passive;
  let r: Response | undefined;
  let failed: unknown;
  try {
    r = await fetch(request);
  } catch (e) {
    failed = e;
  }
  // 旧版の JS / CSS は現バージョンの固定ハッシュでは照合できないため、旧 Cache Storage から実行しない。
  if (!r) {
    // ナビゲーション時にオフラインかつキャッシュもない場合は、JSON エラーではなくオフライン案内画面を返す
    if (request.mode === "navigate") return offlinePage();
    throw failed;
  }
  // フォントと画像は初回使用時にオンデマンドでキャッシュする（非実行アセットのみ。スクリプト類はハッシュ表にあるものだけを serveChecked が保存する）
  if (r.ok && key !== null && key.startsWith("/m/") && passiveFile(key)) {
    const copy = r.clone();
    // 容量不足等でキャッシュ保存に失敗してもレスポンス自体は返せる（次回要求時に再取得）。
    // waitUntil には渡さない（serveChecked と同じ理由に加え、clone した側の cache.put が返却側ボディの消費状況に引きずられないようにするため）
    void caches.open(CACHE).then((c) => c.put(request, copy)).catch(() => {
      // キャッシュ保存失敗（クォータ超過など）は無視し、次回アクセス時に再取得する
    });
  }
  return r;
}

/** 一括取得は初回だけ。更新時は前の版から変更のないファイルを再利用する。 */
async function startupChunks(): Promise<Record<string, unknown>> {
  try {
    const response = await fetchFresh("/startup.json");
    if (response.ok) {
      const chunks = await response.json();
      if (chunks && typeof chunks === "object") return chunks;
    }
  } catch {
    // 配信切り替え中などで取得できなければ個別に取得する。
  }
  return {};
}

sw.addEventListener("install", (event: ExtendableEvent) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      const packed = new Set(__STARTUP_FILES__);
      const firstInstall = packed.size > 0 && !(await caches.keys()).some((name) => name !== CACHE && name.startsWith("liminalia-mobile-"));
      const chunks = firstInstall ? startupChunks() : null;
      try {
        await Promise.all(__PRECACHE_FILES__.map(async (name) => {
          const pinned = pinnedFile(name);
          if (pinned) return cache.put(name, pinned);
          const expected = expectedHash(name);
          if (!expected) {
            const response = await fetchFresh(name);
            if (!response.ok) throw new Error(`${name} をオフライン用に保存できませんでした`);
            return cache.put(name, response);
          }
          // コンテンツハッシュ付きアセットは旧バージョンのキャッシュに同名ファイルがあり SHA-256 が一致する場合のみ再利用し、不一致ならネットワークから取得する。
          // ネットワーク取得分もハッシュが一致しない場合は install を失敗させて旧バージョンの稼働を維持する
          const reusable = name.startsWith("/m/") || name.startsWith("/export-player/engine/");
          // JSON の内容も旧キャッシュと同じく未検証の候補。欠落や不一致なら個別の配信元で再試行する。
          const cached = async () => {
            if (!firstInstall) return reusable ? previousCopy(caches, CACHE, name) : undefined;
            if (!chunks || !packed.has(name)) return undefined;
            const body = (await chunks)[name];
            return typeof body === "string" ? new Response(body) : undefined;
          };
          const checked = await checkedFile(name, expected, {
            cached,
            network: () => fetchFresh(name),
          });
          if (!checked.ok) throw new Error(`${name} をオフライン用に保存できませんでした（${checked.reason}）`);
          await cache.put(name, checked.response);
        }));
      } catch (error) {
        await caches.delete(CACHE);
        throw error;
      }
      await sw.skipWaiting();
    })(),
  );
});

sw.addEventListener("activate", (event: ExtendableEvent) => {
  event.waitUntil(
    (async () => {
      // Open tabs may still lazy-load a hashed chunk from the preceding release after claim().
      await sw.clients.claim();
      const previous = (await caches.keys()).filter((key) => key !== CACHE && key.startsWith("liminalia-mobile-"));
      await Promise.all(previous.slice(0, -1).map((key) => caches.delete(key)));
      // 旧仕様でフォルダ名文字列に紐付けていたプラグイン同意レコードを削除する（現在はディレクトリハンドル実体に紐付け。失敗しても動作に影響しないため更新は止めない）
      await forgetOldPluginConsent().catch((e: unknown) => console.warn("Could not remove old plugin consent records", e));
      // 廃止した GitHub ログイン用 HttpOnly Cookie は配信側 Worker でしか削除できないため、バージョン更新時に /auth/forget を呼んで削除させる（src/worker/index.ts）。
      // activate 完了までページリクエストがブロックされないよう応答は待たず、オフライン等で失敗した場合は次回更新時に再試行する
      void fetch("/auth/forget", { credentials: "same-origin", cache: "no-store" }).catch(() => {
        // オフライン時は無視する（動作には影響せず、次回更新時に再試行される）
      });
    })(),
  );
});

sw.addEventListener("fetch", (event: FetchEvent) => {
  const url = new URL(event.request.url);
  if (url.origin !== location.origin) return;
  // ブラウザデータ全消去エンドポイント（/reset）は Clear-Site-Data ヘッダーを有効にするため Service Worker で捕捉せず配信側 Worker へ直接通す（src/worker/index.ts）
  if (url.pathname === "/reset") return;
  // Service Worker が直接返す HTML レスポンスには配信サーバーの _headers が付かないため、ここでセキュリティヘッダーを付与する
  event.respondWith(route(event, url).catch(failure).then(withDocumentHeaders));
});
