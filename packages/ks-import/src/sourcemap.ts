import { createHash } from "node:crypto";
import type { LineOrigin } from "./convert.ts";

/**
 * インポート時の行対応ソースマップ（import-sourcemap.json）の型定義とシリアライザ。
 * 出力された .lim の各行が変換元 .ks のどのファイル・行番号に由来するかを記録し、lim backport が .lim 上の編集箇所を元の .ks に反映する際に使用する。
 *
 * - files のキーは出力先シナリオディレクトリからの .lim 相対パス。
 * - lines[i] は .lim の i+1 行目の由来情報。空行や自動挿入された @use など対応する .ks 行がない場合は null。
 * - LineOrigin の from / to は .ks 側の行番号範囲（1 始まり・両端含む）、tags はコンパイル済み IR 上のコマンドインデックス（地の文では省略）。
 */
export interface ImportSourceMap {
  version: 1;
  files: Record<string, SourceMapFile>;
}

export interface SourceMapFile {
  /** インポート元の .ks ファイルパス（data/scenario からの相対パス）。共通マクロ集約ファイルなど 1 対 1 の元ファイルがない場合は null。 */
  source: string | null;
  /** インポート元 .ks ファイルの SHA-256 ハッシュ。バックポート時に基準スナップショット作成時点から未変更か検証するために使用する。 */
  sourceHash: string | null;
  /** インポート直後に生成された .lim ファイルの SHA-256 ハッシュ。 */
  limHash: string;
  lines: (LineOrigin | null)[];
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** ソースマップを JSON 文字列に整形する。Git の行単位 diff が見やすいよう lines 配列の各要素は 1 行ずつ出力する。 */
export function formatSourceMap(map: ImportSourceMap): string {
  const files = Object.entries(map.files).map(([name, f]) => {
    const head = `    ${JSON.stringify(name)}: {\n      "source": ${JSON.stringify(f.source)},\n      "sourceHash": ${JSON.stringify(f.sourceHash)},\n      "limHash": ${JSON.stringify(f.limHash)},\n`;
    const lines = f.lines.length === 0 ? `      "lines": []` : `      "lines": [\n${f.lines.map((l) => `        ${JSON.stringify(l)}`).join(",\n")}\n      ]`;
    return `${head}${lines}\n    }`;
  });
  return `{\n  "version": ${map.version},\n  "files": {\n${files.join(",\n")}\n  }\n}\n`;
}

export function parseSourceMap(text: string): ImportSourceMap {
  const map = JSON.parse(text) as ImportSourceMap;
  if (map.version !== 1 || typeof map.files !== "object") throw new Error("対応表の形が違います（version 1 の import-sourcemap.json ではありません）");
  return map;
}
