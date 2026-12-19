// ビルド済みの VS Code 拡張機能を .vsix パッケージに固めるスクリプト（事前に build を実行しておくこと）。
// npm ワークスペース直下のままでは vsce がワークスペース依存を解決しようとして失敗し、スコープ付きパッケージ名（@）も使えないため、
// 配布対象ファイルのみを一時ディレクトリにステージングしたうえで vsce package を実行する。
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(root, "..", "..");
for (const f of ["dist/extension.cjs", "dist/server.mjs", "dist/THIRD-PARTY-NOTICES.txt"]) {
  if (!existsSync(join(root, f))) throw new Error(`${f} がありません。先に pnpm --filter @liminalia/vscode run build を動かしてください`);
}

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as Record<string, unknown> & { version: string };
const stage = mkdtempSync(join(tmpdir(), "liminalia-vsix-"));
try {
  cpSync(join(root, "dist/extension.cjs"), join(stage, "dist/extension.cjs"));
  cpSync(join(root, "dist/server.mjs"), join(stage, "dist/server.mjs"));
  // バンドル済みサードパーティ依存のライセンス一覧（build 時に scripts/third-party-notices.ts が生成）
  cpSync(join(root, "dist/THIRD-PARTY-NOTICES.txt"), join(stage, "THIRD-PARTY-NOTICES.txt"));
  cpSync(join(root, "syntaxes"), join(stage, "syntaxes"), { recursive: true });
  // liminalia.json、cast.json、翻訳ファイル（lang/*.json）用の JSON Schema（packages/project/scripts/config-schema.ts が型定義から生成）
  cpSync(join(root, "schemas"), join(stage, "schemas"), { recursive: true });
  cpSync(join(root, "language-configuration.json"), join(stage, "language-configuration.json"));
  cpSync(join(root, "README.md"), join(stage, "README.md"));
  // リポジトリルートの MIT LICENSE を同梱する
  cpSync(join(repo, "LICENSE"), join(stage, "LICENSE"));
  // ローカライズ文言（英語既定・日本語 .ja）とアイコン類（icon.png: Marketplace / Open VSX 用、file-icon.svg: エクスプローラーの .lim ファイル用）
  for (const f of ["package.nls.json", "package.nls.ja.json", "resources/icon.png", "resources/file-icon.svg"]) cpSync(join(root, f), join(stage, f));

  // 配布用の package.json を生成（依存パッケージは dist/ にバンドル済みのため dependencies は含めない）
  const { name: _name, private: _private, type: _type, scripts: _scripts, dependencies: _deps, devDependencies: _dev, ...rest } = pkg;
  writeFileSync(join(stage, "package.json"), JSON.stringify({ name: "liminalia", ...rest, files: ["dist/*.cjs", "dist/*.mjs", "syntaxes/**", "schemas/**", "language-configuration.json", "README.md", "LICENSE", "THIRD-PARTY-NOTICES.txt", "package.nls.json", "package.nls.ja.json", "resources/icon.png", "resources/file-icon.svg"] }, null, 2));

  const vsceDir = dirname(createRequire(import.meta.url).resolve("@vscode/vsce/package.json"));
  const out = join(root, `liminalia-${pkg.version}.vsix`);
  execFileSync(process.execPath, [join(vsceDir, "vsce"), "package", "--no-dependencies", "--out", out], { cwd: stage, stdio: "inherit" });
  console.log(`${out}（${Math.round(statSync(out).size / 1024)} KB）`);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
