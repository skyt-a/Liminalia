import { BlobReader, ZipWriter } from "@zip.js/zip.js/lib/zip-core-custom.js";
import { mediaKindOf, resolveCssReference, rewriteCssReferences, scanCss, uiCssFiles } from "@liminalia/lang";
import { CONFIG_FILE, listScenarioFiles, loadProject, pluginEntry, projectFlow, projectPacks, projectScripts, type Project, type ProjectConfig } from "@liminalia/project";
import type { CommandPlugin } from "@liminalia/plugin-host";
import stdCommands from "@liminalia/std/commands";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { STANDARD_SCREENS } from "@liminalia/screens/rules";
import { dirname, join, relative, resolve } from "node:path";
import { SERVICE_WORKER, injectServiceWorkerRegister, precacheAtInstall, serviceWorkerSource } from "../../../cli/src/browser-service-worker.ts";
import { injectCsp, originOf } from "../../../cli/src/csp.ts";
import { playerInfo, templateFiles } from "../../../web/player-info.ts";
import { screenScriptFiles } from "../../../web/screen-scripts-module.ts";
import { writeConfigText } from "../../../studio/src/server/manage-shared.ts";
import mobilePackage from "../../package.json" with { type: "json" };
import { EXPORT_FONT_DIR, fontsourceFontPackage } from "../fontsource.ts";
import {
  EXPORT_PAYLOAD_BYTES_HEADER, EXPORT_PLAYER, exportZipFilename,
  type PluginEntries, type WebExportBundle, type WebExportGuidance, type WebExportPlan,
} from "../protocol.ts";
import { vfsEntries, vfsGet } from "../shims/vfs.ts";
import type { FolderWorkspace } from "./folder.ts";
import type { ShippedFiles } from "./integrity.ts";
import { evaluateCommands, exportApproval } from "./plugins.ts";
import { pluginScope } from "./plugin-approval.ts";
import { ROOT } from "./root.ts";

const ASSET_DIRS = new Set(["backgrounds", "characters", "images", "bgm", "se", "voice", "video", "others"]);
const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");
const escapeHtml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

type Translate = (ja: string, en: string) => string;

export class WebExportError extends Error {
  constructor(message: string, readonly guidance?: WebExportGuidance) {
    super(message);
  }
}

/** エクスポート ZIP に含めてよいプロジェクト内相対パスかを判定する（隠しファイルやディレクトリトラバーサルになり得る文字を除外）。 */
function visiblePath(path: string): boolean {
  return !/[:\\\x00-\x1f\x7f]/.test(path) && path.split("/").every((part) => part && !part.startsWith("."));
}

function projectPath(path: string): boolean {
  return path.startsWith(`${ROOT}/`) && visiblePath(path.slice(ROOT.length + 1));
}

/** パッケージ名指定の外部依存はブラウザから読み取らない node_modules 配下にあるため除外し、プロジェクト内の相対パスプラグインのみ解決する。 */
function projectPluginDir(spec: string): string | null {
  if (!spec.startsWith(".") && !spec.startsWith("/")) return null;
  const dir = resolve(ROOT, spec);
  return dir === ROOT || dir.startsWith(`${ROOT}/`) ? dir : null;
}

