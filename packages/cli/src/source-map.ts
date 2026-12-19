/**
 * Source Map v3 をデコードし、ミニファイ済みバンドル上の位置を元のソースファイル・行・列へ逆引きする（`lim crash` 用。外部パッケージを使わず VLQ mappings を直接解析する）。
 * 入出力の行・列番号はブラウザのスタックトレースに合わせて 1 始まりとする（Source Map 内部の 0 始まりインデックスから変換）。
 */

export interface SourceMap {
  sources: string[];
  names: string[];
  /** 生成コードの各行に対応するセグメント配列（`[生成列, 元ファイル index, 元行, 元列, 名前 index]`、すべて 0 始まり、生成列の昇順）。 */
  lines: number[][][];
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const DIGIT = new Map([...BASE64].map((c, i) => [c, i]));

/** 1 セグメント分の Base64 VLQ 文字列を整数配列にデコードする（不正な文字が含まれる場合は null）。 */
function decodeSegment(text: string): number[] | null {
  const out: number[] = [];
  let value = 0;
  let shift = 0;
  for (const c of text) {
    const d = DIGIT.get(c);
    if (d === undefined) return null;
    value += (d & 31) << shift;
    if (d & 32) {
      shift += 5;
      continue;
    }
    out.push(value & 1 ? -(value >>> 1) : value >>> 1);
    value = 0;
    shift = 0;
  }
  return out;
}

/** Source Map JSON をパースする（`sections` を持つ Index Map 形式は対象外。不正な形式は例外を投げる）。 */
export function parseSourceMap(json: string): SourceMap {
  const raw = JSON.parse(json) as { version?: number; sources?: unknown; names?: unknown; mappings?: unknown; sourceRoot?: unknown };
  if (typeof raw.mappings !== "string" || !Array.isArray(raw.sources)) throw new Error("ソースマップとして読めません（mappings と sources がありません）");
  const root = typeof raw.sourceRoot === "string" && raw.sourceRoot !== "" ? raw.sourceRoot.replace(/\/?$/, "/") : "";
  const sources = raw.sources.map((s) => `${root}${typeof s === "string" ? s : ""}`);
  const names = Array.isArray(raw.names) ? raw.names.map((n) => (typeof n === "string" ? n : "")) : [];
  const lines: number[][][] = [];
  let source = 0;
  let line = 0;
  let column = 0;
  let name = 0;
  for (const row of raw.mappings.split(";")) {
    const segments: number[][] = [];
    let generated = 0;
    for (const part of row.split(",")) {
      if (part === "") continue;
      const v = decodeSegment(part);
      if (!v || v.length === 0) continue;
      generated += v[0]!;
      if (v.length >= 4) {
        source += v[1]!;
        line += v[2]!;
        column += v[3]!;
        if (v.length >= 5) name += v[4]!;
        segments.push(v.length >= 5 ? [generated, source, line, column, name] : [generated, source, line, column]);
      }
    }
    segments.sort((a, b) => a[0]! - b[0]!);
    lines.push(segments);
  }
  return { sources, names, lines };
}

/** 復元された元ソース上の位置（行・列ともに 1 始まり）。 */
export interface OriginalPosition {
  source: string;
  line: number;
  column: number;
  name?: string;
}

/** バンドル上の位置（行・列ともに 1 始まり）から元ソース上の位置を返す（該当行にマッピングがない場合は null）。 */
export function originalPosition(map: SourceMap, line: number, column: number): OriginalPosition | null {
  const segments = map.lines[line - 1];
  if (!segments || segments.length === 0) return null;
  const col = column - 1;
  // 指定列以下で最も近いセグメントを選択する（すべてのセグメントが指定列より後ろなら行頭セグメントを使用）
  let found = segments[0]!;
  for (const s of segments) {
    if (s[0]! > col) break;
    found = s;
  }
  const source = map.sources[found[1]!];
  if (source === undefined) return null;
  const name = found[4] !== undefined ? map.names[found[4]] : undefined;
  return { source, line: found[2]! + 1, column: found[3]! + 1, ...(name ? { name } : {}) };
}
