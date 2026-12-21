import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { providerStopReason, type ConsultSession } from "@liminalia/agents";
import { isSuggestion, type Diagnostic } from "@liminalia/lang";
import { ROUTINE_IGNORED_MAX, ROUTINE_RUNS_KEEP, type AiRoutine, type FindingKind, type RoutineFinding, type RoutineKind, type RoutineRun, type RoutinesState, type RunTrigger, type SkipReason } from "@liminalia/editor/routine-types";
import { AI_AUTO_GAP_MS } from "../../model/ai-routines.ts";
import { safeJson } from "../../model/lim-lines.ts";
import { StudioError } from "../workspace.ts";
import { writeAtomic } from "../versions.ts";

/**
 * 定期実行（docs/design/ai-mode.md 第 10 章 2）のジョブ実行と履歴永続化。
 * スケジュールタイマー自体は Studio クライアント側が持ち、サーバー側は実行リクエストの処理と重複実行の抑止のみを担当する
 * （開発サーバーは Studio 画面を閉じていても稼働し得るため、「Studio を開いている間だけ定期実行する」制約をクライアント側タイマーで担保する）。
 *
 * 実行項目: 構文チェック、全ルートテスト診断、未到達行検出、および AI シナリオ校閲（表記ゆれ・設定矛盾の検出）。
 * AI 校閲は読み取り専用（空ディレクトリ起動・シナリオ本文テキストのみ注入・ファイル読み書きおよびコマンド実行不可）。
 * 実行履歴は `.liminalia/routine-runs.json`（ローカル専用、`studio.json` の全量保存と競合しないよう別ファイル）に保存する。
 */

export const ROUTINE_RUNS_FILE = join(".liminalia", "routine-runs.json");

/** 同一ルーチンの連続起動を抑止するトリガー種別ごとの最小間隔（ミリ秒。リロードや複数タブでの重複発火を防止）。 */
const GAP: Record<RunTrigger, number> = { manual: 0, schedule: 5 * 60_000, save: 60_000, open: 10 * 60_000 };

/** 定期実行 1 回あたりの全体制限時間と AI 校閲フェーズの制限時間（ミリ秒）。 */
export interface RoutineLimits {
  total: number;
  ai: number;
  /** AI 校閲プロンプトに含めるシナリオ本文の最大文字数。 */
  prompt: number;
  /** 1 回の実行結果に保存する指摘の最大件数。 */
  findings: number;
}

export const LIMITS: RoutineLimits = { total: 20 * 60_000, ai: 5 * 60_000, prompt: 120_000, findings: 200 };

/** 構文チェック・全ルートテストから受け取る診断項目の最小構造。 */
export interface RoutineDiagnostic {
  file: string;
  line: number;
  severity: string;
  code: string;
  message: string;
  hint?: string;
}

/** 定期実行ランナーがプロジェクト検査・AI セッションを呼び出すためのホストインターフェース（テスト時はモックを注入）。 */
export interface RoutineHost {
  /** 登録済みの定期実行設定一覧を取得する（呼び出し時点の最新設定を返す）。 */
  routines(): AiRoutine[];
  canAutoReview(routine: AiRoutine, instructions: string): boolean;
  /** プロジェクト共通の AI 指示文を返す（未設定時は空文字）。 */
  instructions(): string;
  /** 全シナリオのファイル名と保存済み本文（LF 改行）を返す。 */
  scripts(): Promise<{ file: string; text: string }[]>;
  check(): Promise<RoutineDiagnostic[]>;
  coverage(signal: AbortSignal): Promise<{ diagnostics: RoutineDiagnostic[]; files: { file: string; unreached: number[] }[] }>;
  /** 機械抽出された表記ゆれ候補一覧（AI 校閲の補助ヒント用、1 行 1 件）を返す。 */
  variants(): Promise<string[]>;
  /** 読み取り専用の相談セッションを開始する（エージェント定義と選択オプションの検証を含む）。 */
  openConsult(agent: string, o: { instructions: string; options?: Record<string, string> }): Promise<ConsultSession>;
  now?(): number;
}

interface StoredAiCache {
  context: string;
  digest: string;
  blocks: string[];
  reviewed: string[];
  omitted: string[];
  byBlock: Record<string, RoutineFinding[]>;
}

