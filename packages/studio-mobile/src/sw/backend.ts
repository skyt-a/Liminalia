import { loadProject, setCommandImporter, type Project } from "@liminalia/project";
import type { CommandPlugin } from "@liminalia/plugin-host";
import stdCommands from "@liminalia/std/commands";
import { setScreenTable, setScreenTemplateRules, setSweepPause, setUiStringTable, studioServer } from "@liminalia/studio/server";
import { casterServer } from "../../../web/src/caster/server.ts";
import { liveConfig } from "../../../web/player-info.ts";
import { uiStringTable } from "../../../web/src/system/ui-strings.ts";
import { screenPreviewTable } from "../../../web/src/screen-preview/samples.ts";
import { screenTemplateRules } from "@liminalia/screens/rules";
import { resolve } from "../shims/node-path.ts";
import { existsSync, vfsEntries, vfsGet, vfsOnWrite, vfsPut } from "../shims/vfs.ts";
import { STUDIO_API } from "@liminalia/studio/protocol";
import { STUDIO_SHARED_PATH } from "./eager.ts";
import { ROOT } from "./root.ts";
import { touchesLiveConfig } from "./live-files.ts";
import { touchesWorkCss, WORK_CSS_CHANGED } from "./work-css.ts";

/**
 * Studio 開発サーバー（@liminalia/studio/server）を Service Worker 内でそのまま動作させるアダプタ。
 * Vite 開発サーバー互換の最小インターフェース（middlewares・watcher・ws）を渡し、fetch の Request を Node.js の req / res 形式に変換してルーティングする。
 * VFS へのファイル書き込みは chokidar と同形式で watcher に通知し、ws.send は BroadcastChannel 経由でクライアント画面へ配信する。
 */
const encoder = new TextEncoder();
const STD_DIR = "/__packages/@liminalia/std";

type Middleware = (req: unknown, res: unknown, next: () => void) => void;
type WatchEvent = "add" | "change" | "unlink";

/** Service Worker はシングルスレッドで動作するため、到達経路スイープ中も定期的にイベントループを譲り、ファイル保存やアセット配信リクエストを優先処理する。 */
const SWEEP_SLICE_MS = 30;
let sliceStart = Date.now();
// 更新待ちの Worker は古い Worker の fetch 完了を待つ。自動の経路探索だけを
// 中断し、保存・履歴・書き出しのリクエストは最後まで処理する。
const activeSearches = new Set<() => void>();
setSweepPause(() => {
  if (Date.now() - sliceStart < SWEEP_SLICE_MS) return;
  return new Promise<void>((resolve) => setTimeout(() => {
    sliceStart = Date.now();
    for (const check of activeSearches) check();
    resolve();
  }, 0));
});
// 翻訳画面でシステム UI 文言を英語のデフォルト文言と並べて表示できるようテーブルを登録する（Studio サーバー単体では描画側モジュールを読み込まないためここで注入）
setUiStringTable(uiStringTable());
// 「ゲームの画面」ビューに標準画面一覧とプレビュー起動方法を登録する
setScreenTable(screenPreviewTable());
// プロジェクト診断用に、カスタム画面テンプレートを検証する標準画面ルールを登録する
setScreenTemplateRules(screenTemplateRules());

/** 実行同意済みでバンドルされたプロジェクトのコマンドプラグイン（エントリパス → モジュール、./plugins.ts で管理）。 */
let repoCommands = new Map<string, unknown>();
/** 実行をスキップしたコマンドプラグインの指定子集合。 */
const skipped = new Set<string>();

setCommandImporter(async (entry) => {
  if (entry.startsWith(`${STD_DIR}/`)) return { default: stdCommands };
  const mod = repoCommands.get(entry.slice(ROOT.length + 1));
  if (mod) return mod as { default?: CommandPlugin };
  skipped.add(entry.replace(`${ROOT}/`, ""));
  return { default: { name: entry, commands: [] } };
});

export const skippedPlugins = (): string[] => [...skipped];

/** VFS 上に標準プラグインの仮想 package.json と、プロジェクト外の参照不能プラグイン用の空 package.json を配置する。 */
export function seedPackages(): void {
  const put = (dir: string, pkg: unknown) => {
    const data = encoder.encode(JSON.stringify(pkg));
    vfsPut(`${dir}/package.json`, { data, sha: null, size: data.length, mtimeMs: 0 });
  };
  put(STD_DIR, { name: "@liminalia/std", exports: { "./commands": "./commands", "./web": "./web" } });
  if (!existsSync(`${ROOT}/liminalia.json`)) return;
  // プロジェクトフォルダ外（別ディレクトリや npm パッケージ）のプラグインはブラウザ版では読み込めないため、exports が空のパッケージとして登録する
  const config = JSON.parse(new TextDecoder().decode(vfsGet(`${ROOT}/liminalia.json`)?.data ?? new Uint8Array())) as { plugins?: string[] };
  for (const spec of config.plugins ?? []) {
    if (spec.startsWith("/")) put(spec, { name: spec, exports: {} });
    else if (spec.startsWith(".")) {
      const dir = resolve(ROOT, spec);
      if (!existsSync(`${dir}/package.json`)) put(dir, { name: spec, exports: {} });
    } else put(`/__packages/${spec}`, { name: spec, exports: {} });
  }
}

