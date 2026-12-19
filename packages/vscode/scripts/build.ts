// VS Code 拡張機能を esbuild で dist/ にバンドルするビルドスクリプト。
// 拡張機能クライアント（VS Code が require で読み込む）は CommonJS、言語サーバーはプラグインを動的 import() するため ESM で出力する。
// バンドルされた依存パッケージのライセンス表記は dist/THIRD-PARTY-NOTICES.txt に集約する（.vsix に同梱。third-party-notices.ts）。
import { rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { bundledPackages, renderNotices } from "./third-party-notices.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
rmSync(dist, { recursive: true, force: true });

const common = { bundle: true, platform: "node", target: "node20", sourcemap: true, logLevel: "info", legalComments: "none", metafile: true } as const;

const client = await build({
  ...common,
  entryPoints: [join(root, "src/extension.ts")],
  outfile: join(dist, "extension.cjs"),
  format: "cjs",
  external: ["vscode"],
});

const server = await build({
  ...common,
  entryPoints: [join(root, "src/server.ts")],
  outfile: join(dist, "server.mjs"),
  format: "esm",
  // バンドル対象の CommonJS パッケージ（vscode-languageserver）が内部で require を呼び出すため createRequire を注入する
  banner: { js: 'import { createRequire as __limCreateRequire } from "node:module"; const require = __limCreateRequire(import.meta.url);' },
});

// esbuild の metafile 内の入力パスは cwd からの相対パス
const inputs = [...Object.keys(client.metafile.inputs), ...Object.keys(server.metafile.inputs)];
const packages = bundledPackages(inputs, process.cwd());
writeFileSync(join(dist, "THIRD-PARTY-NOTICES.txt"), renderNotices(packages));
console.log(`dist/THIRD-PARTY-NOTICES.txt（${packages.length} 個: ${packages.map((p) => p.name).join("、")}）`);