interface Stored {
  runs: RoutineRun[];
  ignored: string[];
  last: Record<string, { at: string; trigger: RunTrigger }>;
  aiCache?: Record<string, StoredAiCache>;
}

const TRIGGERS: readonly RunTrigger[] = ["manual", "schedule", "save", "open"];
const KINDS: readonly FindingKind[] = ["error", "warning", "unreached", "contradiction", "variant"];
const RUN_KINDS: readonly RoutineKind[] = ["routeTest", "check", "unreached", "aiReview"];
/** 指摘種別の表示優先順（重要度の高い順）。 */
const ORDER: Record<FindingKind, number> = { error: 0, warning: 1, contradiction: 2, variant: 3, unreached: 4 };

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim().slice(0, max) : null);

/** 指摘の一意識別ハッシュを算出する（種別・ファイル・メッセージ・引用文から決定し、行移動しても同一指摘として追跡可能にする）。 */
export function findingId(kind: FindingKind, file: string | null, message: string, quote: string | undefined): string {
  return createHash("sha256").update(`${kind}\0${file ?? ""}\0${message}\0${quote ?? ""}`).digest("hex").slice(0, 16);
}

/** 保存ファイルまたは AI 応答から読み取った指摘オブジェクトを検証・正規化する（不正なら null）。 */
function cleanFinding(raw: unknown): RoutineFinding | null {
  if (!raw || typeof raw !== "object") return null;
  const f = raw as Record<string, unknown>;
  const kind = KINDS.find((k) => k === f.kind);
  const id = str(f.id, 64);
  const message = typeof f.message === "string" ? f.message.slice(0, 300) : null;
  if (!kind || !id || message === null) return null;
  const file = str(f.file, 200);
  const line = typeof f.line === "number" && Number.isInteger(f.line) && f.line >= 1 ? f.line : null;
  const more = typeof f.more === "number" && Number.isInteger(f.more) && f.more >= 0 ? Math.min(f.more, 99_999) : 0;
  const detail = str(f.detail, 400);
  const quote = str(f.quote, 200);
  return { id, kind, file, line, more, message, ...(detail ? { detail } : {}), ...(quote ? { quote } : {}) };
}

function strings(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === "string") : [];
}

/** 保存ファイルから読み取った実行結果レコードを検証・正規化する（不正なら null）。 */
function cleanRun(raw: unknown): RoutineRun | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = str(r.id, 64);
  const routine = str(r.routine, 64);
  const name = str(r.name, 200);
  const at = typeof r.at === "string" && !Number.isNaN(Date.parse(r.at)) ? r.at : null;
  const trigger = TRIGGERS.find((t) => t === r.trigger);
  const status = r.status === "ok" || r.status === "partial" || r.status === "failed" ? r.status : null;
  if (!id || !routine || !name || !at || !trigger || !status) return null;
  const ran = RUN_KINDS.filter((k) => Array.isArray(r.ran) && r.ran.includes(k));
  const skipped = (Array.isArray(r.skipped) ? r.skipped : []).flatMap((s: unknown) => {
    const v = s as { kind?: unknown; reason?: unknown } | null;
    const kind = RUN_KINDS.find((k) => k === v?.kind);
    const reason = (["approval", "agent", "failed", "unreadable"] as const).find((x) => x === v?.reason);
    return kind && reason ? [{ kind, reason }] : [];
  });
  const findings = (Array.isArray(r.findings) ? r.findings : []).map(cleanFinding).filter((f): f is RoutineFinding => f !== null);
  const error = str(r.error, 400);
  return { id, routine, name, at, ms: typeof r.ms === "number" && r.ms >= 0 ? Math.floor(r.ms) : 0, trigger, status, ...(Array.isArray(r.omitted) ? { omitted: strings(r.omitted) } : {}), ...(error ? { error } : {}), ran, skipped, findings };
}

