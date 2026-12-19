// pnpm run studio:desktop [プロジェクトフォルダ]
// パッケージ化を行わず、リポジトリ上から直接デスクトップ版 Studio を開発起動する（dist/ をビルドしてから Electron で起動）。
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { buildDesktop, PACKAGE_DIR } from "./build.ts";
import { appEnv } from "./app-env.ts";

await buildDesktop({ dev: true });
const electron = createRequire(import.meta.url)("electron") as string;
// pnpm run はリポジトリルートをカレントにして実行されるため、引数の相対パスは元の実行ディレクトリ（INIT_CWD）基準で解決する
const cwd = process.env.INIT_CWD ?? process.cwd();
const args = process.argv.slice(2).map((a) => (a.startsWith("-") ? a : resolve(cwd, a)));
const child = spawn(electron, [PACKAGE_DIR, ...args], { stdio: "inherit", env: appEnv({ LIMINALIA_STUDIO_ECHO: "1" }) });
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal));
child.on("exit", (code) => process.exit(code ?? 0));
