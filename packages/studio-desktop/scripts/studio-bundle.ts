import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { build as esbuild } from "esbuild";
import { build as vite } from "vite";
import { compileStudioTsx } from "@liminalia/studio/vite-solid";
import { phoneProjectSource } from "../../web/phone-studio.ts";
import { noticeInputsPlugin } from "../../studio-mobile/scripts/third-party-notices.ts";
import { STUDIO_BUNDLES } from "../src/shared/studio-bundle.ts";

const hot = 'import { createHotContext } from "/@vite/client"; globalThis.__studioHot = createHotContext("/__studio-entry.js");';
const define = { "import.meta.hot": "globalThis.__studioHot" };

// カタログ画像の追加はフォルダに置くだけで反映する（開発版の plugin-thumbnails.ts と同じ）。
function catalogImages(root: string): string {
  const files = readdirSync(join(root, "plugin-thumbnails")).filter((name) => name.endsWith(".webp") && !name.startsWith("."));
  const paths = files.map((name) => JSON.stringify("./plugin-thumbnails/" + name));
  const imports = paths.map((path, i) => "import image" + i + " from " + path + ";");
  return imports.join("\n") + "\nexport const thumbnails = {" + paths.map((path, i) => path + ": image" + i).join(",") + "};";
}

/** デスクトップの他の画面と同様に esbuild で束ねる。HTML と起動処理は開発版と共用する。 */
async function editorBundle(dir: string, inputs: Set<string>) {
  const root = resolve(import.meta.dirname, "../../studio/src/client");
  const { base, html } = STUDIO_BUNDLES.editor;
  const source = readFileSync(join(root, html), "utf8");
  const entry = /<script type="module">([\s\S]*?)<\/script>/.exec(source);
  if (!entry) throw new Error("Studio の起動スクリプトがありません");
  const result = await esbuild({
    absWorkingDir: root,
    stdin: { contents: entry[1]!, sourcefile: "studio-entry.js", resolveDir: root },
    bundle: true, splitting: true, format: "esm", platform: "browser", minify: true, target: "es2022",
    write: false, metafile: true, legalComments: "none", charset: "utf8", external: ["/@vite/client"],
    define: { ...define, __LIMINALIA_SOLID_DEV__: "false" },
    loader: { ".webp": "file", ".woff2": "file" },
    outdir: dir, publicPath: base,
    entryNames: "assets/studio-[hash]", assetNames: "assets/[name]-[hash]", chunkNames: "assets/[name]-[hash]",
    plugins: [{
      name: "liminalia-desktop-editor",
      setup(build) {
        build.onResolve({ filter: /^virtual:liminalia\/studio$/ }, ({ path }) => ({ path, namespace: "studio" }));
        build.onLoad({ filter: /.*/, namespace: "studio" }, () => ({ contents: hot + "\nexport const studioPlugins = [];" }));
        build.onLoad({ filter: /plugin-thumbnails\.ts$/ }, ({ path }) => {
          if (path === join(root, "plugin-thumbnails.ts")) return { contents: catalogImages(root) };
        });
        build.onLoad({ filter: /\.tsx$/ }, ({ path }) => {
          if (!path.startsWith(root + sep)) return;
          return { contents: compileStudioTsx(readFileSync(path, "utf8"), path, false, false).code, loader: "ts" };
        });
        // アプリ同梱フォントは woff2 のみ。対になる旧 woff 参照を取り除く。
        build.onLoad({ filter: /[\\/]@fontsource[\\/].*\.css$/ }, ({ path }) => ({
          contents: readFileSync(path, "utf8").replace(/(format\(["']?woff2["']?\))\s*,\s*url\([^)]+\.woff["']?\)\s*format\(["']?woff["']?\)/g, "$1"),
          loader: "css",
        }));
      },
    }],
  });
  for (const path of Object.keys(result.metafile.inputs)) if (!path.startsWith("studio:")) inputs.add(resolve(root, path));
  const files = new Map(Object.entries(result.metafile.outputs).map(([path, info]) => [resolve(root, path), info]));
  const fonts: Record<string, string> = {};
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "assets"), { recursive: true });
  let script: string | undefined;
  let css: string | undefined;
  for (const file of result.outputFiles) {
    const name = relative(dir, file.path).split(sep).join("/");
    const info = files.get(file.path)!;
    if (info.entryPoint && basename(info.entryPoint) === "studio-entry.js") {
      script = base + name;
      if (info.cssBundle) css = base + "assets/" + basename(info.cssBundle);
    }
    // デスクトップ版の node_modules にある同じフォントを使い、二重に同梱しない。
    if (name.endsWith(".woff2")) {
      const input = Object.keys(info.inputs)[0]!.replaceAll("\\", "/");
      const match = /@fontsource\/([\w-]+\/files\/[\w-]+\.woff2)$/.exec(input);
      if (!match) throw new Error("フォントの元ファイルが分かりません: " + input);
      fonts[name] = match[1]!;
    } else writeFileSync(file.path, file.contents);
  }
  if (!script || !css) throw new Error("Studio の画面を束ねられませんでした");
  writeFileSync(join(dir, "fonts.json"), JSON.stringify(fonts));
  writeFileSync(join(dir, html), source.replace(entry[0], '<script type="module" src="' + script + '"></script>').replace("</head>", '<link rel="stylesheet" href="' + css + '"></head>'));
}

/** プレビューは作品ごとのデータ・CSS・画面スクリプトを開発サーバーから動的に取得する。 */
async function previewBundle(outDir: string, inputs: Set<string>) {
  const root = resolve(import.meta.dirname, "../../web");
  const { html, base } = STUDIO_BUNDLES.preview;
  const entry = "virtual:liminalia/project";
  await vite({
    root, base, configFile: false, publicDir: false, envFile: false, logLevel: "error", define,
    plugins: [{
      name: "liminalia-desktop-preview",
      enforce: "pre",
      resolveId(id) {
        if (id === entry) return "\0" + entry;
        if (id === "virtual:liminalia/work-css" || id === "virtual:liminalia/screen-scripts") return { id: "/@id/__x00__" + id, external: true };
      },
      load(id) {
        if (id !== "\0" + entry) return;
        return [
          hot,
          'import commands from "@liminalia/std/commands";',
          'import web, { preloadStd } from "@liminalia/std/web";',
          'preloadStd("all");',
          phoneProjectSource,
          "export const commandPlugins = [commands];",
          "export const webPlugins = [web];",
        ].join("\n");
      },
    }, noticeInputsPlugin(inputs)],
    build: {
      target: "es2022", outDir, emptyOutDir: true, assetsInlineLimit: 0,
      rollupOptions: { input: join(root, html), external: ["/@vite/client"] },
    },
  });
}

export async function buildStudioBundle(out: string): Promise<string[]> {
  const inputs = new Set<string>();
  await editorBundle(join(out, "editor"), inputs);
  await previewBundle(join(out, "preview"), inputs);
  return [...inputs].filter((path) => /[/\\]node_modules[/\\]/.test(path));
}
