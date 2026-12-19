import { createGzip } from "node:zlib";
import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, join, normalize, relative, resolve, sep } from "node:path";
import { imageSize, MEDIA_TYPES, uiCssFiles } from "@liminalia/lang";
import { loadProject, pluginEntry, projectFlow, STD_PLUGIN, stdWebFeatures, type Project } from "@liminalia/project";
import { build as viteBuild, defineConfig, type Plugin } from "vite";
import { setScreenTable, setScreenTemplateRules, setUiStringTable, studioHtmlPath, studioServer } from "@liminalia/studio/server";
import { studioSolid } from "@liminalia/studio/vite-solid";
import { STUDIO_PAGE } from "@liminalia/studio/protocol";
import { uiStringTable } from "./src/system/ui-strings.ts";
import { screenPreviewTable } from "./src/screen-preview/samples.ts";
import { screenTemplateRules } from "@liminalia/screens/rules";
import { casterServer } from "./src/caster/server.ts";
import { importServer } from "./src/import-server.ts";
import { liveConfig, playerInfo, templateFiles } from "./player-info.ts";
import { SCREEN_SCRIPTS_ID, screenScriptsModule } from "./screen-scripts-module.ts";
import { STANDARD_SCREENS } from "@liminalia/screens/rules";
import { pwaIcons } from "./pwa-icons.ts";
import { phoneProjectSource, phoneStudio } from "./phone-studio.ts";
import { linkedAllowDirs } from "./dev-allow.ts";
import { servedFile } from "./serve-path.ts";

/**
 * Web プレイヤーの開発サーバーおよびビルド設定。対象プロジェクトは環境変数 LIMINALIA_PROJECT（liminalia.json を含むディレクトリ）で指定する。
 * プロジェクト配下のファイルは、立ち絵位置調整画面や Studio の編集 API を除き読み取り専用で扱う。
 *   project/scenario/  … paths.scenario（.lim）
 *   project/data/      … paths.data
 *   project/cast.json  … paths.cast
 *   project/lang/      … paths.lang（翻訳ファイル <言語>.json）
 *   assets/<種類>/     … paths.assets
 *   virtual:liminalia/project  … プロジェクト情報とプラグインエントリ（"./commands" / "./web"）
 *   virtual:liminalia/studio   … Studio 拡張プラグインエントリ（"./studio"、開発サーバーのみ）
 *   virtual:liminalia/work-css … プロジェクト CSS（ui.css の url() 解決済みバンドル）
 * 開発サーバー起動時のみ、立ち絵位置調整画面（/__liminalia/cast、src/caster/server.ts）と Studio（/__liminalia/studio、@liminalia/studio）を公開する。
 * インポート元を持つプロジェクトでは、Studio の再インポート API を src/import-server.ts が処理する。
 */
const webRoot = import.meta.dirname;
const projectDir = process.env.LIMINALIA_PROJECT;
if (!projectDir) throw new Error("LIMINALIA_PROJECT にプロジェクトのフォルダ（liminalia.json のあるところ）を指定してください");
// lim studio およびデスクトップ版 Studio では、読み込みエラーのあるプラグインを除外して起動する（cli/src/web.ts の startPlayerServer が LIMINALIA_SKIP_BROKEN_PLUGINS を設定）
const project = loadProject(projectDir, { skipBrokenPlugins: process.env.LIMINALIA_SKIP_BROKEN_PLUGINS === "1" });

/** 静的配信時の MIME タイプ対応表。アセットはビルド出力と同じ定義（@liminalia/lang の MEDIA_TYPES）を使用する。 */
const TYPES: Record<string, string> = {
  ".lim": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ...MEDIA_TYPES,
};

/**
 * Vite 標準の /__open-in-editor（エラーオーバーレイからローカルエディタを起動するエンドポイント）を無効化する。
 * 外部サイトからクロスオリジンで任意のファイルを開かれるリスクを防ぐため閉じ、エディタ起動は Studio API 側で同一オリジン検証を行った上で処理する。
 */
function closeEditorOpener(): Plugin {
  return {
    name: "liminalia-close-open-in-editor",
    configureServer(server) {
      server.middlewares.use("/__open-in-editor", (_req, res) => {
        res.statusCode = 403;
        res.end();
      });
    },
  };
}

