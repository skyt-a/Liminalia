// テスト用モック汎用 CLI エージェント。末尾のコマンドライン引数をプロンプトとして受け取り、scenario/start.lim に 1 行追記する。
import { appendFileSync } from "node:fs";
appendFileSync("scenario/start.lim", "\nCLI が足した行。\n");
console.log("指示の長さ", process.argv.at(-1).length);
