import { sceneMarkers } from "./scene-markers.ts";

/**
 * シナリオ執筆中に記述する演出のト書きメモ（`// @memo …` または `// @dir …`）。
 * ゲーム実行時は通常の `//` コメントとして無視され、Studio や VS Code 拡張から AI によるコマンド提案へ展開するマーカーとして使う。
 */

const MEMO_LINE_RE = /^([ \t]*)\/\/[ \t]*@(memo|dir)(?:(?=[ \t:：]|$)[ \t:：]*(.*?))?[ \t]*$/i;

export interface SceneRange {
  /** 1 始まりの開始行。 */
  from: number;
  /** 1 始まりの終了行（両端を含む）。 */
  to: number;
  /** シーンの見出し（`// @scene` または `# ラベル`）。最初の見出しより前は null。 */
  title: string | null;
}

export interface DirectionMemoBlock {
  /** 1 始まりの開始行。 */
  from: number;
  /** 1 始まりの終了行（両端を含む）。 */
  to: number;
  /** メモの本文（連続行は改行で結合）。 */
  text: string;
  /** もとのコメント行（改行で結合）。 */
  raw: string;
  /** このメモが属するシーンの範囲。 */
  scene: SceneRange;
  /** メモの直後にある最初の非空行（無ければ null）。 */
  nextLine: { line: number; text: string } | null;
}

/** その 1 行が `// @memo` または `// @dir` のト書きメモ行か。 */
export function isDirectionMemoLine(line: string): boolean {
  return MEMO_LINE_RE.test(line.replace(/\r$/, ""));
}

/** ト書きメモ行から本文を取り出す（ト書きメモ行でなければ null、本文が空なら ""）。 */
export function directionMemoBody(line: string): string | null {
  const m = MEMO_LINE_RE.exec(line.replace(/\r$/, ""));
  return m ? (m[3] ?? "").trim() : null;
}

/** 自由な文字列（複数行も可）を `// @memo …` のコメント行に整形する。 */
export function formatDirectionMemo(text: string, indent = ""): string {
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return `${indent}// @memo `;
  return normalized
    .split("\n")
    .map((l) => {
      const body = directionMemoBody(l) ?? l.trim();
      return body ? `${indent}// @memo ${body}` : `${indent}// @memo`;
    })
    .join("\n");
}

/** シナリオのシーン区切り（`// @scene` があれば優先し、無ければ `# ラベル` で区切る）。 */
export function sceneRanges(text: string): SceneRange[] {
  return rangesOf(text, text.replace(/\r\n?/g, "\n").split("\n"));
}

function rangesOf(text: string, lines: readonly string[]): SceneRange[] {
  const total = Math.max(1, lines.length);
  const markers = sceneMarkers(text);
  const heads: { line: number; title: string }[] =
    markers.length > 0
      ? markers.map((m) => ({ line: m.line, title: m.title }))
      : labelHeads(lines);
  if (heads.length === 0) return [{ from: 1, to: total, title: null }];
  const out: SceneRange[] = [];
  if (heads[0]!.line > 1) out.push({ from: 1, to: heads[0]!.line - 1, title: null });
  heads.forEach((h, i) => {
    const next = heads[i + 1];
    out.push({ from: h.line, to: next ? next.line - 1 : total, title: h.title });
  });
  return out;
}

function labelHeads(lines: readonly string[]): { line: number; title: string }[] {
  const out: { line: number; title: string }[] = [];
  let script = false;
  lines.forEach((raw, i) => {
    const line = raw.replace(/\r$/, "");
    if (/^\s*@script(?:\s|$)/.test(line)) {
      script = true;
      return;
    }
    if (script) {
      if (/^\s*@end\s*$/.test(line)) script = false;
      return;
    }
    const m = /^\s*#\s+([^\s#].*?)\s*$/.exec(line);
    if (m?.[1]) out.push({ line: i + 1, title: m[1].trim() });
  });
  return out;
}

/** 指定した行（1 始まり）が属するシーンの範囲を返す。 */
export function sceneSpanAt(text: string, line: number): SceneRange {
  const ranges = sceneRanges(text);
  const clamped = Math.max(1, line);
  return ranges.find((r) => r.from <= clamped && clamped <= r.to) ?? ranges[ranges.length - 1]!;
}

/**
 * シナリオ内のト書きメモ（連続する `// @memo` / `// @dir` 行のブロック）をすべて抽出する。
 * `@script … @end` 内は対象外とし、デフォルトでは本文が空の `// @memo` 行のみのブロックを除外する。
 */
export function parseDirectionMemos(text: string, options?: { includeEmpty?: boolean }): DirectionMemoBlock[] {
  if (!/@(?:memo|dir)/i.test(text)) return [];
  const includeEmpty = options?.includeEmpty === true;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const ranges = rangesOf(text, lines);
  let scene = 0;
  const out: DirectionMemoBlock[] = [];
  let script = false;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (/^\s*@script(?:\s|$)/.test(line)) {
      script = true;
      i++;
      continue;
    }
    if (script) {
      if (/^\s*@end\s*$/.test(line)) script = false;
      i++;
      continue;
    }
    const firstBody = directionMemoBody(line);
    if (firstBody === null) {
      i++;
      continue;
    }
    const start = i;
    const bodies: string[] = [firstBody];
    const raws: string[] = [line];
    i++;
    while (i < lines.length) {
      const nextBody = directionMemoBody(lines[i]!);
      if (nextBody === null) break;
      bodies.push(nextBody);
      raws.push(lines[i]!);
      i++;
    }
    const combined = bodies.filter((b) => b.length > 0).join("\n").trim();
    if (!includeEmpty && combined.length === 0) continue;
    const from = start + 1;
    const to = i;
    while (scene + 1 < ranges.length && from > ranges[scene]!.to) scene++;
    let nextLine: { line: number; text: string } | null = null;
    for (let k = i; k < lines.length; k++) {
      const candidate = lines[k]!;
      if (candidate.trim() === "") continue;
      nextLine = { line: k + 1, text: candidate };
      break;
    }
    out.push({
      from,
      to,
      text: combined,
      raw: raws.join("\n"),
      scene: ranges[scene]!,
      nextLine,
    });
  }
  return out;
}

/** 指定行（1 始まり）を含むト書きメモブロックを返す（該当なしの場合は null）。 */
export function directionMemoAt(text: string, line: number, options?: { includeEmpty?: boolean }): DirectionMemoBlock | null {
  return parseDirectionMemos(text, options).find((m) => m.from <= line && line <= m.to) ?? null;
}
