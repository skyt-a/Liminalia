import { readFileSync } from "node:fs";
import { basename, dirname, join, extname, isAbsolute } from "node:path";
import { gzip } from "node:zlib";
import { promisify } from "node:util";
import { build, type Plugin } from "vite";
import { MEDIA_TYPES } from "@liminalia/lang";
import { studioSolid } from "@liminalia/studio/vite-solid";
import { STUDIO_PAGE } from "@liminalia/studio/protocol";
import { studioHtmlPath } from "@liminalia/studio/server";

const compress = promisify(gzip);
const previewInfo = `${STUDIO_PAGE}/phone-preview/project.json`;
const types: Record<string, string> = { ...MEDIA_TYPES, ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".woff2": "font/woff2", ".woff": "font/woff", ".svg": "image/svg+xml", ".png": "image/png" };
type Asset = { data: Buffer; type: string; zipped?: Promise<Buffer> };

/** モバイルプレビュー用のホットリロード仮想エントリ。プロジェクトの CSS と画面スクリプトは Vite 配信モジュールで動的に差し替える。 */
function previewEntry(root: string): Plugin {
  const entry = "virtual:phone-preview-hot";
  return {
    name: "liminalia-phone-preview-entry",
    enforce: "pre",
    transform(code, id) {
      if (id.replaceAll("\\", "/") === join(root, "src/main.ts").replaceAll("\\", "/")) return `import "${entry}";\n${code}`;
    },
    resolveId(id) {
      if (id === entry) return "\0" + entry;
      if (id === "virtual:liminalia/work-css" || id === "virtual:liminalia/screen-scripts") return { id: "/@id/__x00__" + id, external: true };
    },
    load(id) {
      if (id !== "\0" + entry) return;
      return `import { createHotContext } from "/@vite/client";
        globalThis.__phonePreviewHot = createHotContext("/__phone-preview-entry.js");
        globalThis.__phonePreviewHot.on("liminalia:phone-preview-reload", () => location.reload());`;
    },
  };
}

/** スマートフォン実機アクセス向けに Studio 本体とプロジェクト固有プラグインを単一バンドル化して配信する Vite プラグイン群を返す（シナリオ・設定は既存のサーバー API を共用）。 */
export function phoneStudio(root: string, studio: Plugin, player: Plugin, info: () => unknown): Plugin[] {
  const studioHtml = studioHtmlPath();
  return studioHtml ? [phoneBundle(root, studioHtml, studio), phoneBundle(root, join(root, "index.html"), player, info)] : [];
}

export const phoneProjectSource = `export const project = await (await fetch(${JSON.stringify(previewInfo)})).json();`;

function phoneBundle(root: string, input: string, plugins: Plugin, info?: () => unknown): Plugin {
  const base = `${STUDIO_PAGE}/${info ? "phone-preview" : "phone"}/`;
  const html = basename(input);
  let bundle: Promise<Map<string, Asset>> | undefined;
  let watched = new Set<string>();
  let previous: Map<string, Asset> | undefined;
  async function compile(cacheDir: string, dedupe: string[]) {
    const files = new Set<string>();
    const result = await build({
      root: dirname(input), base, cacheDir, configFile: false, publicDir: false, logLevel: "error",
      resolve: { dedupe },
      ...(info ? { define: { "import.meta.hot": "globalThis.__phonePreviewHot" } } : {}),
      plugins: [info ? previewEntry(root) : studioSolid({ dev: false }), plugins, {
        name: "liminalia-phone-inputs",
        transform(_, id) { const path = id.split("?")[0]!; if (isAbsolute(path)) files.add(path); },
      }],
      build: { target: "es2022", write: false, assetsInlineLimit: 0, rollupOptions: { input, ...(info ? { external: ["/@vite/client"] } : {}) } },
    });
    if (Array.isArray(result) || !("output" in result)) throw new Error("Studio の画面を組み立てられませんでした");
    const assets = new Map<string, Asset>();
    for (const part of result.output) {
      const data = Buffer.from(part.type === "chunk" ? part.code : part.source);
      assets.set(part.fileName, { data, type: types[extname(part.fileName)] ?? "application/octet-stream" });
    }
    watched = files;
    return assets;
  }
  return {
    name: info ? "liminalia-phone-preview" : "liminalia-phone-studio",
    apply: "serve",
    configureServer(server) {
      server.watcher.on("all", (_, file) => {
        if (!bundle || !watched.has(file)) return;
        void bundle.then(assets => { previous = assets; }, () => { /* ビルドに失敗したバンドルはキャッシュせず、次回リクエスト時に再ビルドさせる */ });
        bundle = undefined;
        if (info) server.ws.send({ type: "custom", event: "liminalia:phone-preview-reload" });
      });
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        const phone = url.searchParams.get("lan") === "1";
        const page = phone && (info ? url.pathname === "/" && url.searchParams.get("studio") === "1" : url.pathname.replace(/\/$/, "") === STUDIO_PAGE);
        if (req.method !== "GET" || (!page && !url.pathname.startsWith(base))) return next();
        if (page && !info && url.searchParams.get("phone-entry") !== "1") {
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.setHeader("Cache-Control", "private, max-age=86400, stale-if-error=604800");
          res.end(readFileSync(join(root, "phone-shell.html")));
          return;
        }
        try {
          if (info && url.pathname === previewInfo) {
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.setHeader("Cache-Control", "no-store");
            res.setHeader("Vary", "Accept-Encoding");
            const data = JSON.stringify(info());
            if (/\bgzip\b/.test(req.headers["accept-encoding"] ?? "")) {
              res.setHeader("Content-Encoding", "gzip");
              res.end(await compress(data));
            } else res.end(data);
            return;
          }
          bundle ??= compile(server.config.cacheDir, server.config.resolve.dedupe).then(assets => {
            server.watcher.add([...watched]);
            return assets;
          }).catch(err => { bundle = undefined; throw err; });
          const assets = await bundle;
          const key = page ? html : url.pathname.slice(base.length);
          const asset = assets.get(key) ?? previous?.get(key);
          if (!asset) { res.writeHead(404).end(); return; }
          res.setHeader("Content-Type", asset.type);
          res.setHeader("Cache-Control", page ? "no-store" : "private, max-age=31536000, immutable");
          res.setHeader("Vary", "Accept-Encoding");
          if (asset.data.length > 1024 && asset.type.startsWith("text/") && /\bgzip\b/.test(req.headers["accept-encoding"] ?? "")) {
            res.setHeader("Content-Encoding", "gzip");
            res.end(await (asset.zipped ??= compress(asset.data)));
          } else res.end(asset.data);
        } catch (err) {
          // 開発サーバー環境専用のプラグイン等でバンドルに失敗した場合でも、通常の Vite 開発画面へフォールバックして開けるようにする
          if (!page) return next(err);
          server.config.logger.warn(`スマホ用 Studio を束ねられなかったため開発用の画面を返します: ${String(err)}`);
          next();
        }
      });
    },
  };
}
