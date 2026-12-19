import type { Plugin as EsbuildPlugin } from "esbuild-wasm";
import { EXPORT_COMMAND_MODULES, EXPORT_PLUGIN_MODULES, MOBILE_API, type PluginBundle, type PluginEntries, type PluginsInfo, type WebExportBundle, type WebExportPlan } from "../protocol.ts";
import { EXPORT_FONT_DIR, fontsourceFontPackage, fontsourceStylesheet } from "../fontsource.ts";
import { tr } from "../lang.ts";
import { PluginInputs } from "../plugin-inputs.ts";
import { mobileApi } from "./api.ts";

/**
 * プロジェクトのプラグインをブラウザ内の esbuild-wasm でバンドルする（プロジェクトフォルダに node_modules がない前提で動作）。
 * - @liminalia/* はバンドルに含めず、実行環境の globalThis.__LIM_MODULES__ から参照する
 * - Studio プレビュー用では外部 CSS を jsDelivr CDN から読み込み、その他の外部パッケージは空モジュールに置換する
 * - 配布用エクスポートではプロジェクトにインストール済みの Fontsource フォントを同梱し、未対応の外部依存があればエクスポートを中断する
 */
const EXTENSIONS = ["", ".ts", ".tsx", ".js", ".mjs", ".cjs", ".mts", ".cts", ".jsx", ".json", ".css", "/index.ts", "/index.js"];
const BINARY = /\.(?:png|jpe?g|webp|gif|svg|woff2?|ttf|otf|mp3|ogg|wav|m4a)$/i;

let started: Promise<typeof import("esbuild-wasm")> | null = null;

function esbuild(): Promise<typeof import("esbuild-wasm")> {
  return (started ??= import("esbuild-wasm").then(async (m) => {
    await m.initialize({ wasmURL: "/esbuild.wasm", worker: true });
    return m;
  }));
}

