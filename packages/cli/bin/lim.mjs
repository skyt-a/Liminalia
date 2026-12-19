#!/usr/bin/env node
// lim CLI のエントリポイント。tsx を登録して TypeScript ソースを直接実行する。プロジェクト側に無い @liminalia/* などは hooks.mjs で CLI 側から解決する。
import { register } from "node:module";
import { register as registerTsx } from "tsx/esm/api";
registerTsx();
// 再解決の起点は src/ 配下にする（npm パッケージ版の CLI はエンジン各パッケージを src/node_modules/@liminalia/ に同梱するため。scripts/npm-pack-public.mjs の bundleCli 参照）
register("./hooks.mjs", import.meta.url, { data: { base: new URL("../src/main.ts", import.meta.url).href } });
await import("../src/main.ts");
