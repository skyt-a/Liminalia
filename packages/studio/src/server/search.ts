import { parse, type Script, type Statement } from "@liminalia/lang";
import { listPackScenarioFiles, readScenarioFile } from "@liminalia/project";
import type { SearchLine, SearchRequest, SearchResult } from "../protocol.ts";
import { bodyRanges, lineMatcher, SearchPatternError } from "../search.ts";
import { hashText, StudioError, type StudioWorkspace } from "./workspace.ts";

/** 検索結果として返却する最大マッチ行数（超過時は走査を打ち切り `truncated: true` を返す）。 */
export const SEARCH_LINE_LIMIT = 5000;
/** 重い正規表現検索を打ち切るタイムアウト時間（ミリ秒）。 */
const SEARCH_TIME_LIMIT = 3000;

/** ファイルパスが検索スコープ（単一ファイル名、末尾 `/` のフォルダプレフィックス、または未指定で全件）に含まれるか判定する。 */
export function inScope(file: string, scope: string | undefined): boolean {
  if (!scope) return true;
  return scope.endsWith("/") ? file.startsWith(scope) : file === scope;
}

/**
 * プロジェクト全文検索（POST /search）。シナリオディレクトリ配下の全 `.lim`（サブフォルダ含む）を、パース済み AST キャッシュを活用してサーバー内で走査する
 * （クライアントから個別ファイルをフェッチせず、スマホ版でも Service Worker 内で完結する）。マッチング処理は `../search.ts` を使用。
 * 本文限定（`body`）検索時は AST から台詞・地の文の行を特定し、行内の本文範囲（`bodyRanges`）のみを対象とする。
 * `scope` で対象ファイル/フォルダ、`speaker` で特定話者の台詞行に絞り込める。エディタで開いている未保存テキスト（`req.open`）があればディスク内容の代わりにそちらを検索する。
 * `req.packs` 有効時は本体シナリオに加えて `packs/<パック>/scenario` 配下のシナリオも検索対象に含める（パック側の `cast.json` 話者も合算し、非 UTF-8 ファイルはスキップ）。
 */
export function searchProject(ws: StudioWorkspace, req: SearchRequest): SearchResult {
  let match;
  try {
    match = lineMatcher(req);
  } catch (e) {
    if (e instanceof SearchPatternError) throw new StudioError(400, `正規表現として読めません: ${e.message}`);
    throw e;
  }
  const out: SearchResult = { files: [], count: 0, truncated: false };
  if (!match) return out;
  const started = Date.now();
  let found = 0;
  /** 単一シナリオファイルを検索する（件数上限またはタイムアウトで打ち切った場合は `false` を返す）。 */
  const searchFile = (file: string, text: string, hash: string, read: () => Script, pack?: string): boolean => {
    const rows = text.split("\n");
    const script = req.body || req.speaker ? read() : null;
    const body = req.body ? bodyStarts(script!.body, rows) : null;
    const said = req.speaker ? speakerLines(script!.body, req.speaker) : null;
    const lines: SearchLine[] = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      if (said && !said.has(i + 1)) continue;
      const from = body?.get(i + 1);
      if (body && from === undefined) continue;
      let spans = match(row);
      // 本文範囲（bodyRanges）の計算は行全体で 1 件以上マッチした行に対してのみ実行して高速化する
      if (from !== undefined && spans.length > 0) {
        const ranges = bodyRanges(row, from);
        spans = spans.filter((s) => ranges.some(([a, b]) => a <= s.at && s.at + s.length <= b));
      }
      if (spans.length > 0) {
        lines.push({ line: i + 1, text: row, spans });
        out.count += spans.length;
        found++;
      }
      if (found >= SEARCH_LINE_LIMIT || ((i & 255) === 0 && Date.now() - started > SEARCH_TIME_LIMIT)) {
        out.truncated = true;
        break;
      }
    }
    if (lines.length > 0) out.files.push({ file, hash, lines, ...(pack ? { pack } : {}) });
    return !out.truncated;
  };
  for (const file of ws.files()) {
    if (!inScope(file, req.scope)) continue;
    const open = req.open?.file === file ? req.open.text : null;
    const loaded = open === null ? ws.script(file) : null;
    const text = open ?? loaded!.text;
    const hash = loaded ? loaded.hash : hashText(open!);
    if (!searchFile(file, text, hash, () => (loaded ? loaded.script : parse(open!, file, { speakers: ws.castFile.speakers })))) return out;
  }
  if (!req.packs) return out;
  for (const f of listPackScenarioFiles(ws.project.root)) {
    if (!inScope(f.place, req.scope)) continue;
    const { text, encoding } = readScenarioFile(f.path);
    if (encoding) continue;
    const speakers = [...new Set([...ws.castFile.speakers, ...f.speakers])];
    if (!searchFile(f.place, text, hashText(text), () => parse(text, f.name, { speakers }), f.pack)) return out;
  }
  return out;
}

/** 指定話者の台詞行番号セットを抽出する（`@if` 分岐や `@define` マクロ内部も含む）。 */
function speakerLines(statements: readonly Statement[], speaker: string): Set<number> {
  const out = new Set<number>();
  const visit = (list: readonly Statement[]) => {
    for (const s of list) {
      if (s.kind === "say" && s.speaker === speaker) out.add(s.line);
      else if (s.kind === "if") for (const b of s.branches) visit(b.body);
      else if (s.kind === "define") visit(s.body);
    }
  };
  visit(statements);
  return out;
}

/** 台詞・地の文の行番号（`@if`・`@define` 内を含む）→ 行内の本文開始オフセット（台詞行では話者名の直後）のマップを構築する。 */
function bodyStarts(statements: readonly Statement[], rows: readonly string[]): Map<number, number> {
  const out = new Map<number, number>();
  const visit = (list: readonly Statement[]) => {
    for (const s of list) {
      if (s.kind === "say" || s.kind === "prose") {
        const indent = /^[ \t]*/.exec(rows[s.line - 1] ?? "")![0].length;
        out.set(s.line, indent + (s.kind === "say" ? s.speaker.length : 0));
      } else if (s.kind === "if") for (const b of s.branches) visit(b.body);
      else if (s.kind === "define") visit(s.body);
    }
  };
  visit(statements);
  return out;
}
