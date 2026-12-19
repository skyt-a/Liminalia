export { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "./vfs.ts";

export function createReadStream(): never {
  throw new Error("このファイル読み込み機能はブラウザ版では使えません");
}

export function watch(): never {
  throw new Error("ブラウザ版では作業コピーを見張れません");
}