/** 履歴ファイルを読み込む（未存在・破損・サイズ上限超過時は空データで初期化する）。 */
function readStored(path: string): Stored {
  const empty: Stored = { runs: [], ignored: [], last: {} };
  try {
    if (!existsSync(path) || statSync(path).size > 16 * 1024 * 1024) return empty;
    const raw = JSON.parse(readFileSync(path, "utf8")) as { runs?: unknown; ignored?: unknown; last?: unknown; aiCache?: unknown } | null;
    if (!raw || typeof raw !== "object") return empty;
    const runs = (Array.isArray(raw.runs) ? raw.runs : []).map(cleanRun).filter((r): r is RoutineRun => r !== null);
    const ignored = (Array.isArray(raw.ignored) ? raw.ignored : []).filter((x): x is string => typeof x === "string" && x.length <= 64).slice(-ROUTINE_IGNORED_MAX);
    const last: Stored["last"] = {};
    if (raw.last && typeof raw.last === "object" && !Array.isArray(raw.last))
      for (const [id, v] of Object.entries(raw.last)) {
        const at = (v as { at?: unknown } | null)?.at;
        const trigger = TRIGGERS.find((t) => t === (v as { trigger?: unknown } | null)?.trigger);
        if (typeof at === "string" && !Number.isNaN(Date.parse(at)) && trigger) last[id] = { at, trigger };
      }
    const aiCache: Record<string, StoredAiCache> = {};
    if (raw.aiCache && typeof raw.aiCache === "object" && !Array.isArray(raw.aiCache)) {
      for (const [id, v] of Object.entries(raw.aiCache)) {
        if (!/^[\w-]{1,64}$/.test(id) || !v || typeof v !== "object") continue;
        const { context, digest, blocks, reviewed, omitted, byBlock } = v as Partial<StoredAiCache>;
        // 旧形式には各範囲の結果が揃っていない。確認済みフラグだけを引き継がない。
        if (typeof context !== "string" || typeof digest !== "string" || !byBlock || typeof byBlock !== "object") continue;
        const valid: StoredAiCache["byBlock"] = {};
        for (const [hash, entries] of Object.entries(byBlock)) {
          if (!/^[a-f0-9]{32}$/.test(hash) || !Array.isArray(entries)) continue;
          valid[hash] = entries.map(cleanFinding).filter((f): f is RoutineFinding => f !== null);
        }
        aiCache[id] = { context, digest, blocks: strings(blocks), reviewed: strings(reviewed).filter((hash) => Object.hasOwn(valid, hash)), omitted: strings(omitted), byBlock: valid };
      }
    }
    return { runs, ignored, last, ...(Object.keys(aiCache).length > 0 ? { aiCache } : {}) };
  } catch {
    // 履歴ファイルが破損していても Studio を止めず空履歴から再開する
    return empty;
  }
}

/** AI シナリオ校閲セッションに渡すシステム前置き（読み取り専用・JSON 出力のみ）。 */
export const REVIEW_INSTRUCTIONS = [
  "あなたはビジュアルノベルのシナリオを読み直す校閲者です。読み取りだけで、ファイルは変えず、コマンドは動かしません。",
  "渡されたシナリオ（Liminalia の .lim。行頭の数字は行番号）を読み、次の二つだけを探します。",
  "- 矛盾の疑い（contradiction）: 時間、場所、人物の知っていること、持ち物、台詞のつながりが合わない所",
  "- 表記ゆれ（variant）: 同じものの呼び方、送り仮名、文末や口調の揺れ",
  "確かな指摘だけを、次の JSON だけで答えます（前後に説明の文を付けません）。見つからなければ findings を空の並びにします。",
  '{"findings":[{"kind":"contradiction","file":"start","line":69,"more":0,"message":"一文の指摘","detail":"根拠と、どの行と食い違うか"}]}',
  "- file は台本の名前（拡張子 .lim を除く）、line は指摘する行（その台本の行番号）、more は同じ指摘のほかの場所の数です。",
  "- message は 60 字まで、detail は 200 字まで。最大 20 件。",
].join("\n");

