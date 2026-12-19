import { isAbsolute, resolve } from "node:path";

const NODE_EVAL = new Set(["-e", "-p", "--eval", "--print"]);

/**
 * プロセス起動引数（argv）から開く対象のプロジェクトフォルダ（または liminalia.json）のパスを抽出する（指定がなければ null）。
 * - パッケージ済みアプリ: `[実行ファイル, ...引数]`
 * - 開発起動（`electron <アプリフォルダ> ...`）: `[electron, ...フラグ, アプリフォルダ, ...引数]`（defaultApp: true のため先頭の非フラグ引数をアプリフォルダとしてスキップ）
 * `-` で始まる Chromium / Electron フラグは無視し、相対パスは起動時のカレントディレクトリ（cwd）基準で解決する。
 * なお `-e` / `-p` 等で実行バイナリが Node.js 評価モードとして呼ばれた場合はプロジェクト起動ではないため null を返す。
 */
export function projectArg(argv: readonly string[], o: { defaultApp: boolean; cwd: string }): string | null {
  let skipApp = o.defaultApp;
  for (const a of argv.slice(1)) {
    if (NODE_EVAL.has(a)) return null;
    if (a === "" || a.startsWith("-")) continue;
    if (skipApp) {
      skipApp = false;
      continue;
    }
    return isAbsolute(a) ? a : resolve(o.cwd, a);
  }
  return null;
}
