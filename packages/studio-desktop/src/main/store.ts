import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** userData 配下の小規模な設定 JSON を読み取る。ファイル未作成または破損時は undefined を返し、書き込み時は一時ファイル経由でアトミックに置換する。 */
export function readJsonFile(file: string): unknown {
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    // パースできない破損ファイルは未作成として扱い、呼び出し側のデフォルト値へフォールバックさせる
    return undefined;
  }
}

export function writeTextFile(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
  writeFileSync(tmp, text, { flag: "wx", mode: 0o600 });
  try {
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}