/**
 * 制限モード（restricted）で開いたプロジェクトのゲームページ（開発サーバーの index.html）に、インラインイベントハンドラ属性（onclick="…" など）を禁止する CSP を注入する。
 * 画面テンプレートのサニタイズ漏れがあっても on* 属性を実行させないための多層防御であり、制限モードではプラグインや画面スクリプトを読み込まないため副作用はない。
 * 通常モードでは build.csp を無効化したプラグインの動作を妨げないよう注入せず、Studio ポート応答の CSP（origin-split.ts）を上書きしないよう HTTP ヘッダーではなく <meta> で挿入する。
 */
function gameAttrCsp(p: Project): Plugin {
  return {
    name: "liminalia-game-attr-csp",
    apply: "serve",
    transformIndexHtml(html, ctx) {
      if (!p.restricted || (ctx.path !== "/index.html" && ctx.path !== "/")) return html;
      return html.replace(/<meta charset="[^"]*"\s*\/?>/i, (charset) => `${charset}\n    <meta http-equiv="Content-Security-Policy" content="script-src-attr 'none'" />`);
    },
  };
}

/** SVG アセット配信時に付与する CSP（packages/studio-mobile/src/sw/index.ts および packages/desktop/main.cjs と共通）。 */
const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

/**
 * プロジェクト内ファイルを配信するミドルウェアプラグイン。ドット始まりの隠しセグメントやルート外パスを拒否し、
 * 制限モード（restricted）ではシンボリックリンク解決後の実体がプロジェクトディレクトリ内にあるファイルのみを配信する（serve-path.ts）。
 * exts 指定時は該当拡張子のファイルのみに限定する。
 */
function serve(prefix: string, target: string, o: { single?: boolean; exts?: readonly string[] } = {}): Plugin {
  return {
    name: `liminalia-serve-${prefix}`,
    configureServer(server) {
      server.middlewares.use(prefix, (req, res, next) => {
        const file = servedFile(req.url ?? "/", target, { ...o, ...(project.restricted ? { confine: project.root } : {}) });
        if (!file) return next();
        res.setHeader("Content-Type", TYPES[extname(file).toLowerCase()] ?? "application/octet-stream");
        // SVG をドキュメントとして直接開いても内部スクリプトを実行させない（モバイル版の Service Worker と同設定。<img> 読み込みには影響しない）
        if (extname(file).toLowerCase() === ".svg") res.setHeader("Content-Security-Policy", SVG_CSP);
        res.setHeader("Cache-Control", "no-cache");
        res.setHeader("Accept-Ranges", "bytes");
        // Range リクエスト（音声・動画のシーク再生や長尺 BGM のストリーミング）に対応する
        const stat = statSync(file);
        const size = stat.size;
        const etag = `W/"${stat.ino}-${size}-${stat.mtimeMs}-${stat.ctimeMs}"`;
        res.setHeader("ETag", etag);
        const compressible = size > 16384 && /\.(?:json|lim)$/i.test(file);
        if (compressible) res.setHeader("Vary", "Accept-Encoding");
        if ((req.method === "GET" || req.method === "HEAD") && req.headers["if-none-match"]?.split(/,\s*/).includes(etag)) {
          res.statusCode = 304;
          res.end();
          return;
        }
        const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
        if (range && size > 0 && (range[1] || range[2])) {
          const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
          const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
          if (start > end || start >= size) {
            res.statusCode = 416;
            res.setHeader("Content-Range", `bytes */${size}`);
            res.end();
            return;
          }
          res.statusCode = 206;
          res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
          res.setHeader("Content-Length", String(end - start + 1));
          createReadStream(file, { start, end }).pipe(res);
          return;
        }
        if (compressible && /\bgzip\b/.test(req.headers["accept-encoding"] ?? "")) {
          res.setHeader("Content-Encoding", "gzip");
          if (req.method === "HEAD") res.end();
          else createReadStream(file).pipe(createGzip()).pipe(res);
        } else {
          res.setHeader("Content-Length", String(size));
          if (req.method === "HEAD") res.end();
          else createReadStream(file).pipe(res);
        }
      });
    },
  };
}