async function planExport(ws: FolderWorkspace, project: Project, tr: Translate): Promise<WebExportPlan> {
  const { config, paths } = project;
  const build = config.build;
  const issues: string[] = [];
  const encrypted = Boolean(build?.browser?.encrypt);
  if (build?.browser?.compress?.audio || build?.browser?.compress?.images) issues.push(tr("ブラウザ版の素材圧縮", "Browser asset compression"));
  if (build?.onlyUsed) issues.push(tr("使用している素材のみを含める設定", "Include only used assets"));
  if (build?.subsetFonts?.files.length) issues.push(tr("フォントのサブセット化", "Font subsetting"));
  if (projectPacks(project).length) issues.push(tr("追加パック", "Add-on packs"));
  if (screenScriptFiles({ ...project, restricted: false }, Object.keys(STANDARD_SCREENS)).length) issues.push(tr("画面の JavaScript", "Custom screen JavaScript"));
  for (const path of [paths.scenario, paths.assets, paths.data, paths.cast, paths.lang, paths.voiceLock]) {
    if (!projectPath(path)) {
      issues.push(tr("プロジェクトフォルダ外のフォルダ指定", "Folders outside the project folder"));
      break;
    }
  }
  const plugins: PluginEntries[] = [];
  const outsidePlugins = new Set<string>();
  const declarations = build?.browser?.studioOnlyPlugins;
  const studioOnly = new Set(Array.isArray(declarations) ? declarations : []);
  for (const spec of config.plugins ?? []) {
    const dir = projectPluginDir(spec);
    // プロジェクト外プラグインの package.json はプレビュー用の空スタブが置かれている場合がある。
    // 実体を確認できない外部プラグインは、制作者が Studio 専用と明示したものだけをエクスポート対象から外す
    if (dir === null) {
      if (!studioOnly.has(spec)) outsidePlugins.add(spec);
      continue;
    }
    const manifest = vfsGet(join(dir, "package.json"));
    if ((dir !== ROOT && !projectPath(dir)) || !manifest?.data || !manifest.origin) {
      issues.push(tr(`プロジェクトフォルダから読み込めないプラグイン「${spec}」`, `Plugin “${spec}” can't be loaded from the project folder`));
      continue;
    }
    const commands = pluginEntry(dir, "commands");
    const web = pluginEntry(dir, "web");
    if (!commands && !web) continue;
    if (studioOnly.has(spec)) {
      issues.push(tr(`「${spec}」にはゲーム本体用のファイルがあるため、Studio 専用として扱えません。`, `“${spec}” includes files for the game itself and cannot be marked Studio-only.`));
      continue;
    }
    if ([commands, web].some((file) => file && (!projectPath(file) || !vfsGet(file)))) {
      issues.push(tr(`ゲーム本体用のファイルを読み込めないプラグイン「${spec}」`, `Plugin “${spec}” has unreadable game files`));
      continue;
    }
    plugins.push({ spec, commands: commands && relative(ROOT, commands), web: web && relative(ROOT, web), studio: null });
  }
  const approval = plugins.length ? await exportApproval(pluginScope(ws), plugins) : null;
  if (plugins.length && !approval) {
    issues.push(tr("ゲーム用プラグインの実行が未許可です。作品を開き直して確認してください。", "Game plugins have not been approved. Reopen the project to review them."));
  }
  if (issues.length || encrypted || outsidePlugins.size) {
    const reason = tr("Web 版 Studio では、このプロジェクトを現在の設定のまま書き出せません。", "Studio on the web can't export this project with its current settings.");
    throw new WebExportError([reason, ...issues].join("\n"), { encrypted, outsidePlugins: [...outsidePlugins], folderSession: ws.session });
  }

  // バンドル準備中にファイルが更新された場合、古いプラグインバンドルと新しいシナリオが混在して出力されないようスタンプに含める。
  // 保存先ダイアログでプロジェクトフォルダ直下が選ばれた際に先行作成される出力用 .zip ファイルは入力変更から除外する
  const files = [...vfsEntries()].filter(([path]) => projectPath(path) && !path.toLowerCase().endsWith(".zip"));
  const stampFiles = files.map(([path, file]) => [path, file.size, file.mtimeMs]).sort(([a], [b]) => String(a).localeCompare(String(b)));
  const stamp = createHash("sha256").update(JSON.stringify([ws.session, approval, config.id, plugins, stampFiles])).digest("hex");
  const assetBytes = files.reduce((bytes, [path, file]) => path.startsWith(`${paths.assets}/`) ? bytes + file.size : bytes, 0);
  return { plugins, stamp, folderSession: ws.session, projectId: config.id, assetBytes };
}

