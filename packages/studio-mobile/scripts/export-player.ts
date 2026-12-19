import { createRequire } from "node:module";
import { readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { build, type Plugin } from "vite";
import { THIRD_PARTY_LICENSES_FILE, thirdPartyLicensesText } from "../../cli/src/build-licenses.ts";
import { EXPORT_PLAYER, EXPORT_PLUGIN_MODULES } from "../src/protocol.ts";

const pluginModules = EXPORT_PLUGIN_MODULES.map((module, index) => ({ module, symbol: `m${index}` }));
const modules: Record<string, string> = {
  project: [
    ...pluginModules.map(({ module, symbol }) => `import * as ${symbol} from ${JSON.stringify(module)};`),
    'import commands from "@liminalia/std/commands";',
    'import web, { preloadStd } from "@liminalia/std/web";',
    'preloadStd("all");',
    'const response = await fetch("./project/settings.json");',
    'if (!response.ok) throw new Error("Could not load project/settings.json");',
    'export const project = await response.json();',
    `globalThis.__LIM_MODULES__ = {${pluginModules.map(({ module, symbol }) => `${JSON.stringify(module)}:${symbol}`).join(",")}};`,
    'const plugin = project.exportPlugins;',
    'const extra = plugin ? await import(/* @vite-ignore */ new URL("./plugins/game.js", document.baseURI).href) : { commands: [], web: [] };',
    'if (plugin?.css) document.head.append(Object.assign(document.createElement("link"), { rel: "stylesheet", href: "./plugins/game.css" }));',
    'export const commandPlugins = [commands, ...extra.commands];',
    'export const webPlugins = [web, ...extra.web];',
  ].join("\n"),
  "work-css": 'export const workCss = await (await fetch("./project/work-css.json")).json();',
  "screen-scripts": "export const screenScripts = {};",
};

const runtimeModules: Plugin = {
  name: "liminalia-pwa-export-player",
  resolveId(id) {
    const name = id.startsWith("virtual:liminalia/") ? id.slice("virtual:liminalia/".length) : "";
    if (Object.hasOwn(modules, name)) return `\0${name}`;
  },
  load(id) {
    if (id.startsWith("\0") && Object.hasOwn(modules, id.slice(1))) return modules[id.slice(1)];
  },
};

/**
 * Studio 内のプレビューとは別に、HTTP サーバー上の相対パスのみで動作する配布用 Web プレイヤーをビルドする。
 * plugins には追加の Vite プラグインを渡せる（scripts/build.ts が THIRD-PARTY-NOTICES.txt 用の依存パッケージを収集するために使用）。
 */
export async function buildExportPlayer(dist: string, plugins: Plugin[] = []): Promise<void> {
  const outDir = join(dist, EXPORT_PLAYER);
  await build({
    root: resolve(import.meta.dirname, "../../web"),
    configFile: false,
    publicDir: false,
    base: "./",
    logLevel: "warn",
    plugins: [runtimeModules, ...plugins],
    define: { __LIMINALIA_EXPORT__: "true", __LIMINALIA_ANALYTICS__: "true", __LIMINALIA_FEEDBACK__: "false" },
    build: { outDir, emptyOutDir: true, assetsDir: "engine", target: "es2022", chunkSizeWarningLimit: 4000 },
  });
  const viteVersion = createRequire(import.meta.url)("vite/package.json").version as string;
  writeFileSync(join(outDir, THIRD_PARTY_LICENSES_FILE), thirdPartyLicensesText(viteVersion));
  const files = readdirSync(outDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(outDir.length + 1).replaceAll("\\", "/"))
    .sort();
  writeFileSync(join(outDir, "files.json"), JSON.stringify(files));
}