/** プレイヤー向けフローチャート JSON（/project/flow.json）をオンデマンド生成する（変更のあったシナリオファイルのみ再パースする）。 */
function flowJson(p: Project): Plugin {
  return {
    name: "liminalia-flow",
    configureServer(server) {
      server.middlewares.use("/project/flow.json", (_req, res) => {
        projectFlow(p).then(
          (flow) => {
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.setHeader("Cache-Control", "no-cache");
            res.end(JSON.stringify(flow));
          },
          (e: Error) => {
            res.statusCode = 500;
            res.end(e.message);
          },
        );
      });
    },
  };
}

/** liveConfig の変更をプレイヤーへ通知するカスタムイベント名（変数定義は次回「はじめから」開始時、UI 設定は即時反映される）。 */
export const LIVE_CONFIG_EVENT = "liminalia:live-config";
/**
 * シナリオファイル（.lim）の変更・追加・削除をプレイヤーへ通知するカスタムイベント名（ペイロードは拡張子なしの { file }）。
 * プレイ中のランタイムは読み込み済みプログラムで進行し続けるため、テストプレイ側で「この場所から読み直す」バナーを表示するために使用する（src/play-dev.ts）。
 */
export const SCENARIO_CHANGED_EVENT = "liminalia:scenario-changed";

/** 壊れたプラグインエントリを安全にスキップする動的 import ヘルパー（仮想モジュール内に展開し、失敗時はコンソールに出力して undefined を返す）。 */
const SKIP_BROKEN = `const tryImport = async (load, name) => { try { return (await load()).default; } catch (e) { console.error("[プラグイン] " + name + " を読み込めません", e); return undefined; } };`;

/**
 * プロジェクト情報とプラグインエントリをプレイヤーから import 可能な仮想モジュールとして公開する。
 * 標準コマンドの描画モジュール（@liminalia/std）は機能単位に分割されており、起動時に事前読み込みする機能を preloadStd で決定する。
 * ビルド時はプロジェクトが使用する機能のみ（@liminalia/project の stdWebFeatures、未使用分は初回描画時に遅延読み込み）とし、開発サーバーではシナリオ編集に備えて全機能を読み込む。
 */
export function projectModule(p: Project, phonePreview = false): Plugin {
  const id = "virtual:liminalia/project";
  let command: "build" | "serve" = "serve";
  return {
    name: "liminalia-project",
    configResolved(config) {
      command = config.command;
    },
    configureServer(server) {
      // liminalia.json の variables / ui が更新された際（Studio の変数画面やゲーム設定画面からの保存など）に、開いているプレイヤーへ設定変更を通知する。
      // シナリオ変更時も CG 自動登録（extra.cgAuto）の結果が変化し得るため監視対象に含める
      const file = join(p.root, "liminalia.json");
      server.watcher.add([file, p.paths.scenario]);
      const scenario = (path: string) => path.startsWith(p.paths.scenario) && path.endsWith(".lim");
      // 開発サーバー専用の監視処理のため version も含めて比較する（変更時は次回の「はじめから」開始時に反映される）
      let last = JSON.stringify(liveConfig(p, { dev: true }));
      // カスタム画面テンプレート（ui.templates の参照ファイル）も監視し、変更時に live-config イベントで通知する
      let templates = Object.values(templateFiles(p.root, liveConfig(p).ui));
      server.watcher.add(templates);
      const changed = (path: string) => {
        if (path === file) {
          const next = Object.values(templateFiles(p.root, liveConfig(p).ui));
          server.watcher.add(next.filter((t) => !templates.includes(t)));
          templates = next;
        }
        if (path !== file && !scenario(path) && !templates.includes(path)) return;
        if (scenario(path)) server.ws.send({ type: "custom", event: SCENARIO_CHANGED_EVENT, data: { file: relative(p.paths.scenario, path).slice(0, -".lim".length).split(sep).join("/") } });
        const next = liveConfig(p, { dev: true });
        if (JSON.stringify(next) === last) return;
        last = JSON.stringify(next);
        const mod = server.moduleGraph.getModuleById(`\0${id}`);
        if (mod) server.moduleGraph.invalidateModule(mod);
        server.ws.send({ type: "custom", event: LIVE_CONFIG_EVENT, data: next });
      };
      server.watcher.on("change", changed);
      server.watcher.on("add", changed);
      server.watcher.on("unlink", changed);
    },
    resolveId: (source) => (source === id ? `\0${id}` : null),
    load(resolved) {
      if (resolved !== `\0${id}`) return null;
      const lines: string[] = [];
      const commands: string[] = [];
      const web: string[] = [];
      // 壊れたプラグインを除外して開くモード（Studio 起動時）では個別に動的 import し、失敗したプラグインのみスキップしてゲーム本体を動作させる
      const skip = p.pluginErrors !== undefined;
      if (skip) lines.push(SKIP_BROKEN);
      p.plugins.forEach((dir, i) => {
        const c = pluginEntry(dir, "commands");
        const w = pluginEntry(dir, "web");
        if (c) {
          lines.push(skip ? `const c${i} = await tryImport(() => import(${JSON.stringify(c)}), ${JSON.stringify(c)});` : `import c${i} from ${JSON.stringify(c)};`);
          commands.push(`c${i}`);
        }
        if (w) {
          lines.push(skip ? `const w${i} = await tryImport(() => import(${JSON.stringify(w)}), ${JSON.stringify(w)});` : `import w${i} from ${JSON.stringify(w)};`);
          web.push(`w${i}`);
          if (resolve(dir) === resolve(STD_PLUGIN)) {
            const preload = phonePreview ? [] : command === "build" ? stdWebFeatures(p) : "all";
            lines.push(`import { preloadStd as preloadStd${i} } from ${JSON.stringify(w)};`, `preloadStd${i}(${JSON.stringify(preload)});`);
          }
        }
      });
      lines.push(phonePreview ? phoneProjectSource : `export const project = ${JSON.stringify(playerInfo(p, { dev: command === "serve" }))};`);
      lines.push(`export const commandPlugins = [${commands.join(", ")}]${skip ? ".filter(Boolean)" : ""};`);
      lines.push(`export const webPlugins = [${web.join(", ")}]${skip ? ".filter(Boolean)" : ""};`);
      return lines.join("\n");
    },
  };
}