/** 制作者が Studio 専用として選択したプロジェクト外プラグインのみを liminalia.json の除外設定に追記する。 */
export async function saveStudioOnlyPlugins(ws: FolderWorkspace, specs: string[], isActive: () => boolean, english: boolean): Promise<void> {
  const tr: Translate = (ja, en) => english ? en : ja;
  const projectChanged = () => new WebExportError(tr(
    "開いているプロジェクトかプラグインの設定が変わりました。この画面を閉じ、もう一度「書き出し」を開いてください。",
    "The open project or its plugin settings changed. Close this dialog and open Export again.",
  ));
  if (!isActive()) throw projectChanged();
  await ws.withFreshFiles(async () => {
    if (!isActive()) throw projectChanged();
    const project = loadProject(ROOT, { restricted: true });
    const configured = project.config.plugins;
    if (!Array.isArray(configured) || specs.some((spec) => !configured.includes(spec) || projectPluginDir(spec) !== null)) throw projectChanged();

    // loadProject が補完したデフォルト値を設定ファイルへ書き戻さないよう、元の JSON を直接読み込んで更新する
    const config = JSON.parse(readFileSync(join(ROOT, CONFIG_FILE), "utf8")) as ProjectConfig;
    const build = config.build ?? {};
    const browser = build.browser ?? {};
    const previous = browser.studioOnlyPlugins ?? [];
    if (typeof build !== "object" || Array.isArray(build) || typeof browser !== "object" || Array.isArray(browser) ||
      !Array.isArray(previous) || previous.some((spec) => typeof spec !== "string")) {
      throw new WebExportError(tr("プロジェクト設定 → 書き出しで、ブラウザ版の設定を確認してください。", "Check your browser settings under Project settings → Export."));
    }
    const added = [...new Set(specs)].filter((spec) => !previous.includes(spec));
    if (added.length) {
      config.build = build;
      build.browser = browser;
      browser.studioOnlyPlugins = [...previous, ...added];
      writeConfigText({ project }, `${JSON.stringify(config, null, 2)}\n`);
    }
  });
}

export async function prepareWebExport(ws: FolderWorkspace, english: boolean): Promise<WebExportPlan> {
  return ws.withFreshFiles(() => planExport(ws, loadProject(ROOT, { restricted: true }), (ja, en) => english ? en : ja));
}