export interface Backend {
  project: Project;
  dispatch(request: Request): Promise<Response>;
  /** 外部エディタ等によるファイル変更イベントをサーバーへ通知する。 */
  emit(event: WatchEvent, path: string): void;
  dispose(): void;
}

export function createBackend(send: (event: string, data: unknown) => void, fetchBytes: (path: string) => Promise<unknown>, commands: Map<string, unknown>, updating: () => boolean = () => false): Backend {
  let disposed = false;
  skipped.clear();
  repoCommands = commands;
  seedPackages();
  const project = loadProject(ROOT);
  const listeners: ((event: string, path: string) => void)[] = [];
  const middlewares: Middleware[] = [];
  const logger = { info: (t: string) => console.info(t), warn: (t: string) => console.warn(t), error: (t: string) => console.error(t) };
  const server = {
    middlewares: { use: (fn: Middleware) => void middlewares.push(fn) },
    watcher: {
      add: () => undefined,
      on(event: string, fn: (...args: string[]) => void) {
        listeners.push((ev, path) => {
          if (event === "all") fn(ev, path);
          else if (event === ev) fn(path);
        });
      },
    },
    ws: { send: (m: { event: string; data: unknown }) => send(m.event, m.data) },
    config: { logger },
    ssrLoadModule: () => Promise.reject(new Error("サーバー側で動くプラグインはブラウザ版では使えません")),
    transformIndexHtml: (_url: string, html: string) => Promise.resolve(html),
  };
  const plugin = studioServer(project, "/web", { officialPlugins: false });
  (plugin.configureServer as unknown as (s: typeof server) => void)(server);
  // キャラクター画面から立ち絵の位置調整 API 経由で cast.json を読み書きできるようミドルウェアを登録する
  (casterServer(project, "/web", { noWriteBack: true }).configureServer as unknown as (s: typeof server) => void)(server);

  const known = new Set<string>();
  for (const [p] of vfsEntries()) known.add(p);
  // テストプレイには開発サーバーと同様に開発モード用のプロジェクト設定を渡す（編集内容は次回の「はじめから」で反映される）
  let lastLive = JSON.stringify(liveConfig(project, { dev: true }));
  const announce = (event: WatchEvent, path: string) => {
    if (event === "unlink") known.delete(path);
    else known.add(path);
    // .liminalia/ 配下のメタデータはチーム共有ファイル（shared.json）のみ変更通知を送る
    if ((path.includes("/.liminalia/") && path !== `${ROOT}/${STUDIO_SHARED_PATH}`) || /\/\.[^/]*$/.test(path)) return;
    for (const l of listeners) l(event, path);
    // liminalia.json、シナリオ、カスタム画面テンプレートの変更時は liveConfig（テンプレート本文を含む）を再計算し、変化があればプレイヤーへ通知する
    if (touchesLiveConfig(project, path)) {
      const next = JSON.stringify(liveConfig(project, { dev: true }));
      if (next !== lastLive) {
        lastLive = next;
        send("liminalia:live-config", JSON.parse(next));
      }
    }
    if (path === project.paths.cast) send("liminalia:cast", null);
    // プロジェクトのカスタム CSS（ui.css）が更新されたらプレイヤーへ再読み込みを通知する（src/sw/work-css.ts）
    if (touchesWorkCss(path)) send(WORK_CSS_CHANGED, null);
  };
  let writes = 0;
  const stop = vfsOnWrite((path, file) => {
    writes++;
    const event: WatchEvent = !file ? "unlink" : known.has(path) ? "change" : "add";
    known.add(path);
    setTimeout(() => announce(event, path), 0);
  });

  const once = async (request: Request, body: Uint8Array | null): Promise<{ response: Response; text: string | null }> => {
    const url = new URL(request.url);
    const headers: Record<string, string> = { host: url.host };
    request.headers.forEach((v, k) => {
      if (k !== "accept-encoding") headers[k] = v;
    });
    const req = fakeRequest(request.method, `${url.pathname}${url.search}`, headers, body);
    const search = request.method === "GET" && url.pathname === `${STUDIO_API}/sweep/reach`;
    let check: (() => void) | undefined;
    try {
      return await new Promise<{ response: Response; text: string | null }>((resolve, reject) => {
        const res = fakeResponse(resolve);
        if (search) {
          check = () => { if (disposed || request.signal.aborted || updating()) res.close(); };
          activeSearches.add(check);
          check();
        }
        let i = 0;
        const next = () => {
          const m = middlewares[i++];
          if (!m) return reject(new Error("この操作には対応していません"));
          try {
            m(req, res, next);
          } catch (e) {
            reject(e);
          }
        };
        next();
      });
    } finally {
      if (check) activeSearches.delete(check);
    }
  };

  return {
    project,
    emit: announce,
    dispose() { disposed = true; stop(); },
    async dispatch(request) {
      const body = request.method === "GET" || request.method === "HEAD" ? null : new Uint8Array(await request.arrayBuffer());
      const url = new URL(request.url);
      // プロジェクトアイコンは同期読み込みされるため、ハンドラ実行前にあらかじめバイト列をロードしておく
      if (url.pathname.endsWith("/icon")) await fetchBytes(`${ROOT}/${url.searchParams.get("path") ?? project.config.build?.icon ?? ""}`).catch(() => undefined);
      for (let attempt = 0; ; attempt++) {
        // ボディや素材の取得中にフォルダ・同意が変わった場合、破棄済みのコマンドでは再開しない。
        if (disposed) return new Response(null, { status: 409 });
        const before = writes;
        const { response, text } = await once(request, body);
        // 同期読み込みしようとしたファイル（アセット等）がまだ VFS に未ロードだった場合は、非同期ロードしてからリクエストを再試行する。
        // ただし途中でファイル書き込みが発生していた場合は副作用の重複を防ぐため再試行しない（リネーム処理など）
        const missing = response.status >= 500 && text ? /ENOTLOADED: ([^"\\]+)/.exec(text) : null;
        if (!missing || attempt >= 8 || writes !== before) return response;
        await fetchBytes(missing[1]!);
      }
    },
  };
}

function fakeRequest(method: string, url: string, headers: Record<string, string>, body: Uint8Array | null) {
  const handlers: Record<string, ((v?: unknown) => void)[]> = {};
  let scheduled = false;
  return {
    method,
    url,
    headers,
    on(event: string, fn: (v?: unknown) => void) {
      (handlers[event] ??= []).push(fn);
      if (!scheduled) {
        scheduled = true;
        queueMicrotask(() => {
          if (body && body.length > 0) for (const h of handlers.data ?? []) h(Buffer.from(body));
          for (const h of handlers.end ?? []) h();
        });
      }
      return this;
    },
    once(event: string, fn: (v?: unknown) => void) {
      const wrapped = (v?: unknown) => { this.off(event, wrapped); fn(v); };
      return this.on(event, wrapped);
    },
    off(event: string, fn: (v?: unknown) => void) {
      handlers[event] = (handlers[event] ?? []).filter((h) => h !== fn);
      return this;
    },
    resume() { return this; },
    destroy() {},
    [Symbol.asyncIterator]: async function* () {
      if (body && body.length > 0) yield Buffer.from(body);
    },
  };
}

function fakeResponse(resolve: (r: { response: Response; text: string | null }) => void) {
  const headers = new Headers();
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  let closeHandlers: (() => void)[] = [];
  let closed = false;
  const res = {
    statusCode: 200,
    writableFinished: false,
    headersSent: false,
    setHeader: (k: string, v: string) => headers.set(k, String(v)),
    getHeader: (k: string) => headers.get(k),
    removeHeader: (k: string) => headers.delete(k),
    writeHead(status: number, h?: Record<string, string>) {
      res.statusCode = status;
      for (const [k, v] of Object.entries(h ?? {})) headers.set(k, v);
      return res;
    },
    on(event: string, fn: () => void) {
      if (event === "close") {
        if (closed) fn();
        else closeHandlers.push(fn);
      }
      return res;
    },
    close() {
      closed = true;
      for (const h of closeHandlers) h();
      closeHandlers = [];
    },
    once(event: string, fn: () => void) {
      return res.on(event, fn);
    },
    /** ストリーミングレスポンス用のヘッダー即時送信（パフォーマンス計測やプラグイン API で使用）。 */
    flushHeaders() {
      if (res.headersSent) return;
      res.headersSent = true;
      const stream = new ReadableStream<Uint8Array>({
        start: (c) => {
          controller = c;
        },
        cancel: () => {
          controller = null;
          res.close();
        },
      });
      resolve({ response: new Response(stream, { status: res.statusCode, headers }), text: null });
    },
    write(chunk: string | Uint8Array) {
      if (res.writableFinished) return false;
      res.flushHeaders();
      if (!controller) return false;
      controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
      return true;
    },
    end(chunk?: string | Uint8Array) {
      if (res.writableFinished) return;
      res.writableFinished = true;
      if (res.headersSent) {
        const c = controller;
        controller = null;
        if (c) {
          if (chunk) c.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
          c.close();
        }
        return;
      }
      res.headersSent = true;
      const text = typeof chunk === "string" ? chunk : null;
      const noBody = res.statusCode === 204 || res.statusCode === 304;
      resolve({ response: new Response(noBody ? null : ((chunk ?? "") as BodyInit), { status: res.statusCode, headers }), text });
    },
  };
  return res;
}