/** HTML のテキストおよび属性値向けに特殊文字をエスケープする。 */
const escapeHtml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * Web App Manifest（manifest.webmanifest）および HTML メタデータ（タイトル・説明・アイコン・OGP）を生成するプラグイン。
 * ホーム画面追加時はフルスクリーンかつ横向き（縦長プロジェクトでは縦向き）で起動する設定とし、build.icon（PNG）から 192px / 512px / maskable 512px / apple-touch-icon 180px を生成する（デコード非対応 PNG の場合は元画像のみ配信）。
 * <title> と <meta name="description">、<html lang> およびマニフェストの lang（languages 先頭、未設定時は ja）、Open Graph タグを開発サーバーとビルド出力の双方で統一して出力する。
 */
export function webManifest(p: Project): Plugin {
  const icon = p.config.build?.icon && extname(p.config.build.icon).toLowerCase() === ".png" ? resolve(p.root, p.config.build.icon) : null;
  /** 生成済みアイコン（ファイル名 → バイナリ）とマニフェスト用エントリのキャッシュ。元画像が更新されたら再生成する。 */
  let made: { key: string; files: Map<string, Buffer>; entries: { src: string; sizes: string; type: string; purpose?: string }[] } | null = null;
  const icons = () => {
    if (!icon || !existsSync(icon)) return null;
    const key = `${icon}:${statSync(icon).mtimeMs}`;
    if (made?.key === key) return made;
    const source = readFileSync(icon);
    const generated = pwaIcons(source);
    if (generated) {
      const any = generated.filter((g) => g.file.startsWith("icon-"));
      made = { key, files: new Map(generated.map((g) => [g.file, g.data])), entries: any.map((g) => ({ src: g.file, sizes: `${g.size}x${g.size}`, type: "image/png", ...(g.purpose ? { purpose: g.purpose } : {}) })) };
    } else {
      const size = imageSize(source);
      made = { key, files: new Map([["icon.png", source]]), entries: [{ src: "icon.png", sizes: size ? `${size.width}x${size.height}` : "512x512", type: "image/png" }] };
    }
    return made;
  };
  const manifest = () =>
    JSON.stringify({
      name: p.config.title,
      short_name: p.config.title,
      ...(p.config.description ? { description: p.config.description } : {}),
      start_url: "./",
      lang: p.config.languages?.[0] ?? "ja",
      display: "fullscreen",
      orientation: p.screen.width >= p.screen.height ? "landscape" : "portrait",
      background_color: "#000000",
      theme_color: "#000000",
      ...(icons() ? { icons: icons()!.entries } : {}),
    });
  return {
    name: "liminalia-web-manifest",
    configureServer(server) {
      server.middlewares.use("/manifest.webmanifest", (_req, res) => {
        res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
        res.end(manifest());
      });
      server.middlewares.use((req, res, next) => {
        const name = (req.url ?? "").split("?")[0]!.replace(/^\//, "");
        // マニフェストなど HTML 以外のリソースを直接タブで開いた際のブラウザからの /favicon.ico リクエストに応答する
        if (name === "favicon.ico" && (req.method === "GET" || req.method === "HEAD")) {
          if (server.config.publicDir && existsSync(join(server.config.publicDir, name))) return next();
          const icon = icons()?.files.get("icon.png");
          if (icon) res.setHeader("Content-Type", "image/png");
          else res.statusCode = 204;
          return res.end(icon);
        }
        const data = /^(icon(-\d+|-maskable-\d+)?|apple-touch-icon)\.png$/.test(name) ? icons()?.files.get(name) : undefined;
        if (!data) return next();
        res.setHeader("Content-Type", "image/png");
        res.end(data);
      });
    },
    // ページタイトル、description、アイコンリンクを挿入する（アイコン未設定時は空 data URI を指定して /favicon.ico の 404 を防ぐ）
    transformIndexHtml(html, ctx) {
      // Studio の編集画面と埋め込みプレビューには追加用アイコンが不要。
      // 配布版・通常プレイ・manifest の要求時まで PNG の展開と複数サイズの生成を遅らせる。
      const editor = ctx.path.replace(/\/$/, "") === STUDIO_PAGE;
      const preview = ctx.server && ctx.originalUrl && new URL(ctx.originalUrl, "http://localhost").searchParams.get("studio") === "1";
      const made = editor || preview ? null : icons();
      const links = made
        ? [made.files.has("icon-192.png") ? '<link rel="icon" type="image/png" sizes="192x192" href="icon-192.png" />' : '<link rel="icon" type="image/png" href="icon.png" />', ...(made.files.has("apple-touch-icon.png") ? ['<link rel="apple-touch-icon" href="apple-touch-icon.png" />'] : [])]
        : ['<link rel="icon" href="data:," />'];
      const description = p.config.description ? [`<meta name="description" content="${escapeHtml(p.config.description)}" />`] : [];
      // SNS 共有用の Open Graph メタタグ（タイトルと説明）。og:image は公開先の絶対 URL が必要なため出力しない
      const og = [`<meta property="og:type" content="website" />`, `<meta property="og:title" content="${escapeHtml(p.config.title)}" />`, ...(p.config.description ? [`<meta property="og:description" content="${escapeHtml(p.config.description)}" />`] : [])];
      return html
        .replace(/<html lang="[^"]*">/, `<html lang="${escapeHtml(p.config.languages?.[0] ?? "ja")}">`)
        .replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(p.config.title)}</title>`)
        .replace(/\s*<\/head>/, `${[...description, ...og, ...links].map((l) => `\n    ${l}`).join("")}\n  </head>`);
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "manifest.webmanifest", source: manifest() });
      for (const [fileName, source] of icons()?.files ?? []) this.emitFile({ type: "asset", fileName, source });
    },
  };
}

/** プロジェクトプラグインの Studio 拡張エントリ（"./studio"）を Studio クライアントから import 可能な仮想モジュールにする（開発サーバー専用、ビルド出力には含めない）。 */
export function studioModule(p: Project): Plugin {
  const id = "virtual:liminalia/studio";
  return {
    name: "liminalia-studio-plugins",
    resolveId: (source) => (source === id ? `\0${id}` : null),
    load(resolved) {
      if (resolved !== `\0${id}`) return null;
      const lines: string[] = [];
      const names: string[] = [];
      const skip = p.pluginErrors !== undefined;
      if (skip) lines.push(SKIP_BROKEN);
      p.plugins.forEach((dir, i) => {
        const s = pluginEntry(dir, "studio");
        if (!s) return;
        lines.push(skip ? `const s${i} = await tryImport(() => import(${JSON.stringify(s)}), ${JSON.stringify(s)});` : `import s${i} from ${JSON.stringify(s)};`);
        names.push(`s${i}`);
      });
      lines.push(`export const studioPlugins = [${names.join(", ")}]${skip ? ".filter(Boolean)" : ""};`);
      return lines.join("\n");
    },
  };
}

/** プロジェクト CSS を束ねる仮想モジュール ID。 */
const WORK_CSS_ID = "virtual:liminalia/work-css";

/**
 * プロジェクト CSS（liminalia.json の ui.css）をプレイヤーから import 可能な仮想モジュールにする（src/work-css.ts が <head> 末尾に適用する）。
 * 各ファイルを ?inline 付きで import することで Vite に url() と @import を解決させ、ビルド時は参照アセットもバンドルまたは engine/ に出力する（プロジェクト外や存在しないファイルは除外し lim check で警告する）。
 * 開発サーバーでは CSS ファイルの保存・追加・削除および ui.css 設定の変更時にこの仮想モジュールのみを HMR 更新し、プレイヤーをリロードせずにスタイルを差し替える。
 */
export function workCssModule(p: Project): Plugin {
  const resolved = `\0${WORK_CSS_ID}`;
  /** 現在の ui.css 設定（liminalia.json を再読み込み）に列挙されたプロジェクト内 CSS ファイル一覧を返す。 */
  const listed = () => uiCssFiles(liveConfig(p).ui).map((file) => ({ file, path: resolve(p.root, ...file.split("/")) }));
  const present = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
  const root = realpathSync(p.root);
  // ファイル削除後でもプロジェクトルートのシンボリックリンク別名（macOS の /var と /private/var など）を正規化して比較できるようにする
  const projectRoot = normalize(p.root);
  const pathKey = (path: string) => {
    const normalized = normalize(path);
    return normalized.startsWith(projectRoot + sep) ? join(root, relative(projectRoot, normalized)) : normalized;
  };
  const configKey = join(root, "liminalia.json");
  const watched = new Set<string>();
  return {
    name: "liminalia-work-css",
    configureServer(server) {
      const keyOf = () => JSON.stringify(listed().map((f) => [f.file, present(f.path)]));
      let key = keyOf();
      const watch = () => {
        for (const f of listed()) {
          const path = pathKey(f.path);
          if (watched.has(path)) continue;
          watched.add(path);
          server.watcher.add(f.path);
        }
      };
      watch();
      const changed = (path: string) => {
        const changedKey = pathKey(path);
        if (changedKey !== configKey && !watched.has(changedKey)) return;
        watch();
        const next = keyOf();
        if (next === key) return;
        key = next;
        const mod = server.moduleGraph.getModuleById(resolved);
        if (mod) void server.reloadModule(mod);
      };
      server.watcher.on("change", changed);
      server.watcher.on("add", changed);
      server.watcher.on("unlink", changed);
    },
    // 対象 CSS ファイルの編集・新規作成時は Vite 既定の HMR 伝播に任せず、この仮想モジュールのみを更新対象にする
    // （一度削除した CSS を再作成した際、未解決インポートからの伝播先が見つからず Studio 画面までフルリロードされるのを防ぐため。パスは実体パスで比較する）
    hotUpdate({ type, file, modules }) {
      if (this.environment.name !== "client") return;
      const real = (path: string) => {
        try {
          return realpathSync(path);
        } catch {
          // 削除直後などで実体が存在しないファイルは元のパスのまま比較する
          return path;
        }
      };
      const target = real(file);
      if (type === "delete") {
        // ファイル削除と ui.css からの指定削除が同時に起きた場合も、ファイル監視側の changed ハンドラでプレイヤーのスタイルのみを更新する
        if (watched.has(pathKey(file))) return [];
        return;
      }
      if (!listed().some((f) => real(f.path) === target)) return;
      const graph = this.environment.moduleGraph;
      const now = Date.now();
      for (const m of modules) graph.invalidateModule(m, new Set(), now, true);
      const mod = graph.getModuleById(resolved);
      if (mod) void this.environment.reloadModule(mod);
      return [];
    },
    resolveId: (source) => (source === WORK_CSS_ID ? resolved : null),
    load(id) {
      if (id !== resolved) {
        // 無効化直前に配信された旧仮想モジュールから削除済み CSS への遅延リクエストが来た場合は空文字列を返してエラーを防ぐ
        const query = id.indexOf("?");
        if (query < 0 || !new URLSearchParams(id.slice(query + 1)).has("inline")) return null;
        const path = id.slice(0, query);
        return watched.has(pathKey(path)) && !present(path) ? "" : null;
      }
      const files = listed().filter((f) => f.path.startsWith(p.root + sep) && present(f.path));
      const lines = files.map((f, i) => `import c${i} from ${JSON.stringify(`${f.path}?inline`)};`);
      lines.push(`export const workCss = [${files.map((f, i) => `{ file: ${JSON.stringify(f.file)}, css: c${i} }`).join(", ")}];`);
      // 更新後の CSS 配列をカスタムイベント（src/work-css.ts の WORK_CSS_EVENT）でプレイヤーへ通知する
      lines.push('if (import.meta.hot) import.meta.hot.accept((m) => { if (m) window.dispatchEvent(new CustomEvent("liminalia:work-css", { detail: m.workCss })); });');
      return lines.join("\n");
    },
  };
}

/**
 * プロジェクトデータ（paths.data の .json）やプラグインコードの変更時、影響範囲がプレイヤーのみであれば
 * Vite 既定の全ページフルリロードを抑止し、プレイヤーにのみリロードイベント（PLAYER_RELOAD）を送信する。
 * これにより Studio 画面の未保存の編集状態を維持したままプレビュー内のプレイヤーだけを再読み込みできる。
 * 依存グラフを辿って Studio エントリ（virtual:liminalia/studio や @liminalia/studio/client）に到達する変更や、インプレース更新可能な CSS 変更は Vite 既定の動作に委ねる。
 */
export const PLAYER_RELOAD = "liminalia:player-reload";
/** スタイルシート拡張子の正規表現（プラグイン JS から import された CSS 系ファイルを含む）。 */
const CSS_FILE = /\.(css|scss|sass|less|styl|stylus|pcss|postcss)$/;
export function playerOnlyReload(): Plugin {
  const inStudio = (id: string) => id.includes("virtual:liminalia/studio") || /[\\/]packages[\\/]studio[\\/]src[\\/]client[\\/]/.test(id) || id.includes("@liminalia/studio/client");
  /**
   * Vite がリロードなしでインプレース差し替え可能な CSS モジュールかを判定する。
   * JS から import された CSS（プラグイン CSS）はモジュール種別が js になるが、自己受容（isSelfAccepting）のためリロード不要で更新される。
   * CSS Modules や ?inline 付きで読み込まれた CSS は利用側 JS の再評価が必要なため除外する。
   */
  const inPlaceCss = (m: { type: string; file: string | null; isSelfAccepting?: boolean | undefined }) => m.type === "css" || (m.isSelfAccepting === true && !!m.file && CSS_FILE.test(m.file) && !/\.module\./.test(m.file));
  return {
    name: "liminalia-player-only-reload",
    apply: "serve",
    handleHotUpdate({ file, modules, server }) {
      if (modules.length === 0 || modules.every(inPlaceCss)) return;
      // プロジェクト CSS（ui.css）は仮想モジュール側（workCssModule）で HMR を自己受容するためリロード不要
      // カスタム画面スクリプトも仮想モジュール側（screen-scripts-module.ts）で HMR を自己受容するためリロード不要
      if (modules.every((m) => m.importers.size > 0 && [...m.importers].every((i) => i.id === `\0${WORK_CSS_ID}` || i.id === `\0${SCREEN_SCRIPTS_ID}`))) return;
      const seen = new Set<unknown>();
      const queue = [...modules];
      while (queue.length > 0) {
        const m = queue.pop()!;
        if (seen.has(m)) continue;
        seen.add(m);
        if (inStudio(m.id ?? m.url)) return;
        queue.push(...m.importers);
      }
      for (const m of seen) server.moduleGraph.invalidateModule(m as (typeof modules)[number]);
      server.ws.send({ type: "custom", event: PLAYER_RELOAD, data: { file } });
      return [];
    },
  };
}

// Studio の翻訳画面でシステム UI 文言を英語原文と並べて編集できるよう、文言テーブルを登録する（Studio 側は描画モジュールを直接読み込まないためここで注入する）
setUiStringTable(uiStringTable());
// Studio の「ゲームの画面」プレビュー用に、標準画面一覧とサンプル起動定義を登録する
setScreenTable(screenPreviewTable());
// プロジェクト診断（check）用に、カスタム画面テンプレートの検証ルールを登録する
setScreenTemplateRules(screenTemplateRules());

/** LAN テストプレイ用に、プロジェクトの描画に必要なクライアントバンドルのみをビルドする（開発サーバー用 API は含めない）。 */
export async function buildLanPlayerBundle(p: Project, outDir: string, cacheDir: string): Promise<void> {
  await viteBuild({
    root: webRoot, base: "./", configFile: false, cacheDir, publicDir: false, logLevel: "error",
    plugins: [projectModule(p), workCssModule(p), screenScriptsModule(p, () => Object.keys(STANDARD_SCREENS)), webManifest(p)],
    resolve: { dedupe: ["@liminalia/lang", "@liminalia/runtime", "@liminalia/sdk", "@liminalia/plugin-host", "@liminalia/web"] },
    define: { __LIMINALIA_EXPORT__: "true", __LIMINALIA_FEEDBACK__: "false", __LIMINALIA_ANALYTICS__: "false" },
    build: { outDir, emptyOutDir: true, assetsDir: "engine", target: "es2022", sourcemap: false },
  });
}

export default defineConfig({
  // テスト版フィードバック機能フラグ（lim build --feedback 実行時に LIMINALIA_FEEDBACK=1 が設定される）。false の場合 src/feedback.ts はツリーシェイクで除外される
  define: { __LIMINALIA_FEEDBACK__: JSON.stringify(process.env.LIMINALIA_FEEDBACK === "1"), __LIMINALIA_ANALYTICS__: JSON.stringify(process.env.LIMINALIA_ANALYTICS === "1") },
  plugins: [
    closeEditorOpener(),
    projectModule(project),
    workCssModule(project),
    screenScriptsModule(project, () => Object.keys(STANDARD_SCREENS)),
    flowJson(project),
    webManifest(project),
    studioModule(project),
    phoneStudio(webRoot, studioModule(project), projectModule(project, true), () => playerInfo(project, { dev: true })),
    // Studio クライアントの .tsx（Solid 2）をコンパイルする（Studio 配下のファイルのみを対象とし、プロジェクトやゲーム本体には干渉しない）
    studioHtmlPath() ? studioSolid() : false,
    playerOnlyReload(),
    gameAttrCsp(project),
    serve("/project/scenario", project.paths.scenario, { exts: [".lim"] }),
    serve("/project/data", project.paths.data),
    serve("/project/cast.json", project.paths.cast, { single: true }),
    serve("/project/lang", project.paths.lang, { exts: [".json"] }),
    serve("/assets", project.paths.assets),
    casterServer(project, webRoot),
    // Studio サーバー（studioServer）は STUDIO_API 配下を一括処理するため、再インポート API（importServer）を先に登録する
    importServer(project),
    studioServer(project, webRoot),
  ],
  resolve: { dedupe: ["@liminalia/lang", "@liminalia/runtime", "@liminalia/sdk", "@liminalia/plugin-host", "@liminalia/web", "@liminalia/ks-import", "@liminalia/std", "@liminalia/studio"] },
  server: {
    port: Number(process.env.PORT ?? 5180),
    // 別ポートの localhost ページからシナリオやアセットを読み取られないよう CORS を無効化する（Studio とゲームは同一オリジンで動作する）
    cors: false,
    strictPort: false,
    // アセットディレクトリをプロジェクト外に配置（paths.assets）またはシンボリックリンクしている場合でも、CSS の url() やプラグインの import から配信できるよう許可リストに追加する
    // （許可対象はアセットディレクトリとその配下のリンク先のみ。dev-allow.ts）
    // 制限モード（restricted）ではシンボリックリンク先を許可リストに追加せず、外部プロジェクト内のリンク経由で /@fs/ からプロジェクト外ファイルが読まれるのを防ぐ
    fs: { allow: [webRoot, join(webRoot, "../.."), project.root, project.paths.assets, ...project.plugins, ...(project.restricted ? [] : linkedAllowDirs({ root: project.root, assets: project.paths.assets }))] },
  },
});
