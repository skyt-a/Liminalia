import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/** スマホ権限と Undo の検査で、入口と分割先の全ルートを同じ範囲で調べる。 */
const server = resolve(import.meta.dirname, "../src/server");
const routes = resolve(server, "routes");
export const serverSource = [
  resolve(server, "index.ts"),
  ...readdirSync(routes, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".ts"))
    .sort()
    .map((name) => resolve(routes, name)),
].map((file) => readFileSync(file, "utf8")).join("\n");