async function addPluginFonts(ws: FolderWorkspace, css: string, files: Map<string, Blob>, tr: Translate): Promise<void> {
  const paths = new Set<string>();
  const prefix = `${EXPORT_FONT_DIR}/`;
  for (const { kind, value } of scanCss(css).references) {
    const url = value.replace(/^\.\//, "");
    if (kind !== "url" || !url.startsWith(prefix)) continue;
    const path = url.slice(prefix.length);
    const pkg = fontsourceFontPackage(path);
    if (!pkg) continue;
    paths.add(path);
    paths.add(`${pkg}/LICENSE`);
  }
  const sources = [...paths];
  for (let i = 0; i < sources.length; i += 32) {
    await Promise.all(sources.slice(i, i + 32).map(async (path) => {
      const asset = await ws.fontsourceFile(path);
      if (!asset) throw new WebExportError(tr(
        `フォントパッケージのファイル「${path}」がプロジェクトフォルダ内に見つかりません。必要なパッケージをインストールしてから、もう一度書き出してください。`,
        `The font package file “${path}” wasn't found in the project folder. Install the required packages, then export again.`,
      ));
      files.set(`plugins/${prefix}${path}`, asset);
    }));
  }
}

async function addProjectFiles(ws: FolderWorkspace, read: (path: string) => Promise<File>, tr: Translate, bundle: WebExportBundle | null, expectedStamp: unknown): Promise<{ project: Project; files: Map<string, Blob> }> {
  const project = loadProject(ROOT, { restricted: true });
  const { config, paths } = project;
  const b = config.build;
  const plan = await planExport(ws, project, tr);
  if (expectedStamp !== plan.stamp || (plan.plugins.length ? bundle?.stamp !== plan.stamp || typeof bundle.web !== "string" || typeof bundle.css !== "string" || typeof bundle.commands !== "string" : bundle !== null)) {
    throw new WebExportError(tr("書き出しの準備中にプロジェクトが変更されました。もう一度「書き出し」を実行してください。", "The project changed while preparing the export. Choose Export again."));
  }
  // 作品の識別子やファイル日時だけではなく、確認した配布版と同じ内容であることを実行前に検証する。
  if (bundle && !await exportApproval(pluginScope(ws), plan.plugins, bundle)) {
    throw new WebExportError(tr("配布用プラグインが変わりました。作品を開き直して確認してください。", "The game plugins changed. Reopen the project and review them."));
  }
  const evaluated = evaluateCommands(bundle);
  if (evaluated.error) throw new WebExportError(evaluated.error);
  const commandPlugins: CommandPlugin[] = [stdCommands];
  for (const { commands, spec } of plan.plugins) {
    if (!commands) continue;
    const mod = evaluated.commands.get(commands) as { default?: CommandPlugin } | undefined;
    if (!mod?.default?.name || !Array.isArray(mod.default.commands)) {
      throw new WebExportError(tr(`「${spec}」のゲーム用コマンドプラグインを読み込めませんでした。`, `Couldn't load the game command plugin from “${spec}”.`));
    }
    commandPlugins.push(mod.default);
  }
  const unsupportedCss = () => {
    throw new WebExportError(tr("プロジェクトの CSS にブラウザで書き出せない参照があります。", "The project CSS has a reference the browser exporter cannot include."));
  };

  const files = new Map<string, Blob>();
  const add = async (source: string, dest: string) => {
    if (!projectPath(source) || !visiblePath(dest)) throw new Error(`${dest} is not a valid export path`);
    files.set(dest, await read(source));
  };
  const put = (path: string, data: unknown) => files.set(path, new Blob([JSON.stringify(data)], { type: "application/json" }));

  const scenarios = listScenarioFiles(paths.scenario);
  const templates = Object.values(templateFiles(ROOT, config.ui));
  // VFS の同期読み取りに必要なテキストファイルを先にメモリへロードしておく（アセット類は File のまま ZIP ストリームへ流す）
  for (const path of [...scenarios.map((file) => file.path), ...templates, paths.cast, paths.voiceLock]) {
    if (projectPath(path) && vfsGet(path)) await ws.bytes(path);
  }
  const scripts = projectScripts(project);
  const entry = config.entry.split("#")[0]!;
  if (!scripts.has(entry) || scripts.get(entry)!.script.draft) throw new WebExportError(tr(`開始シーン ${config.entry} がありません。`, `The entry scene ${config.entry} is missing.`));
  for (const { name, path } of scenarios) {
    const script = scripts.get(name)?.script;
    if (!script || script.draft) continue;
    const error = script.diagnostics.find((item) => item.severity === "error");
    if (error) throw new WebExportError(`${name}.lim:${error.line}: ${error.message}`);
    await add(path, `project/scenario/${name}.lim`);
  }
  if (vfsGet(paths.cast)) await add(paths.cast, "project/cast.json");
  for (const language of (config.languages ?? []).slice(1)) {
    const path = join(paths.lang, `${language}.json`);
    if (vfsGet(path)) await add(path, `project/lang/${language}.json`);
  }

  for (const [path] of vfsEntries()) {
    if (!projectPath(path)) continue;
    if (path.startsWith(`${paths.data}/`) && path.endsWith(".json")) {
      await ws.bytes(path);
      await add(path, `project/data/${relative(paths.data, path)}`);
    }
    if (!path.startsWith(`${paths.assets}/`)) continue;
    const name = relative(paths.assets, path);
    if (!ASSET_DIRS.has(name.split("/")[0]!)) continue;
    const forbidden = b?.forbid?.find((part) => name.includes(part));
    if (forbidden !== undefined) throw new WebExportError(tr(`書き出し禁止に設定された素材が含まれています: ${name}`, `An asset is blocked from export by project settings: ${name}`));
    const kind = mediaKindOf(name);
    if (kind && kind !== "script" && !b?.exclude?.some((part) => name.includes(part))) await add(path, `assets/${name}`);
  }

  const css = [];
  const seenCss = new Set<string>();
  const readCss = async (file: string, from: string): Promise<string> => {
    const path = resolve(ROOT, file);
    if (!projectPath(path)) unsupportedCss();
    const text = await (await read(path)).text();
    for (const ref of scanCss(text).references) {
      const resolved = resolveCssReference(file, ref.value);
      if ("outside" in resolved) unsupportedCss();
      if (!("path" in resolved)) continue;
      const dep = resolved.path;
      const source = resolve(ROOT, dep);
      if (!projectPath(source)) unsupportedCss();
      if (source.startsWith(`${paths.assets}/`) && files.has(`assets/${relative(paths.assets, source)}`)) continue;
      if (source.startsWith(`${paths.assets}/`) && !dep.endsWith(".css")) {
        throw new WebExportError(tr(`CSS が参照する素材を含められません: ${dep}`, `Cannot include an asset used by CSS: ${dep}`));
      }
      if (dep.endsWith(".css")) {
        if (seenCss.has(dep)) continue;
        seenCss.add(dep);
        files.set(`project/styles/${dep}`, new Blob([await readCss(dep, dirname(`project/styles/${dep}`))], { type: "text/css" }));
      } else if (mediaKindOf(dep) && mediaKindOf(dep) !== "script") {
        await add(source, `project/styles/${dep}`);
      } else {
        unsupportedCss();
      }
    }
    return rewriteCssReferences(text, file, (dep) => {
      const asset = `assets/${relative(paths.assets, resolve(ROOT, dep))}`;
      const target = files.has(asset) ? asset : `project/styles/${dep}`;
      return encodePath(relative(from, target));
    });
  };
  for (const file of uiCssFiles(config.ui)) css.push({ file, css: await readCss(file, ".") });
  put("project/work-css.json", css);
  put("project/settings.json", { ...playerInfo(project), ...(bundle ? { exportPlugins: { css: !!bundle.css } } : {}) });
  if (bundle) {
    files.set("plugins/game.js", new Blob([bundle.web], { type: "text/javascript" }));
    if (bundle.css) {
      files.set("plugins/game.css", new Blob([bundle.css], { type: "text/css" }));
      await addPluginFonts(ws, bundle.css, files, tr);
    }
  }
  put("project/build.json", { id: config.id, version: config.version ?? "", engine: mobilePackage.version, date: new Date().toISOString() });
  put("project/flow.json", await projectFlow(project, [], commandPlugins));
  for (const name of ["assets-renamed", "assets-scale", "audio-loops"]) put(`project/${name}.json`, {});
  put("project/seed-saves.json", []);
  put("packs/index.json", []);

  const icon = b?.icon ? resolve(ROOT, b.icon) : null;
  if (icon && projectPath(icon) && vfsGet(icon) && icon.toLowerCase().endsWith(".png")) await add(icon, "icon.png");
  put("manifest.webmanifest", {
    name: config.title, short_name: config.title, lang: config.languages?.[0] ?? "ja", start_url: "./", scope: "./", display: "standalone",
    ...(files.has("icon.png") ? { icons: [{ src: "icon.png", type: "image/png" }] } : {}),
  });
  return { project, files };
}

/**
 * エクスポートに同梱するランタイムアセットが、ビルド時に埋め込んだ SHA-256 ハッシュともネットワーク配信とも一致しなかった場合のエラーを生成する
 * （同意済みプラグインによる Cache Storage 改ざん、または新バージョンへのデプロイ切り替え直後に発生し得るため、不正な ZIP 出力を防止して中断する）。
 */
function mismatchError(tr: Translate, path: string): WebExportError {
  return new WebExportError(tr(
    `書き出しに入れるファイル「${path}」が、この版の Liminalia Studio のものと一致しません。ページを読み込み直してから、もう一度書き出してください。`,
    `The file “${path}” to include in the export doesn't match this version of Liminalia Studio. Reload the page, then export again.`,
  ));
}

export async function exportPlayer(shipped: ShippedFiles, tr: Translate): Promise<Map<string, Blob>> {
  const get = async (path: string) => {
    const got = await shipped.get(`/${EXPORT_PLAYER}/${path}`);
    if (!got.ok) throw got.reason === "mismatch" ? mismatchError(tr, path) : new WebExportError(tr("配布用プレイヤーを取得できませんでした。", "Could not load the export player."));
    return got.response;
  };
  const names = await (await get("files.json")).json() as string[];
  if (!Array.isArray(names) || !names.includes("index.html") || !names.every((name) => typeof name === "string" && visiblePath(name))) {
    throw new Error(tr("配布用プレイヤーのファイル一覧を読み込めません。", "Could not read the export player's file list."));
  }
  return new Map(await Promise.all(names.map(async (name) => [name, await (await get(name)).blob()] as const)));
}

export async function exportWebGame(ws: FolderWorkspace, shipped: ShippedFiles, english: boolean, bundle: WebExportBundle | null, expectedStamp: unknown, keepAlive: (done: Promise<void>) => void): Promise<Response> {
  const tr: Translate = (ja, en) => english ? en : ja;
  const { project, files } = await ws.withFreshFiles((read) => addProjectFiles(ws, read, tr, bundle, expectedStamp));
  const player = await exportPlayer(shipped, tr);
  // ZIP ヘッダー等を除いた元ファイルの合計バイト数をストリーム進捗表示の目安としてレスポンスヘッダーに付与する
  const payloadBytes = [...files.values(), ...player.values()]
    .reduce((sum, blob) => sum + blob.size, 0);
  let zipController!: TransformStreamDefaultController<Uint8Array>;
  const stream = new TransformStream<Uint8Array, Uint8Array>({ start: (controller) => { zipController = controller; } });
  keepAlive(writeGameZip(stream.writable, project.config, files, player).catch((error: unknown) => {
    console.error("Writing the game ZIP failed", error);
    zipController.error(error ?? new Error("Writing the game ZIP failed"));
  }));
  return new Response(stream.readable, { headers: {
    "Content-Type": "application/zip",
    [EXPORT_PAYLOAD_BYTES_HEADER]: String(payloadBytes),
    "Content-Disposition": `attachment; filename="${exportZipFilename(project.config.id)}"`,
    "Cache-Control": "no-store",
  } });
}

async function writeGameZip(
  output: WritableStream<Uint8Array>, config: ProjectConfig, files: Map<string, Blob>, player: Map<string, Blob>,
): Promise<void> {
  const zip = new ZipWriter(output, { level: 0, useWebWorkers: false });
  const hashes: Record<string, string> = {};
  for (const [path, data] of [...player, ...files]) {
    if (path === "index.html") continue;
    const entry = await zip.add(path, new BlobReader(data));
    if (path.startsWith("assets/") && entry.crc32 !== undefined) hashes[path.slice("assets/".length)] = entry.crc32.toString(16).padStart(8, "0");
  }
  await zip.add("project/assets.json", new BlobReader(new Blob([JSON.stringify(hashes)])));

  let html = (await player.get("index.html")!.text())
    .replace('lang="ja"', () => `lang="${escapeHtml(config.languages?.[0] ?? "ja")}"`)
    .replace("<title>Liminalia Player</title>", () => `<title>${escapeHtml(config.title)}</title>`);
  const offline = config.build?.browser?.offline ?? true;
  if (offline) {
    const prefix = `lm-${config.id}-`;
    const precache = ["./", ...[...player.keys(), ...files.keys(), "project/assets.json"].filter(precacheAtInstall).map(encodePath)];
    if (offline === "all") for (const [name, hash] of Object.entries(hashes)) precache.push(`assets/${encodePath(name)}?v=${hash}`);
    const worker = serviceWorkerSource(null, { cache: `${prefix}${crypto.randomUUID()}`, prefix, precache });
    await zip.add(SERVICE_WORKER, new BlobReader(new Blob([worker])));
    html = injectServiceWorkerRegister(html);
  }
  const connect = [config.build?.crashReport?.url, config.build?.analytics?.url].map((url) => url && originOf(url)).filter((origin): origin is string => !!origin);
  await zip.add("index.html", new BlobReader(new Blob([injectCsp(html, config.build?.csp, { connect })])));
  await zip.close();
}
