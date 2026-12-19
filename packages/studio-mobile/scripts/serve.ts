/** ビルド済みブラウザ版（dist/）をローカル HTTP サーバーで配信する。 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { MEDIA_TYPES } from "@liminalia/lang";

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".webmanifest": "application/manifest+json", ...MEDIA_TYPES };
const dist = resolve(import.meta.dirname, "../dist");
export function serve(port: number, alternate?: (path: string) => string | undefined): Promise<Server> {
  const server = createServer((req, res) => {
    let file = resolve(dist, `.${decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname)}`);
    if (file !== dist && !file.startsWith(dist + sep)) { res.writeHead(403).end(); return; }
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
    if (!existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end("Not Found"); return; }
    res.setHeader("Content-Type", TYPES[extname(file)] ?? "application/octet-stream");
    res.end(alternate?.(file) ?? readFileSync(file));
  });
  return new Promise((ok) => server.listen(port, () => ok(server)));
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const port = Number(process.argv[2] ?? 4173);
  await serve(port);
  console.log(`http://localhost:${port}/app/`);
}