function normalize(path: string): string {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

function sources(folderSession: string): PluginInputs {
  return new PluginInputs(async (path) => {
    const font = path.startsWith("node_modules/");
    const endpoint = font ? "export/font-css" : "repo-file";
    const name = font ? path.slice("node_modules/".length) : path;
    const query = new URLSearchParams({ path: name, folderSession });
    const r = await fetch(`${MOBILE_API}/${endpoint}?${query}`, { cache: "no-store" });
    // 読み取り失敗を「候補がない」とみなして別のファイルを採用しない。
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(tr("プラグインのファイルを読み直してください。", "Reopen the project to check the plugin files."));
    return new Uint8Array(await r.arrayBuffer());
  });
}

function repoLoader(publication: "esm" | "iife" | null, inputs: PluginInputs): EsbuildPlugin {
  const supported: readonly string[] = publication === "iife" ? EXPORT_COMMAND_MODULES : EXPORT_PLUGIN_MODULES;
  const unavailable = (path: string) => ({ errors: [{ text: tr(`「${path}」を Web ZIP に含められません（プロジェクトフォルダ内の依存ファイルか、対応する Liminalia SDK を使ってください）`, `“${path}” cannot be included in a web ZIP (use files inside the project or a supported Liminalia SDK module).`) }] });
  return {
    name: "liminalia-repo",
    setup(b) {
      // CSS 内の data: URI や外部 URL（プレビュー時）はそのまま外部参照として残す
      b.onResolve({ filter: /^(?:https?:|data:|\/)/ }, (a) =>
        (a.kind !== "url-token" && a.kind !== "import-rule") || (publication && !a.path.startsWith("data:")) ? unavailable(a.path) : { path: a.path, external: true });
      b.onResolve({ filter: /^@liminalia\// }, (a) => {
        if (publication && !supported.includes(a.path)) return unavailable(a.path);
        return { path: a.path, namespace: "lim-module" };
      });
      b.onLoad({ filter: /.*/, namespace: "lim-module" }, (a) => ({ contents: `module.exports = globalThis.__LIM_MODULES__[${JSON.stringify(a.path)}] ?? {};`, loader: "js" }));
      b.onResolve({ filter: /^node:/ }, (a) => publication ? unavailable(a.path) : { path: a.path, namespace: "lim-empty" });
      b.onLoad({ filter: /.*/, namespace: "lim-empty" }, () => ({ contents: "", loader: "js" }));
      if (publication === "esm") {
        b.onResolve({ filter: /.*/, namespace: "lim-fontsource" }, (a) => {
          const path = `${dirOf(a.importer)}/${a.path.replace(/^\.\//, "")}`;
          if (a.kind !== "url-token" || !fontsourceFontPackage(path)) return unavailable(a.path);
          // フォントファイルは Service Worker が ZIP 内の CSS 隣接パスへ格納し、ブラウザは必要なサブセット分割ファイルのみを読み込む
          return { path: `${EXPORT_FONT_DIR}/${path}`, external: true };
        });
        b.onResolve({ filter: /^@fontsource(?:-variable)?\// }, (a) => {
          const path = fontsourceStylesheet(a.path);
          return path && a.kind !== "url-token" ? { path, namespace: "lim-fontsource" } : unavailable(a.path);
        });
        b.onLoad({ filter: /.*/, namespace: "lim-fontsource" }, async (a) => {
          const css = await inputs.read(`node_modules/${a.path}`);
          if (css) return { contents: css, loader: "css" };
          return { errors: [{ text: tr(
            `フォントパッケージのファイル「${a.path}」がプロジェクトフォルダ内に見つかりません。必要なパッケージをインストールしてから、もう一度書き出してください。`,
            `The font package file “${a.path}” wasn't found in the project folder. Install the required packages, then export again.`,
          ) }] };
        });
      }
      // 外部 npm パッケージの解決（プレビュー時の CSS は CDN 経由で読み込む）
      b.onResolve({ filter: /^[^./]/ }, (a) => {
        if (a.namespace === "lim-entry") return undefined;
        if (publication) {
          if ((a.kind === "url-token" || a.kind === "import-rule") && !a.path.startsWith("@")) return undefined;
          return unavailable(a.path);
        }
        return { path: a.path, namespace: a.path.endsWith(".css") ? "lim-cdn" : "lim-empty" };
      });
      b.onLoad({ filter: /.*/, namespace: "lim-cdn" }, (a) => ({ contents: `@import url("https://cdn.jsdelivr.net/npm/${a.path}");`, loader: "css" }));
      // プロジェクトフォルダ内の相対ファイル解決
      b.onResolve({ filter: /.*/ }, async (a) => {
        const clean = a.path.replace(/[?#].*$/, "");
        const source = a.namespace === "lim-entry" ? clean : `${dirOf(a.importer)}/${clean}`;
        if (publication) {
          let depth = 0;
          for (const part of source.split("/")) {
            if (part === "." || !part) continue;
            if (part === "..") {
              if (--depth < 0) return unavailable(a.path);
            } else if (part.startsWith(".")) {
              return unavailable(a.path);
            } else depth++;
          }
        }
        const base = normalize(source);
        for (const ext of EXTENSIONS) {
          const path = normalize(base + ext);
          if (await inputs.read(path)) return { path, namespace: "lim-repo" };
        }
        return { errors: [{ text: tr(`${a.path} が見つかりません（${a.importer}）`, `${a.path} wasn't found (${a.importer})`) }] };
      });
      b.onLoad({ filter: /.*/, namespace: "lim-repo" }, async (a) => {
        const data = await inputs.read(a.path);
        if (!data) return { errors: [{ text: tr(`${a.path} を読み込めません`, `Can't load ${a.path}`) }] };
        if (BINARY.test(a.path)) return { contents: data, loader: "dataurl", resolveDir: dirOf(a.path) };
        const ext = a.path.slice(a.path.lastIndexOf(".") + 1);
        const loader = ({ ts: "ts", mts: "ts", cts: "ts", tsx: "tsx", jsx: "jsx", js: "js", mjs: "js", cjs: "js", json: "json", css: "css" } as const)[ext] ?? "text";
        return { contents: data, loader };
      });
    },
  };
}

function entrySource(plugins: PluginEntries[], kinds: (keyof Pick<PluginEntries, "commands" | "web" | "studio">)[], keyed: boolean): string {
  const lines: string[] = [];
  const list: Record<string, string[]> = {};
  plugins.forEach((p, i) => {
    for (const kind of kinds) {
      const path = p[kind];
      if (!path) continue;
      lines.push(`import ${kind}${i} from ${JSON.stringify(path)};`);
      (list[kind] ??= []).push(keyed ? `[${JSON.stringify(path)}, { default: ${kind}${i} }]` : `${kind}${i}`);
    }
  });
  for (const kind of kinds) lines.push(keyed ? `export default [${(list[kind] ?? []).join(", ")}];` : `export const ${kind} = [${(list[kind] ?? []).join(", ")}];`);
  return lines.join("\n");
}

async function bundle(inputs: PluginInputs, source: string, format: "esm" | "iife", publication = false): Promise<{ js: string; css: string }> {
  const m = await esbuild();
  const entry: EsbuildPlugin = {
    name: "liminalia-entry",
    setup(b) {
      b.onResolve({ filter: /^lim-virtual$/ }, () => ({ path: "entry", namespace: "lim-entry" }));
      b.onLoad({ filter: /.*/, namespace: "lim-entry" }, () => ({ contents: source, loader: "ts" }));
    },
  };
  const result = await m.build({
    entryPoints: ["lim-virtual"],
    bundle: true,
    write: false,
    format,
    outdir: "out",
    target: "es2022",
    minify: true,
    logLevel: "silent",
    ...(format === "iife" ? { globalName: "__LIM_PLUGINS__" } : {}),
    plugins: [entry, repoLoader(publication ? format : null, inputs)],
  });
  const text = (suffix: string) => result.outputFiles.find((f) => f.path.endsWith(suffix))?.text ?? "";
  return { js: text(".js"), css: text(".css") };
}

/** 組み立てるだけで、生成したコードは読み込まない。実行は同意の確認を終えた Service Worker が許可する。 */
export async function buildPlugins(info: PluginsInfo): Promise<PluginBundle> {
  const { plugins, stamp } = info;
  const inputs = sources(info.folderSession);
  const commands = plugins.some((p) => p.commands) ? await bundle(inputs, entrySource(plugins, ["commands"], true), "iife") : { js: "", css: "" };
  const web = await bundle(inputs, entrySource(plugins, ["commands", "web"], false), "esm");
  const studio = plugins.some((p) => p.studio) ? await bundle(inputs, entrySource(plugins, ["studio"], false), "esm") : { js: "export const studio = [];", css: "" };
  return { stamp, inputs: await inputs.snapshot(), commands: commands.js, web: web.js, studio: studio.js, css: `${web.css}\n${studio.css}` };
}

/** 配布用は利用可能な SDK と CSS の解決が異なるため、別に組み立てて照合する。 */
export async function reviewPlugins(info: PluginsInfo): Promise<{ bundle: PluginBundle; distribution: WebExportBundle | null }> {
  const bundle = await buildPlugins(info);
  const plugins = info.plugins.filter((p) => p.commands || p.web).map((p) => ({ ...p, studio: null }));
  const distribution = await buildWebExportBundle({ ...info, plugins }).catch(() => {
    // プレビューにのみ対応した依存もある。書き出し時には改めて組み立てて、利用不可の理由を表示する。
    return null;
  });
  return { bundle, distribution };
}

let ensuring: Promise<boolean> | null = null;

/**
 * プラグインの実行に同意済みで、かつ現在のバンドルが未生成または古い場合に再バンドルする。ビルドを実行した場合は true を返す。
 * Service Worker はバンドル結果をメモリ上にのみ保持するため、再起動時にも PLUGINS_NEEDED_EVENT 経由で呼び出される（同時実行は単一 Promise に集約）。
 */
export function ensurePlugins(onBusy?: (text: string) => void): Promise<boolean> {
  return (ensuring ??= (async () => {
    const info = await mobileApi.plugins();
    if (!info.consent || info.plugins.length === 0 || info.built) return false;
    onBusy?.(tr("プロジェクトのプラグインを準備しています", "Preparing the project's plugins"));
    try {
      await mobileApi.saveBundle(await buildPlugins(info));
    } catch (e) {
      // Service Worker 側で待機中のリクエストを即座に解除させる（同一ソーススタンプの間は再要求されない）
      await mobileApi.bundleFailed(info.stamp).catch((reportError: unknown) => console.warn("Could not report the failed plugin build", reportError));
      throw e;
    }
    return true;
  })().finally(() => {
    ensuring = null;
  }));
}

/** 配布ゲーム用のプラグインバンドルを生成する（プレビュー専用のスタブモジュールや CDN CSS 参照は含めない）。 */
export async function buildWebExportBundle({ plugins, stamp, folderSession }: Pick<WebExportPlan, "plugins" | "stamp" | "folderSession">): Promise<WebExportBundle | null> {
  if (plugins.length === 0) return null;
  const inputs = sources(folderSession);
  const commands = plugins.some((p) => p.commands) ? (await bundle(inputs, entrySource(plugins, ["commands"], true), "iife", true)).js : "";
  const web = await bundle(inputs, entrySource(plugins, ["commands", "web"], false), "esm", true);
  return { stamp, inputs: await inputs.snapshot(), commands, web: web.js, css: web.css };
}
