import { lstatSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { textFiles, type ChangedFile, type TaskRecord } from "@liminalia/agents";
import { hunks } from "@liminalia/editor/line-diff";
import { classifyLines, type LineInfo } from "@liminalia/editor/lines";
import { startLine } from "@liminalia/editor/play-from";
import type { AgentPlayResult } from "../protocol.ts";
import { DRAFT_MAP_BYTES, DRAFT_MAP_FILE_BYTES, DRAFT_MAP_FILES } from "./agent-map.ts";
import type { AgentsApi } from "./agents.ts";
import type { DraftCache } from "./draft-cache.ts";
import type { PlayFromStore } from "./play-from.ts";
import { isFileName, StudioError, type StudioWorkspace } from "./workspace.ts";

/**
 * AI 提案（作業コピー）の「ここからテストプレイ」（POST STUDIO_API/agents/play）。
 *
 * 指定行（target.line）や変更行を単純に直前ラベルへ戻すのではなく、その行または数行前の区切りの良い位置
 * （空行・コメント・背景切替・ラベル・分岐境界の直後、見つからなければ 2 ページ前と直前の演出コマンド）から
 * 開始する一時セーブデータを作業コピーのシナリオから構築し、PlayFromStore に登録して ID を返す。
 * プレイヤーは `?play=1&draft=<タスクID>&from=<登録ID>&start=<シーン>` で起動する。
 */

/** 区切り位置（空行・コメント・ラベル・背景切替・分岐境界）を遡って探す最大ページ数。 */
const LEAD_PAGES_BREAK = 3;
/** 区切りが見つからない場合に遡るフォールバックページ数。 */
const LEAD_PAGES_FALLBACK = 2;
/** 遡る最大行数（演出コマンドが連続していても対象箇所から離れすぎないようにする上限）。 */
const LEAD_LINES_MAX = 8;

/** 実行フローが分断されるため、遡り探索で越えてはならない境界行か判定する。 */
function isHardWall(info: LineInfo): boolean {
  if (info.inDefine) return true;
  if (info.kind === "label" || info.kind === "option" || info.kind === "script") return true;
  return info.kind === "flow" && info.name !== "set" && info.name !== "let";
}

/** 場面転換となるコマンド行か判定する（ここから開始すると転換演出も確認できる）。 */
function isSceneCommand(info: LineInfo): boolean {
  return info.kind === "command" && (info.name === "bg" || info.name === "scene-change");
}

/** 段落・区切りとして扱う行（空行またはコメント行）か判定する。 */
function isBreak(info: LineInfo): boolean {
  return info.kind === "blank" || info.kind === "comment";
}

/**
 * 目標行（1 始まり）に対して、実際にテストプレイを開始する行番号を決定する。
 * - マクロ定義（@define）内部は途中開始不可（null）
 * - ラベル行や @bg・@scene-change 行自体はそのままその行から開始する
 * - 同一フローブロック内で最大 LEAD_PAGES_BREAK ページ・LEAD_LINES_MAX 行まで遡り、
 *   空行・コメント・ラベル・分岐境界の直後、または @bg・@scene-change 行が見つかればそこから開始する
 * - 区切りが見つからなければ最大 LEAD_PAGES_FALLBACK ページ前（直前に付随する演出コマンドを含む）から開始する
 */
export function pickPlayStartLine(lines: readonly string[], speakers: readonly string[], targetLine: number, table = classifyLines(lines, speakers)): number | null {
  if (lines.length === 0) return null;
  const from = startLine(lines, speakers, targetLine, table);
  if (from === null) return null;
  let anchor = from;
  while (anchor < lines.length && (table[anchor - 1]?.kind === "blank" || table[anchor - 1]?.kind === "comment")) anchor++;
  const anchorInfo = table[anchor - 1];
  if (!anchorInfo || anchorInfo.inDefine) return null;
  if (anchorInfo.kind === "label" || isSceneCommand(anchorInfo)) return anchor;

  let candidate = anchor;
  let fallback = anchor;
  let pages = 0;
  let fallbackDone = false;

  for (let l = anchor - 1; l >= 1; l--) {
    const info = table[l - 1]!;
    if (isHardWall(info) || isBreak(info)) return candidate;
    if (isSceneCommand(info)) return l;
    if (anchor - l > LEAD_LINES_MAX) return fallback;
    if (info.kind === "say" || info.kind === "prose") {
      if (pages >= LEAD_PAGES_BREAK) return fallback;
      pages++;
      candidate = l;
      if (pages <= LEAD_PAGES_FALLBACK) fallback = l;
      else fallbackDone = true;
    } else {
      candidate = l;
      if (!fallbackDone) fallback = l;
    }
  }
  return candidate;
}

/** 依頼前のベースシナリオ上の行番号（1 始まり）を、提案シナリオ上の対応する行番号（1 始まり）へマッピングする。 */
export function mapLine(before: string, after: string, line: number): number {
  const a = before.split("\n");
  const b = after.split("\n");
  if (b.length === 0) return 1;
  if (before === after) return Math.max(1, Math.min(line, b.length));
  const idx = Math.max(0, Math.min(line - 1, a.length));
  let shift = 0;
  for (const h of hunks(a, b)) {
    if (idx < h.aStart) return Math.min(Math.max(1, idx + shift + 1), b.length);
    if (idx < h.aEnd || (h.aStart === h.aEnd && idx === h.aStart)) return Math.min(Math.max(1, h.bStart + 1), b.length);
    shift = h.bEnd - h.aEnd;
  }
  return Math.min(Math.max(1, idx + shift + 1), b.length);
}

/** 提案シナリオ内で最初に変更された行番号（1 始まり）を返す。range 指定時はその範囲にかかる最初の変更行、変更がなければ null。 */
export function firstChangedLine(before: string, after: string, range?: { from: number; to: number }): number | null {
  if (before === after) return null;
  const a = before.split("\n");
  const b = after.split("\n");
  if (b.length === 0) return null;
  for (const h of hunks(a, b)) {
    const line = Math.min(Math.max(1, h.bStart + 1), b.length);
    const end = Math.min(Math.max(line, h.bEnd), b.length);
    if (!range) return line;
    if (end >= range.from && line <= range.to) return Math.max(line, range.from);
  }
  return null;
}

/** シナリオ内の指定ラベルの行範囲（1 始まり、両端を含む。@define 内部は除外）を返す。見つからなければ null。 */
export function labelRange(lines: readonly string[], speakers: readonly string[], label: string): { from: number; to: number } | null {
  const table = classifyLines(lines, speakers);
  let from = -1;
  for (let i = 0; i < table.length; i++) {
    const info = table[i]!;
    if (info.kind !== "label" || info.inDefine) continue;
    if (from >= 0) return { from, to: i };
    if (info.name === label) from = i + 1;
  }
  return from >= 0 ? { from, to: lines.length } : null;
}

/** 指定行が属するシーン識別子（`ファイル#ラベル`、先頭ラベルより前なら `ファイル`）を返す。 */
export function sceneAt(file: string, lines: readonly string[], speakers: readonly string[], line: number, table = classifyLines(lines, speakers)): string {
  for (let l = Math.min(Math.max(line, 1), table.length); l >= 1; l--) {
    const info = table[l - 1]!;
    if (info.kind === "label" && info.name && !info.inDefine) return `${file}#${info.name}`;
  }
  return file;
}

/** 作業コピー内の通常の .lim ファイルを読み取る（シンボリックリンクやディレクトリ外は拒否し、存在しなければ null）。 */
function readRegularDraft(workcopyPath: string, scenario: string, file: string): string | null {
  if (!isFileName(file)) return null;
  const full = join(workcopyPath, scenario, `${file}.lim`);
  try {
    const st = lstatSync(full);
    if (!st.isFile() || st.size > DRAFT_MAP_FILE_BYTES) return null;
    return readFileSync(full, "utf8").replace(/\r\n?/g, "\n");
  } catch {
    // 作業コピー内に存在しない、または読み取れないファイルは null として扱う
    return null;
  }
}

export interface DraftPlayTarget {
  file: string;
  line: number;
}

/** タスク記録・変更一覧・明示指定から、テストプレイの起点とするファイルと行番号（提案シナリオ上の 1 始まり行）を決定する。 */
export function resolveDraftPlayTarget(o: {
  target?: TaskRecord["target"];
  changes: readonly ChangedFile[];
  scenario: string;
  speakers: readonly string[];
  base(file: string): string | null;
  draft(file: string): string | null;
  override?: { file?: string; line?: number };
}): DraftPlayTarget | null {
  const { target, changes, scenario, speakers, base, draft, override } = o;
  const pickChanged = (file: string, label?: string): number => {
    const after = draft(file);
    if (after === null) return 1;
    const lines = after.split("\n");
    const range = label ? labelRange(lines, speakers, label) : null;
    const before = base(file);
    if (before !== null) {
      const hit = firstChangedLine(before, after, range ?? undefined);
      if (hit !== null) return hit;
    }
    return range ? range.from : 1;
  };

  if (override?.file !== undefined) {
    const after = draft(override.file);
    if (after === null) return null;
    if (override.line !== undefined) {
      const len = Math.max(1, after.split("\n").length);
      return { file: override.file, line: Math.min(Math.max(1, override.line), len) };
    }
    return { file: override.file, line: pickChanged(override.file) };
  }

  if (target?.file && draft(target.file) !== null) {
    const after = draft(target.file)!;
    if (target.line !== undefined) {
      const before = base(target.file);
      const mapped = before !== null ? mapLine(before, after, target.line) : Math.min(Math.max(1, target.line), Math.max(1, after.split("\n").length));
      return { file: target.file, line: mapped };
    }
    return { file: target.file, line: pickChanged(target.file, target.label) };
  }

  const prefix = `${scenario}/`;
  for (const c of changes) {
    if (c.kind === "deleted" || !c.path.startsWith(prefix) || !c.path.endsWith(".lim")) continue;
    const name = c.path.slice(prefix.length, -4);
    if (!isFileName(name) || draft(name) === null) continue;
    return { file: name, line: pickChanged(name) };
  }
  return null;
}

/** 提案の作業コピーから「ここからテストプレイ」用の一時セーブデータを構築し、PlayFromStore に登録する。 */
export async function prepareAgentPlay(
  agents: AgentsApi,
  ws: StudioWorkspace,
  playFrom: PlayFromStore,
  body: { id?: unknown; file?: unknown; line?: unknown },
  signal?: AbortSignal,
  drafts?: DraftCache,
): Promise<AgentPlayResult> {
  if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
  if (typeof body.id !== "string" || !/^[\w-]{1,64}$/.test(body.id)) throw new StudioError(400, "id を送ってください");
  if (body.file !== undefined && (typeof body.file !== "string" || !isFileName(body.file))) throw new StudioError(400, "file は文字で送ってください");
  if (body.line !== undefined && (typeof body.line !== "number" || !Number.isInteger(body.line) || body.line < 1)) throw new StudioError(400, "line（1 から）を送ってください");

  const task = agents.manager().get(body.id);
  if (!task) throw new StudioError(404, "その仕事はありません");
  const w = agents.manager().workcopyForTask(task.id);
  if (!w) throw new StudioError(404, "作業コピーがありません");

  const reads = ws.assetListCacheEnabled && (task.status === "ready" || task.status === "adopted") ? drafts?.read(w, task.updated) : undefined;
  const key = JSON.stringify([ws.previewRevision, body.file, body.line]);
  if (reads?.play?.key === key && playFrom.get(reads.play.result.from)) return reads.play.result;

  const scenario = agents.scenario;
  const prefix = `${scenario}/`;
  const cache = new Map<string, string | null>();
  const draft = (name: string): string | null => {
    if (cache.has(name)) return cache.get(name)!;
    const text = readRegularDraft(w.path, scenario, name);
    cache.set(name, text);
    return text;
  };
  const base = (name: string): string | null => {
    const raw = w.base.get(`${prefix}${name}.lim`);
    return raw !== undefined ? raw.replace(/\r\n?/g, "\n") : null;
  };
  const speakers = ws.castFile.speakers;

  const resolved = resolveDraftPlayTarget({
    target: task.target,
    changes: task.changes,
    scenario,
    speakers,
    base,
    draft,
    ...(body.file !== undefined ? { override: { file: body.file, ...(body.line !== undefined ? { line: body.line } : {}) } } : {}),
  });
  if (!resolved) {
    if (body.file !== undefined) throw new StudioError(404, `${body.file}.lim がありません`);
    const entry = ws.project.config.entry;
    return { from: null, start: entry, file: entry.split("#")[0]!, line: null };
  }

  const text = draft(resolved.file)!;
  const lines = text.split("\n");
  const table = classifyLines(lines, speakers);
  const picked = pickPlayStartLine(lines, speakers, resolved.line, table);
  const start = sceneAt(resolved.file, lines, speakers, picked ?? resolved.line, table);

  if (picked === null) return { from: null, start, file: resolved.file, line: null };

  const changedFiles = new Set<string>();
  for (const c of task.changes) {
    if (!c.path.startsWith(prefix) || !c.path.endsWith(".lim")) continue;
    const name = c.path.slice(prefix.length, -4);
    if (isFileName(name)) changedFiles.add(name);
  }
  const allWorkcopyTexts = (): Map<string, string> => {
    const out = new Map<string, string>();
    let total = 0;
    for (const path of textFiles(w.path, undefined, scenario)) {
      if (!path.startsWith(prefix) || !path.endsWith(".lim")) continue;
      const name = path.slice(prefix.length, -4);
      if (!isFileName(name)) continue;
      const size = statSync(join(w.path, path)).size;
      total += size;
      if (out.size >= DRAFT_MAP_FILES || size > DRAFT_MAP_FILE_BYTES || total > DRAFT_MAP_BYTES) break;
      const content = draft(name);
      if (content !== null) out.set(name, content);
    }
    return out;
  };

  const play = await ws.workcopyPlayStart(resolved.file, picked, draft, changedFiles, allWorkcopyTexts, signal);
  if (!play) return { from: null, start, file: resolved.file, line: null };
  const from = playFrom.put({ save: play.save, file: resolved.file, line: play.line });
  const result = { from, start, file: resolved.file, line: play.line };
  if (reads) reads.play = { key, result };
  return result;
}