/** 行を途中で切らず、変更範囲と未確認範囲を優先する。 */
export function reviewPrompt(scripts: readonly { file: string; text: string }[], variants: readonly string[], budget: number, cached?: Pick<StoredAiCache, "blocks" | "reviewed">) {
  const previous = new Set(cached?.blocks);
  const reviewed = new Set(cached?.reviewed);
  const chunks = scripts.flatMap(({ file, text }) => {
    const rows = text.split("\n");
    const result = [];
    for (let first = 0; first < rows.length;) {
      const from = first + 1;
      let body = `### ${file}.lim`;
      do {
        const row = `\n${first + 1}: ${rows[first]}`;
        if (first >= from && body.length + row.length > Math.min(8000, budget)) break;
        body += row;
        first++;
      } while (first < rows.length);
      const hash = createHash("sha256").update(body).digest("hex").slice(0, 32);
      result.push({ file, from, to: first, body, hash, priority: !previous.has(hash) ? 0 : !reviewed.has(hash) ? 1 : 2 });
    }
    return result;
  });
  const blocks = chunks.map((c) => c.hash);
  const pending = chunks.some((c) => c.priority < 2 && c.body.length <= budget);
  const partial = chunks.reduce((sum, c) => sum + c.body.length + 2, -2) > budget;
  if (!pending || !partial) reviewed.clear();
  const selected = new Set<string>();
  let left = budget + 2;
  for (const c of [...chunks].sort((a, b) => a.priority - b.priority)) {
    if (reviewed.has(c.hash) || c.body.length + 2 > left) continue;
    selected.add(c.hash);
    left -= c.body.length + 2;
  }
  const included = chunks.filter((c) => selected.has(c.hash));
  const parts = included.map((c) => c.body);
  const files = [...new Set(included.map((c) => c.file))];
  const gaps: { file: string; from: number; to: number }[] = [];
  for (const c of chunks) {
    if (selected.has(c.hash)) continue;
    const last = gaps.at(-1);
    if (last && last.file === c.file && last.to + 1 === c.from) last.to = c.to;
    else gaps.push({ file: c.file, from: c.from, to: c.to });
  }
  const omitted = gaps.map((g) => `${g.file}.lim:${g.from}–${g.to}`);
  const covered = blocks.filter((key) => reviewed.has(key) || selected.has(key));
  const hint = variants.length > 0 ? `\n\n## 機械で拾った表記ゆれの候補（参考。確かなものだけ指摘してください）\n${variants.slice(0, 30).join("\n")}` : "";
  return { prompt: `次のシナリオを読み直して、矛盾の疑いと表記ゆれを JSON で答えてください。${hint}\n\n## シナリオ\n${parts.join("\n\n")}`, files, blocks, reviewed: covered, omitted, included, pending };
}

/** AI の JSON 応答から有効なファイル名・行番号範囲を持つ指摘のみを抽出・正規化する。 */
export function cleanAiFindings(answer: string, scripts: ReadonlyMap<string, readonly string[]>): RoutineFinding[] | null {
  const parsed = safeJson(answer) as { findings?: unknown } | unknown[] | null;
  const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === "object" && Array.isArray((parsed as { findings?: unknown }).findings) ? ((parsed as { findings: unknown[] }).findings as unknown[]) : null;
  if (!list) return null;
  const out: RoutineFinding[] = [];
  for (const item of list) {
    const v = item as Record<string, unknown> | null;
    if (!v || typeof v !== "object") continue;
    const kind = v.kind === "contradiction" || v.kind === "variant" ? v.kind : null;
    const file = typeof v.file === "string" ? v.file : null;
    const lines = file ? scripts.get(file) : undefined;
    const message = str(v.message, 120);
    if (!kind || !file || !lines || !message) continue;
    const line = typeof v.line === "number" && Number.isInteger(v.line) && v.line >= 1 && v.line <= lines.length ? v.line : null;
    if (line === null) continue;
    const more = typeof v.more === "number" && Number.isInteger(v.more) && v.more >= 0 ? Math.min(v.more, 999) : 0;
    const detail = str(v.detail, 300);
    const quote = str(lines[line - 1], 160) ?? undefined;
    out.push({ id: findingId(kind, file, message, quote), kind, file, line, more, message, ...(detail ? { detail } : {}), ...(quote ? { quote } : {}) });
    if (out.length >= 30) break;
  }
  return out;
}

export class RoutineRunner {
  private stored: Stored;
  private current: { routine: string; at: string } | null = null;
  private job: Promise<void> = Promise.resolve();
  private readonly abort = new AbortController();
  private readonly path: string;

  constructor(
    root: string,
    private readonly host: RoutineHost,
    private readonly limits: RoutineLimits = LIMITS,
  ) {
    this.path = join(root, ROUTINE_RUNS_FILE);
    this.stored = readStored(this.path);
  }

