import { createReadStream, existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { pipeline } from "node:stream";
import { pluginEntry, STD_PLUGIN, type Project } from "@liminalia/project";
import { STUDIO_PAGE } from "@liminalia/studio/protocol";
import type { Plugin } from "vite";
import { STUDIO_BUNDLES } from "../shared/studio-bundle.ts";

const mime: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".woff2": "font/woff2", ".webp": "image/webp",
};

/**
 * 配布アプリの固定部分だけを静的に配信する。オリジン分離を通過したリクエストに限り、
 * HTML へのポート情報・CSP・Vite クライアントの注入は従来のプラグインに任せる。
 * Studio 拡張がある場合は、拡張と本体で同じ Solid / CodeMirror を参照できるよう通常の開発サーバーを使う。
 */
export function studioBundles(project: Project, root = join(import.meta.dirname, "bundles")): Plugin[] {
  const bundles: Plugin[] = [];
  for (const kind of ["editor", "preview"] as const) {
    const { html, base } = STUDIO_BUNDLES[kind];
    const dir = join(root, kind);
    if (!existsSync(join(dir, html))) continue;
    if (kind === "editor") {
      if (process.env.LIMINALIA_STUDIO_SOLID_DEV === "1" || project.plugins.some((dir) => pluginEntry(dir, "studio"))) continue;
    } else if (project.plugins.length !== 1 || project.plugins[0] !== STD_PLUGIN) continue;
    const source = readFileSync(join(dir, html), "utf8");
    const assets = new Map<string, string>();
    const prefix = base + "assets/";
    for (const name of readdirSync(join(dir, "assets"), { withFileTypes: true })) {
      if (name.isFile()) assets.set(prefix + name.name, join(dir, "assets", name.name));
    }
    const fonts = join(dir, "fonts.json");
    if (existsSync(fonts)) {
      const entries = JSON.parse(readFileSync(fonts, "utf8")) as Record<string, string>;
      for (const [name, path] of Object.entries(entries)) assets.set(base + name, join(root, "../../../node_modules/@fontsource", path));
    }
    bundles.push({
      name: "liminalia-desktop-" + kind,
      apply: "serve",
      config: {
        order: "post",
        handler(config) {
          // 同梱画面は事前変換済み。テストプレイや作品の追加モジュールは要求時に Vite が検出する。
          // HTML 内の同梱済み URL を Vite がソースファイルとして先読みしない。
          // 通常のモジュール同士の import では先読みを維持する。
          const preload = { server: { preTransformRequests: false }, environments: { client: { dev: { preTransformRequests: true } } } };
          if (kind === "preview") return { ...preload, optimizeDeps: { entries: [] } };
          const deps = config.optimizeDeps;
          if (deps?.include) deps.include = deps.include.filter((id) => !/^(?:solid-js$|@solidjs\/web$|@codemirror\/|@lezer\/)/.test(id));
          return preload;
        },
      },
      transformIndexHtml: {
        order: "pre",
        handler(_, ctx) {
          const url = new URL(ctx.originalUrl ?? ctx.path, "http://localhost");
          if (url.searchParams.get("lan") === "1") return;
          if (kind === "editor") {
            if (ctx.path.replace(/\/$/, "") === STUDIO_PAGE) return source;
          } else if ((ctx.path === "/" || ctx.path === "/index.html") && url.searchParams.get("studio") === "1") return source;
        },
      },
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.method !== "GET" && req.method !== "HEAD") return next();
          const file = assets.get((req.url ?? "").split("?", 1)[0]!);
          if (!file) return next();
          res.setHeader("Content-Type", mime[extname(file)] ?? "application/octet-stream");
          res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
          if (req.method === "HEAD") return res.end();
          pipeline(createReadStream(file), res, (error) => {
            if (error && !res.destroyed) res.destroy(error);
          });
        });
      },
    });
  }
  return bundles;
}
