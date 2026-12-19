import { PLAN_JOBS_MAX, PLAN_PARALLEL_DEFAULT, PLAN_PARALLEL_MAX, type PlanJob, type PlanScope } from "./agent-types.ts";

/**
 * 分割実行プラン（親エージェントによるサブタスク分割: docs/design/ai-mode.md 第 10 章 1）の UI・ファイル I/O 非依存ロジック。
 * 担当範囲（シナリオの特定シーンまたはファイル全体）の行範囲解決、重複検出、実行順序スケジューリング、親エージェント応答のパースを Studio と `@liminalia/agents` で共有する。
 */

/** シーンの行範囲（1 始まり・両端含む）。 */
export interface SceneRange {
  label: string;
  from: number;
  to: number;
}

/** シーン見出し行（`# ラベル`）にマッチする正規表現。 */
const HEADING = /^#\s*([^\s#]\S*)\s*$/;

/** シナリオテキストから全シーンの行範囲（見出し行から次の見出しの直前行まで）を抽出する。最初の見出しより前の行はどのシーンにも含めない。 */
export function sceneRanges(text: string): SceneRange[] {
  const lines = text.split("\n");
  const out: SceneRange[] = [];
  lines.forEach((line, i) => {
    const m = HEADING.exec(line);
    if (!m) return;
    const last = out.at(-1);
    if (last) last.to = i;
    out.push({ label: m[1]!, from: i + 1, to: lines.length });
  });
  return out;
}

/**
 * サブタスクの担当範囲（`PlanScope`）を 1 始まり・両端含む行範囲の配列に変換する（隣接するシーンは 1 区間に結合、ファイル全体指定なら全行）。
 * シナリオ内に存在しないシーン名が含まれる場合は担当範囲を確定できないため null を返す。
 */
export function scopeRanges(text: string, scope: PlanScope): [number, number][] | null {
  const total = text.split("\n").length;
  if (!scope.scenes || scope.scenes.length === 0) return [[1, total]];
  const all = sceneRanges(text);
  const out: [number, number][] = [];
  for (const label of scope.scenes) {
    const r = all.find((s) => s.label === label);
    if (!r) return null;
    out.push([r.from, r.to]);
  }
  out.sort((a, b) => a[0] - b[0]);
  // 連続しているシーン区間は 1 つの範囲に結合する
  const merged: [number, number][] = [];
  for (const r of out) {
    const last = merged.at(-1);
    if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}

/** 2 つの担当範囲が重複するか判定する（同一ファイルで、いずれかがファイル全体指定か、共通のシーンを含む場合）。 */
export function scopesOverlap(a: PlanScope, b: PlanScope): boolean {
  if (a.file !== b.file) return false;
  if (!a.scenes?.length || !b.scenes?.length) return true;
  return a.scenes.some((s) => b.scenes!.includes(s));
}

/** 担当範囲が重複しているサブタスクのインデックス組 `[i, j]`（`i < j`）を列挙する。 */
export function overlappingJobs(jobs: readonly Pick<PlanJob, "scope">[]): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < jobs.length; i++) for (let j = i + 1; j < jobs.length; j++) if (scopesOverlap(jobs[i]!.scope, jobs[j]!.scope)) out.push([i, j]);
  return out;
}

/** サブタスクの進行状態（対応する `TaskRecord` のステータスから導出し、未起動時は `"waiting"`）。 */
export type JobState = "waiting" | "running" | "ready" | "failed" | "cancelled" | "adopted";

/** 先行サブタスクが正常完了（確認待ち `"ready"` または反映済み `"adopted"`）しており、後続を開始できる状態か判定する。 */
const settledGood = (s: JobState) => s === "ready" || s === "adopted";

/**
 * 現時点で新たに開始可能なサブタスクのインデックス一覧を番号順で返す。
 * 待機中（`"waiting"`）のうち先行サブタスクがすべて正常完了しており、かつ同時実行数上限（`parallel`）に達するまで選択する（先行が失敗・中断したブロック済みサブタスクは除外）。
 */
export function nextJobs(jobs: readonly Pick<PlanJob, "after">[], states: readonly JobState[], parallel: number): number[] {
  let running = states.filter((s) => s === "running").length;
  const blocked = new Set(blockedJobs(jobs, states));
  const out: number[] = [];
  for (let i = 0; i < jobs.length && running < parallel; i++) {
    if (states[i] !== "waiting" || blocked.has(i)) continue;
    if ((jobs[i]!.after ?? []).every((a) => settledGood(states[a] ?? "waiting"))) {
      out.push(i);
      running++;
    }
  }
  return out;
}

/** 先行サブタスク（推移的な依存先を含む）が失敗またはキャンセルされたために開始不能となったサブタスクのインデックス一覧を返す。 */
export function blockedJobs(jobs: readonly Pick<PlanJob, "after">[], states: readonly JobState[]): number[] {
  const blocked = new Set<number>();
  // cleanJobs により after には自身のインデックスより小さい番号のみが入るため、昇順走査 1 回で推移的なブロック状態も判定できる
  jobs.forEach((job, i) => {
    if (states[i] !== "waiting") return;
    if ((job.after ?? []).some((a) => states[a] === "failed" || states[a] === "cancelled" || blocked.has(a))) blocked.add(i);
  });
  return [...blocked];
}