  /** クライアント表示用の定期実行状態（新しい順の履歴・無視リスト・実行中 ID）を返す。 */
  state(): RoutinesState {
    return { runs: [...this.stored.runs].sort((a, b) => b.at.localeCompare(a.at)), ignored: [...this.stored.ignored], last: { ...this.stored.last }, running: this.current ? { ...this.current } : null };
  }

  /**
   * 指定ルーチンの実行を非同期開始する（完了後に履歴へ追加）。
   * 開始しなかった場合は理由（`busy`: 他ルーチン実行中、`recent`: 最小間隔未満、`disabled`: 無効ルーチンの自動トリガー）を返し、未知の ID は 404 を投げる。
   */
  start(id: string, trigger: RunTrigger): { started: true } | { started: false; reason: "busy" | "recent" | "disabled" } {
    const routine = this.host.routines().find((r) => r.id === id);
    if (!routine) throw new StudioError(404, "その定期実行はありません");
    if (this.abort.signal.aborted) return { started: false, reason: "disabled" };
    if (this.current) return { started: false, reason: "busy" };
    if (trigger !== "manual" && !routine.enabled) return { started: false, reason: "disabled" };
    if (trigger !== "manual" && routine.run.length === 1 && routine.run[0] === "aiReview"
      && !this.host.canAutoReview(routine, this.host.instructions())) return { started: false, reason: "disabled" };
    const last = this.stored.last[id];
    const now = this.now();
    const minGap = trigger !== "manual" && routine.run.includes("aiReview") ? Math.max(GAP[trigger], AI_AUTO_GAP_MS) : GAP[trigger];
    if (last && now - Date.parse(last.at) < minGap) return { started: false, reason: "recent" };
    const at = new Date(now).toISOString();
    this.current = { routine: id, at };
    // 実行中に画面リロード等で同一トリガーが重複発火しないよう、開始時点で最終実行時刻を記録する
    this.stored.last[id] = { at, trigger };
    this.save();
    this.job = this.run(routine, trigger, now).then(
      (run) => this.finish(run),
      (e: unknown) => this.finish(this.failure(routine, trigger, now, e)),
    );
    return { started: true };
  }

  /** 実行中のジョブが完了するまで待機する（テストおよびサーバー終了処理用）。 */
  settled(): Promise<void> {
    return this.job;
  }

  /** 指摘 ID を無視リストへ追加または解除する（最大 `ROUTINE_IGNORED_MAX` 件まで保持）。 */
  ignore(finding: string, on: boolean): void {
    if (!/^[\w-]{1,64}$/.test(finding)) throw new StudioError(400, "finding を送ってください");
    const rest = this.stored.ignored.filter((x) => x !== finding);
    this.stored.ignored = (on ? [...rest, finding] : rest).slice(-ROUTINE_IGNORED_MAX);
    this.save();
  }

  /** 実行中のジョブを中断して完了を待機する（開発サーバー終了時）。 */
  async close(): Promise<void> {
    this.abort.abort();
    await this.job;
  }

  // ---- 内部実装 ----

  private now(): number {
    return this.host.now?.() ?? Date.now();
  }

  private save(): void {
    try {
      writeAtomic(this.path, `${JSON.stringify(this.stored)}\n`);
    } catch (e) {
      // 保存に失敗してもメモリ上の実行結果は画面から参照できるようにする
      console.error(e);
    }
  }

  private finish(run: RoutineRun): void {
    this.stored.runs = [run, ...this.stored.runs];
    // ルーチン ID ごとに最新の指定件数まで履歴を保持し、古いものを間引く
    const seen = new Map<string, number>();
    this.stored.runs = this.stored.runs.filter((r) => {
      const n = (seen.get(r.routine) ?? 0) + 1;
      seen.set(r.routine, n);
      return n <= ROUTINE_RUNS_KEEP;
    });
    this.current = null;
    this.save();
  }

  private failure(routine: AiRoutine, trigger: RunTrigger, started: number, e: unknown): RoutineRun {
    return { id: randomUUID().slice(0, 12), routine: routine.id, name: routine.name, at: new Date(started).toISOString(), ms: Math.max(0, this.now() - started), trigger, status: "failed", error: (e instanceof Error ? e.message : String(e)).slice(0, 400), ran: [], skipped: [], findings: [] };
  }

