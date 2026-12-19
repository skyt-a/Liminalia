import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { extractFile } from "@electron/asar";
import { decryptBuffer, keyFromServiceWorker } from "./encrypt.ts";

/**
 * ビルド成果物（ブラウザ版・デスクトップ版の出力ディレクトリや、隣接する zip / dmg / インストーラー等の配布ファイル）のビルド情報を読み取るユーティリティ。
 * lim publish、lim update-manifest、lim patch が、テスト用ビルド（lim build --feedback）を誤って本番公開しないよう検証するために使用する。
 */

/** ビルド成果物内の project/build.json に記録されるメタデータ（build.ts が出力）。 */
export interface BuiltInfo {
  id?: string;
  version?: string;
  variant?: string;
  /** フィードバック機能を組み込んだテスト用ビルド（lim build --feedback）かどうか。 */
  feedback?: boolean;
  date?: string;
}

/** ビルド履歴（build-history.jsonl）の 1 レコード（build.ts の BuildRecord のうち判定に必要なフィールド）。 */
interface HistoryLine {
  date?: string;
  feedback?: boolean;
  outputs?: string[];
}

/** 出力先ルート直下に保存されるビルド履歴ファイル名。 */
const HISTORY = "build-history.jsonl";

/** バッファを（必要に応じて復号して）BuiltInfo としてパースする。復号失敗や不正な JSON の場合は null を返す。 */
function parse(data: Buffer, key: Buffer | null): BuiltInfo | null {
  try {
    const text = (key ? decryptBuffer(data, key) : data).toString("utf8");
    const json = JSON.parse(text) as unknown;
    return json && typeof json === "object" && !Array.isArray(json) ? (json as BuiltInfo) : null;
  } catch {
    // 暗号化キーが取得できない場合や破損データは読み取り不可とし、履歴ファイルでの判定にフォールバックする
    return null;
  }
}

/** 出力ディレクトリ内の build.json を読み取る（ブラウザ版の project/、またはデスクトップ版の app.asar / resources/app 配下の web/project/）。 */
function readFromFolder(folder: string): BuiltInfo | null {
  const browser = join(folder, "project", "build.json");
  if (existsSync(browser)) return parse(readFileSync(browser), keyFromServiceWorker(folder));
  const found: { asar?: string; web?: string } = {};
  const visit = (dir: string, depth: number) => {
    if (depth > 6 || found.asar || found.web) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      // 読み取り権限のないディレクトリなどはスキップする
      return;
    }
    for (const e of entries) {
      if (e.name === "app.asar" && e.isFile()) found.asar = join(dir, e.name);
      else if (e.name === "web" && e.isDirectory() && existsSync(join(dir, e.name, "project", "build.json")) && existsSync(join(dir, "game.json"))) found.web = join(dir, e.name);
    }
    for (const e of entries) if (e.isDirectory() && !e.isSymbolicLink() && !e.name.endsWith(".framework") && e.name !== "web") visit(join(dir, e.name), depth + 1);
  };
  visit(folder, 0);
  if (found.asar) {
    const key = gameKey(() => extractFile(found.asar!, "game.json"));
    try {
      return parse(extractFile(found.asar, "web/project/build.json"), key);
    } catch {
      // build.json が含まれない旧バージョンのビルド成果物
      return null;
    }
  }
  if (found.web) return parse(readFileSync(join(found.web, "project", "build.json")), gameKey(() => readFileSync(join(dirname(found.web!), "game.json"))));
  return null;
}

/** デスクトップ版の game.json から暗号化キー（build.encrypt）を取得する。 */
function gameKey(read: () => Buffer): Buffer | null {
  try {
    const game = JSON.parse(read().toString("utf8")) as { encrypt?: string };
    return game.encrypt ? Buffer.from(game.encrypt, "base64") : null;
  } catch {
    // game.json を読み取れない場合は非暗号化ビルドとして扱う
    return null;
  }
}

/**
 * 指定パス（ビルド出力ディレクトリまたは配布用アーカイブファイル）に対応する build.json の情報を取得する。
 * ファイルが指定された場合は、拡張子を除いた同名ディレクトリ（ブラウザ版 zip 等）または親ディレクトリ（デスクトップ版のタイムスタンプ付きディレクトリ等）を探す。
 * ファイルから直接読み取れない場合は、出力先ルートのビルド履歴（build-history.jsonl）から該当パスを出力した最新のレコードを参照する。
 */
export function builtInfo(path: string, out?: string): BuiltInfo | null {
  const abs = resolve(path);
  let info: BuiltInfo | null = null;
  if (existsSync(abs)) {
    if (statSync(abs).isDirectory()) info = readFromFolder(abs);
    else {
      const bare = abs.replace(/\.(zip|tar\.gz|dmg)$/i, "");
      info = bare !== abs && existsSync(bare) && statSync(bare).isDirectory() ? readFromFolder(bare) : readFromFolder(dirname(abs));
    }
  }
  if (info || !out) return info;
  return fromHistory(abs, resolve(out));
}

/** ビルド履歴ファイルから、指定パス（またはその親出力）を生成した最新のビルド情報を検索する。 */
function fromHistory(path: string, out: string): BuiltInfo | null {
  const file = join(out, HISTORY);
  if (!existsSync(file)) return null;
  const rel = relative(out, path).split(sep).join("/");
  if (rel.startsWith("..")) return null;
  let hit: BuiltInfo | null = null;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let r: HistoryLine;
    try {
      r = JSON.parse(line) as HistoryLine;
    } catch {
      // パースできない破損行はスキップして残りの履歴を読む
      continue;
    }
    if ((r.outputs ?? []).some((o) => o === rel || rel.startsWith(`${o}/`) || o.startsWith(`${rel}/`))) hit = { ...(r.feedback ? { feedback: true } : {}), ...(r.date ? { date: r.date } : {}) };
  }
  return hit;
}

/** 指定パスがテスト用ビルド（lim build --feedback）の成果物かどうかを判定する。 */
export function isTestBuild(path: string, out?: string): boolean {
  return builtInfo(path, out)?.feedback === true;
}

/** テスト用ビルドを公開・配布しようとした際のエラーメッセージを生成する（--allow-test で許可可能）。 */
export function testBuildProblem(shown: string): string {
  return `${shown} はテスト版の書き出しです（lim build --feedback。フィードバック機能が入っています）。製品を上げるなら --feedback を付けずに書き出し直し、テスト版を上げるなら --allow-test を付けます`;
}