/** 同時実行数の指定値を許容範囲（`1` 〜 `PLAN_PARALLEL_MAX`）にクランプする（不正値の場合は `PLAN_PARALLEL_DEFAULT`）。 */
export const clampParallel = (n: unknown): number => (typeof n === "number" && Number.isFinite(n) ? Math.min(PLAN_PARALLEL_MAX, Math.max(1, Math.floor(n))) : PLAN_PARALLEL_DEFAULT);

const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim().slice(0, max) : null);

/**
 * 未検証のサブタスク配列（親エージェントの出力やクライアント入力）を検証・正規化する。
 * タイトル・プロンプト長を切り詰め、`after` は自身より小さい有効インデックスのみに絞り、件数を最大 `PLAN_JOBS_MAX` 件に制限する。
 * `known` でファイル名から実在シーン一覧を引き（存在しないファイルは null）、存在しないファイルを指すサブタスクは除外、
 * 存在しないシーン名は除去する（指定シーンがすべて無効になったサブタスクも除外）。`keepTasks: true` の場合は既存の `task` ID を引き継ぐ。
 * `dropped` には除外されたサブタスク件数を返す。
 */
export function cleanJobs(raw: unknown, known: (file: string) => readonly string[] | null, keepTasks = false): { jobs: PlanJob[]; dropped: number } {
  const list = Array.isArray(raw) ? raw : [];
  const jobs: PlanJob[] = [];
  /** 除外前の元インデックス → 採用後の新インデックスの対応表（`after` の依存番号の振り直し用）。 */
  const renumber = new Map<number, number>();
  list.slice(0, PLAN_JOBS_MAX).forEach((item: unknown, original) => {
    const j = item && typeof item === "object" ? (item as Record<string, unknown>) : null;
    const s = j?.scope && typeof j.scope === "object" ? (j.scope as Record<string, unknown>) : null;
    const file = text(s?.file, 200);
    const title = text(j?.title, 80);
    const prompt = text(j?.prompt, 2000);
    const labels = file ? known(file) : null;
    if (!j || !file || !title || !prompt || !labels) return;
    const asked = Array.isArray(s?.scenes) ? s.scenes.filter((x): x is string => typeof x === "string") : [];
    const scenes = [...new Set(asked.filter((x) => labels.includes(x)))].slice(0, 40);
    // シーン指定があるにもかかわらず実在するシーンが 1 つも残らなかった場合は、意図せずファイル全体担当になるのを防ぐため除外する
    if (asked.length > 0 && scenes.length === 0) return;
    const agent = j.agent && typeof j.agent === "object" ? (j.agent as Record<string, unknown>) : null;
    const agentId = text(agent?.id, 200);
    const options = agent?.options && typeof agent.options === "object" ? Object.fromEntries(Object.entries(agent.options as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string").slice(0, 20)) : null;
    const after = Array.isArray(j.after) ? [...new Set(j.after.filter((a): a is number => Number.isInteger(a) && (a as number) >= 0 && (a as number) < original))] : [];
    const kept = after.map((a) => renumber.get(a)).filter((a): a is number => a !== undefined);
    renumber.set(original, jobs.length);
    const task = keepTasks ? text(j.task, 64) : null;
    jobs.push({
      title,
      scope: { file, ...(scenes.length > 0 ? { scenes } : {}) },
      prompt,
      ...(agentId ? { agent: { id: agentId, ...(options && Object.keys(options).length > 0 ? { options } : {}) } } : {}),
      ...(kept.length > 0 ? { after: kept.sort((a, b) => a - b) } : {}),
      ...(task ? { task } : {}),
    });
  });
  return { jobs, dropped: Math.min(list.length, PLAN_JOBS_MAX) - jobs.length };
}

/** 親エージェントの応答テキストから JSON 部分（` ```json ` コードブロック、なければ最初の `{` から最後の `}` まで）を抽出してパースする。失敗時は null を返す。 */
export function planAnswerJson(answer: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(answer);
  const body = fenced ? fenced[1]! : answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1);
  try {
    return JSON.parse(body);
  } catch {
    // JSON としてパースできない応答はプラン不正として null を返す
    return null;
  }
}

/** 親エージェントの応答テキストをパース・検証し、正規化されたサブタスク一覧と共通ルール文字列を返す（形式不正または有効サブタスク 0 件の場合は null）。 */
export function parsePlanAnswer(answer: string, known: (file: string) => readonly string[] | null): { jobs: PlanJob[]; dropped: number; shared?: string } | null {
  const v = planAnswerJson(answer);
  if (!v || typeof v !== "object") return null;
  const r = cleanJobs((v as { jobs?: unknown }).jobs, known);
  const shared = text((v as { shared?: unknown }).shared, 2000);
  return r.jobs.length > 0 ? { ...r, ...(shared ? { shared } : {}) } : null;
}