  /** ルーチンで有効化された検査項目を順次実行する（一部項目が失敗しても残りを続行し、失敗理由は `skipped` に記録）。 */
  private async run(routine: AiRoutine, trigger: RunTrigger, started: number): Promise<RoutineRun> {
    const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(this.limits.total)]);
    const scripts = await this.host.scripts();
    const lines = new Map(scripts.map((s) => [s.file, s.text.split("\n")] as const));
    const found: RoutineFinding[] = [];
    const ran: RoutineKind[] = [];
    const skipped: RoutineRun["skipped"] = [];
    let firstError = "";
    const skip = (kind: RoutineKind, reason: SkipReason, e?: unknown) => {
      skipped.push({ kind, reason });
      if (!firstError && e !== undefined) firstError = e instanceof Error ? e.message : String(e);
    };
    const diagnostics = (list: readonly RoutineDiagnostic[]) => {
      for (const d of list) {
        if (isSuggestion(d as Pick<Diagnostic, "code" | "severity">) || (d.severity !== "error" && d.severity !== "warning")) continue;
        const kind: FindingKind = d.severity === "error" ? "error" : "warning";
        const quote = str(lines.get(d.file)?.[d.line - 1], 160) ?? undefined;
        found.push({ id: findingId(kind, d.file, d.message, quote), kind, file: d.file, line: d.line, more: 0, message: d.message, ...(d.hint ? { detail: d.hint.slice(0, 400) } : {}), ...(quote ? { quote } : {}) });
      }
    };

    if (routine.run.includes("check")) {
      try {
        diagnostics(await this.host.check());
        ran.push("check");
      } catch (e) {
        skip("check", "failed", e);
      }
    }
    if (routine.run.includes("routeTest") || routine.run.includes("unreached")) {
      // 全ルートテスト診断と未到達行検出は単一のカバレッジ実行結果から両方取得する
      try {
        const cov = await this.host.coverage(signal);
        if (routine.run.includes("routeTest")) {
          diagnostics(cov.diagnostics);
          ran.push("routeTest");
        }
        if (routine.run.includes("unreached")) {
          for (const f of cov.files) {
            if (f.unreached.length === 0) continue;
            const line = f.unreached[0]!;
            const quote = str(lines.get(f.file)?.[line - 1], 160) ?? undefined;
            found.push({ id: findingId("unreached", f.file, "", quote), kind: "unreached", file: f.file, line, more: f.unreached.length - 1, message: "", ...(quote ? { quote } : {}) });
          }
          ran.push("unreached");
        }
      } catch (e) {
        for (const kind of ["routeTest", "unreached"] as const) if (routine.run.includes(kind)) skip(kind, "failed", e);
      }
    }
    let omitted: string[] | undefined;
    if (routine.run.includes("aiReview")) {
      const review = await this.review(routine, trigger, scripts, lines, signal);
      if (review.ok) {
        if (review.omitted.length) omitted = review.omitted;
        found.push(...review.findings);
        ran.push("aiReview");
      } else skip("aiReview", review.reason, review.error);
    }

    // 同一キーの重複指摘を統合し（修正案付きのものを優先）、重要度順にソートする
    const byKey = new Map<string, RoutineFinding>();
    for (const f of found) {
      const key = `${f.id}:${f.line}`;
      const prev = byKey.get(key);
      if (!prev || (!prev.detail && f.detail)) byKey.set(key, f);
    }
    const unique = [...byKey.values()].sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || (a.file ?? "").localeCompare(b.file ?? "") || (a.line ?? 0) - (b.line ?? 0));
    const status = ran.length === 0 ? "failed" : omitted || skipped.length > 0 ? "partial" : "ok";
    return { id: randomUUID().slice(0, 12), routine: routine.id, name: routine.name, at: new Date(started).toISOString(), ms: Math.max(0, this.now() - started), trigger, status, ...(omitted ? { omitted } : {}), ...(status === "failed" && firstError ? { error: firstError.slice(0, 400) } : {}), ran, skipped, findings: unique.slice(0, this.limits.findings) };
  }

  /** AI シナリオ校閲を実行する。自動トリガー時に前回実行からシナリオ本文・設定が変化していなければ AI 呼び出しを省略して前回結果を再利用する。 */
  private async review(
    routine: AiRoutine,
    trigger: RunTrigger,
    scripts: readonly { file: string; text: string }[],
    lines: ReadonlyMap<string, readonly string[]>,
    signal: AbortSignal,
  ): Promise<{ ok: true; omitted: string[]; findings: RoutineFinding[] } | { ok: false; reason: SkipReason; error?: unknown }> {
    if (!routine.agent) return { ok: false, reason: "agent" };
    const own = this.host.instructions().trim();
    const allowed = () => trigger === "manual" || this.host.canAutoReview(routine, own);
    if (!allowed()) return { ok: false, reason: "approval" };
    const instructions = own ? `${REVIEW_INSTRUCTIONS}\n\n## プロジェクトの指示（作者が決めたこのプロジェクトの決まり。最優先で守ってください）\n${own}` : REVIEW_INSTRUCTIONS;
    // 表記ゆれは原稿に従って変化する。担当や指示が変わったときは全範囲を再確認する。
    const variants = await this.host.variants().catch(() => [] as string[]);
    if (!allowed()) return { ok: false, reason: "approval" };
    const context = createHash("sha256")
      .update(JSON.stringify([routine.agent.id, Object.entries(routine.agent.options ?? {}).sort(), instructions, this.limits.prompt]))
      .digest("hex");
    const previous = this.stored.aiCache?.[routine.id];
    const cached = previous?.context === context ? previous : undefined;
    const batch = reviewPrompt(scripts, variants, this.limits.prompt, cached);
    const { prompt, blocks, reviewed, omitted, included } = batch;
    const digest = createHash("sha256").update(JSON.stringify([variants.slice(0, 30), blocks])).digest("hex");
    if (trigger !== "manual" && cached?.digest === digest && (!batch.pending || trigger !== "schedule")) {
      return { ok: true, findings: blocks.flatMap((hash) => cached.byBlock[hash] ?? []), omitted: cached.omitted };
    }
    if (!included.length) {
      if (this.stored.aiCache) delete this.stored.aiCache[routine.id];
      return { ok: true, findings: [], omitted };
    }
    let session: ConsultSession;
    try {
      if (!allowed()) return { ok: false, reason: "approval" };
      session = await this.host.openConsult(routine.agent.id, { instructions, ...(routine.agent.options ? { options: routine.agent.options } : {}) });
    } catch (e) {
      // エージェント未検出・CLI 専用・起動失敗・クールダウン中の場合
      return { ok: false, reason: "agent", error: e };
    }
    try {
      if (!allowed()) return { ok: false, reason: "approval" };
      const r = await session.ask(prompt, { expectJson: true, signal: AbortSignal.any([signal, AbortSignal.timeout(this.limits.ai)]) });
      if (r.reason !== "done") {
        const stop = r.error ? providerStopReason(r.error) : null;
        return { ok: false, reason: "failed", error: new Error(stop?.message ?? r.error ?? "AI の読み直しが終わりませんでした") };
      }
      const findings = cleanAiFindings(r.text, lines);
      if (!findings) {
        const stop = providerStopReason(r.text);
        if (stop) return { ok: false, reason: "failed", error: new Error(stop.message) };
        return { ok: false, reason: "unreadable" };
      }
      // ハッシュにはファイル名と元の行番号が含まれる。今回の回答が空でも、
      // 再確認した範囲だけを置き換え、未変更の範囲の指摘を保持する。
      const byBlock: StoredAiCache["byBlock"] = {};
      for (const hash of blocks) {
        const kept = cached?.byBlock[hash];
        if (kept) byBlock[hash] = kept;
      }
      for (const { hash, file, from, to } of included) {
        byBlock[hash] = findings.filter((f) => f.file === file && f.line !== null && from <= f.line && f.line <= to);
      }
      this.stored.aiCache = { ...this.stored.aiCache, [routine.id]: { context, digest, blocks, reviewed, omitted, byBlock } };
      return { ok: true, findings: blocks.flatMap((hash) => byBlock[hash] ?? []), omitted };
    } catch (e) {
      return { ok: false, reason: "failed", error: e };
    } finally {
      // セッションクローズ時のエラーは無視する
      await session.close().catch(() => undefined);
    }
  }
}
