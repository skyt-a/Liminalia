import { join } from "node:path";

/** 既存の動画ファイルを上書きしないよう連番付きの未使用出力パスを返す（分割録画の再開時は呼ばず、指定された出力先をそのまま使用する）。 */
export function unusedVideoOutput(folder: string, name: string, split: boolean, exists: (path: string) => boolean): string {
  const ext = split ? "" : ".mp4";
  const file = ext && !name.toLowerCase().endsWith(ext) ? `${name}${ext}` : name;
  const stem = ext ? file.slice(0, -ext.length) : file;
  let out = join(folder, file);
  for (let n = 2; exists(out); n++) out = join(folder, `${stem}-${n}${ext}`);
  return out;
}
