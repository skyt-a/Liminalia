import { dirname } from "node:path";

/** OS のファイルマネージャで指定ファイルを選択表示するためのコマンドと引数を返す（Linux は標準のファイル選択オプションがないため親ディレクトリを開く）。 */
export function revealFileCommand(platform: NodeJS.Platform, file: string): { cmd: string; args: string[] } {
  if (platform === "darwin") return { cmd: "open", args: ["-R", file] };
  if (platform === "win32") return { cmd: "explorer", args: [`/select,${file}`] };
  return { cmd: "xdg-open", args: [dirname(file)] };
}
