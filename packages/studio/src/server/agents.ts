import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, relative, sep } from "node:path";
import { ACP_REGISTRY_URL, AgentGuard, agentInstructionsPreview, agentProbe, buildCatalog, cleanAgentEnv, findOnPath, startConsult, workFile, workcopyAssets, localAgent, openWorkcopy, registryAgents, TaskManager, type AgentDefinition, type AgentOption, type AdoptWriter, type CatalogEntry, type ChangedFile, type ConsultSession, type GateResult, type LoginState, type TaskRecord } from "@liminalia/agents";
import { LocalAiAccess } from "./ai-local.ts";
import { replaceFile } from "./versions.ts";
import { AdoptUndoStore, type AdoptUndoFile, type AdoptUndoHost } from "./agent-adopt-undo.ts";
import { adoptedAssetRewrite } from "./agent-assets.ts";
import { ASSET_LIMIT } from "./data-store.ts";
import { AgentAttachmentStore } from "./agent-attachments.ts";
import { checkPlanContinuity } from "./plan/continuity.ts";
import { consultInstructions } from "./consult/prompt.ts";
import type { Project } from "@liminalia/project";
import { containedPath } from "@liminalia/project/contained-path";
import { trashScenario } from "./manage.ts";
import { APPROVAL_OPTION_ID } from "@liminalia/editor/agent-types";
import type { StudioAgents } from "../server-plugin.ts";
import { safeJson } from "../model/lim-lines.ts";
import { consultSettings } from "../model/ai-settings.ts";
import { consultProject } from "./consult/project.ts";
import { ConsultService, type ConsultPick } from "./consult/service.ts";
import { DEFAULT_COVERAGE_RUNS } from "@liminalia/runtime";
import { RoutineRunner } from "./routines/runner.ts";
import { PlaytestRunner } from "./playtest/runner.ts";
import { textReport } from "./stats.ts";
import { readStudioState } from "./studio-state.ts";
import { characterBrief, workspaceCharacterSource } from "./character/ask.ts";
import { characterTaskInstructions } from "./character/prompt.ts";
import { CHARACTER_UNREACHABLE } from "./consult-request.ts";
import { referenceInfo } from "./reference-info.ts";
import type { PausedAgent, ReferenceInfo } from "../protocol.ts";
import { hashText, isFileName, StudioError, type StudioWorkspace } from "./workspace.ts";

/**
 * Studio の AI 連携エンドポイント基盤（GET・POST STUDIO_API/agents/…）。Studio のオリジンからのみ利用可能（ゲームプレビュー側のオリジンは
 * packages/cli の origin-split.ts で遮断される）。タスク実行管理は `@liminalia/agents` の TaskManager が担う。
 *
 * 保存先や lim CLI の起動方法は開発サーバー起動元から環境変数で渡される:
 * - LIMINALIA_AGENT_STORE: タスク履歴と作業コピーの保存先（プロジェクト外。未指定時は `~/.liminalia/agents/<プロジェクトパスのハッシュ>`）
 * - LIMINALIA_LIM: lim 実行コマンド定義 JSON（`{ command, args, env }`。`lim gate` と `lim mcp` で使用）
 * - LIMINALIA_AGENT_PATH: エージェント探索用 PATH（デスクトップ版アプリはログインシェルの PATH を渡す）
 * - LIMINALIA_AGENTS_OFF=1: AI 機能を無効化する（制限モードで開いたプロジェクトなど）
 * ユーザーが追加登録したローカルエージェントは `<保存先>/../agents.json`（`{ agents: [{ name, protocol: "acp"|"cli", command, args }] }`）に保存される。
 */

/**
 * 相談セッション開始オプション。mcp は相談中にも許可する読み取り系 MCP サーバー定義（script は依存なしの .mjs 絶対パス、args は引数、tools は許可ツール名）。
 * lim を起動できない環境では渡さない（セッションの tools が false になる）。
 */
export interface ConsultOpen {
  /** 開始前に待ち行列で中止・タイムアウトした相談は送らない。 */
  signal?: AbortSignal;
  instructions: string;
  options?: Record<string, string>;
  mcp?: { name: string; script: string; args: string[]; tools: readonly string[] };
}

/** スマホ中継経由ではモデル選択と推論強度のみを公開し、エージェント固有の動作モード変更は PC 専用とする。 */
export const phoneModelOption = (o: AgentOption): boolean => o.id !== APPROVAL_OPTION_ID && (o.category === "model" || o.category === "model_config");

interface LimLaunch {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

function limLaunch(): LimLaunch | null {
  const raw = process.env.LIMINALIA_LIM;
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as LimLaunch;
    return typeof v.command === "string" && Array.isArray(v.args) ? v : null;
  } catch {
    // パースできない場合は lim CLI を起動できない環境として扱う
    return null;
  }
}

export function agentStore(root: string): string {
  return process.env.LIMINALIA_AGENT_STORE || join(homedir(), ".liminalia", "agents", createHash("sha256").update(root).digest("hex").slice(0, 16));
}

/** 作業コピー内で変更されたシナリオの行番号マップを抽出する（反映時の到達可能性チェック対象）。 */
function changedLines(workcopy: string, changes: readonly ChangedFile[], scenario: string, base: Map<string, string>): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const c of changes) {
    if (c.kind === "deleted" || !c.path.startsWith(`${scenario}/`) || !c.path.endsWith(".lim")) continue;
    const name = c.path.slice(scenario.length + 1, -4);
    const before = new Set((base.get(c.path) ?? "").split("\n"));
    const lines = readFileSync(join(workcopy, c.path), "utf8").split("\n");
    const at: number[] = [];
    lines.forEach((l, i) => {
      if (l.trim() !== "" && !before.has(l)) at.push(i + 1);
    });
    if (at.length > 0) out.set(name, at.slice(0, 400));
  }
  return out;
}

/**
 * 指定されたオプション値のうち、エージェントが公開している有効な候補値のみを抽出する（options と画面表示名 labels）。
 * 他オプションの選択値に依存して候補が変わる項目（モデルに応じて変わる Codex の推論深度など）は、依存元を先に確定させてから検証する
 * （未指定時はエージェント側のデフォルト値を使用）。入力オブジェクトのキー順には依存しない。
 */
export function pickOptions(known: readonly AgentOption[], wanted: unknown): { options: Record<string, string>; labels: string[] } {
  const options: Record<string, string> = {};
  const labels: string[] = [];
  if (!wanted || typeof wanted !== "object") return { options, labels };
  const asked = wanted as Record<string, unknown>;
  for (const o of [...known.filter((x) => !x.dependsOn), ...known.filter((x) => x.dependsOn)]) {
    const v = asked[o.id];
    if (typeof v !== "string" || v === "") continue;
    const dep = o.dependsOn ? (options[o.dependsOn.option] ?? known.find((x) => x.id === o.dependsOn!.option)?.current ?? "") : "";
    const choice = (o.dependsOn ? (o.dependsOn.choices[dep] ?? o.choices) : o.choices).find((c) => c.value === v);
    if (choice) {
      options[o.id] = v;
      labels.push(choice.name);
    }
  }
  return { options, labels };
}

/**
 * 部分反映で選択された差分ハンク指定（ファイルパス → ハンク添字配列、`@liminalia/agents` の adopt 用）を検証する（未指定時は undefined）。
 * 0 以上の整数添字のみを残す（範囲外の添字は adopt 側で無視される）。
 */
export function adoptPicks(raw: unknown): Record<string, number[]> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new StudioError(400, "picks をファイルごとのまとまりの番号の並びで送ってください");
  const out: Record<string, number[]> = {};
  for (const [path, ids] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(ids)) throw new StudioError(400, "picks をファイルごとのまとまりの番号の並びで送ってください");
    out[path] = [...new Set(ids.filter((n): n is number => Number.isInteger(n) && n >= 0))];
  }
  return out;
}

export interface AgentsApi {
  readonly access: LocalAiAccess;
  enabled: boolean;
  reason?: string;
  /** シナリオディレクトリのパス（プロジェクトルートからの相対、/ 区切り）。 */
  scenario: string;
  catalog(refresh?: boolean): Promise<CatalogEntry[]>;
  knownCatalog(): CatalogEntry[];
  readonly registryLoaded: boolean;
  manager(): TaskManager;
  /** 変更反映の前に StudioWorkspace を初期化・取得する（シナリオを Studio の履歴付き書き込み経路で保存するため）。 */
  ready(): Promise<void>;
  definition(id: string): Promise<AgentDefinition | null>;
  /** エージェントが公開している設定オプション一覧を取得する（モデル・思考深度・動作モードなど。非対応なら空配列）。 */
  options(id: string, refresh?: boolean): Promise<AgentOption[]>;
  /** 設定オプション一覧とログイン状態を取得する（`@liminalia/agents` の agentProbe。未検出エージェントはオプション空・unknown）。 */
  probe(id: string, refresh?: boolean): Promise<{ options: AgentOption[]; login: LoginState }>;
  pausedAgents(): PausedAgent[];
  resumeAgent(id: string, revision: string): boolean;
  /** AI に渡されるシステム前置きの全文を返す（consult は相談用、task は依頼用。依頼用の作業コピーパスはダミー文字列）。 */
  preface(kind: "consult" | "task"): string;
  pair(id: string, path: string): { base: string | null; mine: string | null; theirs: string | null; taken?: string };
  /** 作業コピー内の提案シナリオ（`scenario/<file>.lim`）を読み取る（存在しなければ null）。 */
  draftScenario(id: string, file: string): string | null;
  addLocal(raw: unknown): AgentDefinition;
  /** ローカルコマンドとして追加登録されたエージェントを削除する（ユーザー追加分のみ削除可能。該当なしなら false）。 */
  removeLocal(id: string): boolean;
  /** 参照資料（プロジェクトルートからの相対パス）の種別とサイズ情報を返す。 */
  referenceInfo(paths: readonly string[]): ReferenceInfo[];
  /**
   * リクエストされたエージェント指定（ID 文字列または `{ id, options }`）からエージェント定義と検証済みオプション値を解決する（未検出時は 400）。
   * except に含まれるオプション ID は除外する（相談モードは読み取り専用のため承認レベル設定を除外する）。
   */
  resolvePicks(raw: readonly unknown[], except?: readonly string[], remote?: boolean): Promise<ConsultPick[]>;
  /** 相談セッションを開始する（エージェント定義の確認と選択オプションの検証を含む。プラグインの `ctx.agents.consult` と同等）。 */
  openConsult(id: string, o: ConsultOpen): Promise<ConsultSession>;
  /** AI 相談サービスを取得する（読み取り専用リクエスト。履歴は依頼と同じ TaskManager に記録される）。 */
  consult(): ConsultService;
  /** 定期実行ランナーを取得する（スケジューラ自体はクライアント側が持ち、AI レビューは相談セッションを直接使って依頼履歴を汚さない）。 */
  routines(): RoutineRunner;
  /** AI テストプレイランナーを取得する（AI 読者がプレイ順に読み進める実行・記録管理。相談セッションを直接使い依頼履歴は作らない）。 */
  playtests(): PlaytestRunner;
  /** サーバープラグイン向けの `ctx.agents` インターフェースを返す。 */
  forPlugins(): StudioAgents;
  /** 反映の「元に戻す」用スナップショットストア（`.liminalia/adopt-undo`、./agent-adopt-undo.ts）。 */
  adoptUndo: AdoptUndoStore;
  /** プロジェクト外の添付ファイル用一時ストア（`<agentStore>/attachments`、./agent-attachments.ts）。 */
  attachments: AgentAttachmentStore;
  /**
   * 反映処理中のファイル書き込み記録を開始する。戻り値の停止関数を呼ぶと記録を終了し、その間に書き込まれた各ファイルの変更前後の内容を返す。
   * 反映処理は非同期待機を挟まず同期的に書き込むため、開始から停止までの間に別の反映処理の書き込みが混ざることはない。
   */
  recordAdoptWrites(): () => AdoptUndoFile[];
  /** 反映のロールバック時に使うプロジェクト書き込みアダプタを返す（シナリオは反映時と同じく Studio の履歴付き書き込みを通す。ready 完了後に使用）。 */
  undoWriter(): Pick<AdoptUndoHost, "read" | "write" | "remove">;
  close(): Promise<void>;
}

export function agentsApi(project: Project, workspace: () => Promise<StudioWorkspace>, announce: (task: TaskRecord) => void): AgentsApi {
  // スマホ版（Service Worker 内の仮想サーバー）では子プロセスを起動できないため AI エージェント機能を無効化する
  const mobile = typeof process === "undefined" || typeof process.versions?.node !== "string";
  const off = mobile || process.env.LIMINALIA_AGENTS_OFF === "1" || project.restricted === true;
  const lim = limLaunch();
  const store = agentStore(project.root);
  const access = new LocalAiAccess(project.root, store);
  const localFile = join(store, "..", "agents.json");
  const path = process.env.LIMINALIA_AGENT_PATH || process.env.PATH || "";
  const env = cleanAgentEnv({ ...process.env, PATH: path });
  const guard = new AgentGuard({ cooldownDir: process.env.LIMINALIA_AGENT_COOLDOWNS || join(store, "..", "cooldowns") });
  let registry: AgentDefinition[] | null = null;
  let fetchingRegistry: Promise<void> | undefined;
  let manager: TaskManager | null = null;
  let storageTimer: ReturnType<typeof setTimeout> | undefined;
  let storageClosed = false;
  const scheduleStorage = (delay: number) => {
    if (storageClosed) return;
    clearTimeout(storageTimer);
    storageTimer = setTimeout(() => {
      storageTimer = undefined;
      void manager?.storage("auto").catch((error) => console.warn("Studio: 作業コピーの整理を中断しました", error)).finally(() => {
        if (!storageTimer) scheduleStorage(3600_000);
      });
    }, delay);
    storageTimer.unref();
  };
  let consult: ConsultService | null = null;
  let routineRunner: RoutineRunner | null = null;
  let playtestRunner: PlaytestRunner | null = null;
  /** 未ログイン・無応答のエージェントを画面開閉のたびに繰り返し起動しないためのネガティブキャッシュ保持時間（ミリ秒）。 */
  const PROBE_RETRY_TTL_MS = 60_000;
  /** 異なるエージェントへの同時プローブ上限数（大量プロセスの一斉起動を防ぎつつ、複数選択時は並列に確認する）。 */
  const PROBE_CONCURRENCY = 3;
  /** オプションとログイン状態のキャッシュエントリ（成功時は永続保持、未ログイン・無応答時は短時間保持し、refresh=true で即時再取得）。 */
  type ProbeResult = { options: AgentOption[]; login: LoginState };
  const optionCache = new Map<string, { result: ProbeResult; expiresAt: number }>();
  const pendingProbes = new Map<string, Promise<ProbeResult>>();
  let activeProbes = 0;
  const probeWaiters: (() => void)[] = [];
  const withProbeSlot = async <T>(fn: () => Promise<T>): Promise<T> => {
    if (activeProbes >= PROBE_CONCURRENCY) {
      await new Promise<void>((resolve) => probeWaiters.push(resolve));
    }
    activeProbes++;
    try {
      return await fn();
    } finally {
      activeProbes--;
      probeWaiters.shift()?.();
    }
  };
  /** プロジェクト共通の AI 指示文を返す（タスク依頼に添付するのはローカル設定 aiInstructionsInTasks が有効な場合のみ）。 */
  const taskInstructions = (): string => {
    const state = readStudioState(project);
    return state.aiInstructionsInTasks === true ? (state.aiInstructions ?? "") : "";
  };
  /** オプション一覧取得（プローブ）専用にエージェントを起動する空ディレクトリ（プロジェクト外）。 */
  const emptyDir = join(store, "..", "probe");
  mkdirSync(emptyDir, { recursive: true });
  const scenarioRel = relativeTo(project.root, project.paths.scenario);

  const readLocal = (): AgentDefinition[] => {
    try {
      const v = JSON.parse(readFileSync(localFile, "utf8")) as { agents?: unknown[] };
      return (v.agents ?? []).map(localAgent).filter((a): a is AgentDefinition => a !== null);
    } catch {
      // 追加登録ファイルが存在しない、または読み取れない場合
      return [];
    }
  };

  const agentEnv = (workcopy: string) => ({
    LIMINALIA_AGENT_PLUGINS: JSON.stringify(project.plugins.slice(1)),
    LIMINALIA_AGENT_WORKCOPY: workcopy,
    LIMINALIA_MCP_ROOTS: "",
  });
  const runLim = (args: string[], workcopy: string): Promise<string> =>
    new Promise((resolve, reject) => {
      if (!lim) return reject(new Error("lim を動かせません（LIMINALIA_LIM がありません）"));
      execFile(lim.command, [...lim.args, ...args], { env: { ...process.env, ...lim.env, ...agentEnv(workcopy) }, maxBuffer: 32 * 1024 * 1024, timeout: 10 * 60_000 }, (e, stdout, stderr) => {
        const out = String(stdout).trim().split("\n").at(-1) ?? "";
        // lim gate はゲート不合格時に終了コード 1 で JSON レポートを標準出力へ出す
        if (out.startsWith("{")) return resolve(out);
        reject(new Error(String(stderr || e?.message || "lim が失敗しました").slice(0, 2000)));
      });
    });

  /** 反映時のファイル書き込み処理。シナリオは StudioWorkspace 経由で書き込み（変更履歴の保存と開いているクライアントへの通知を行う）、削除はゴミ箱へ移動、その他のファイルは直接書き込む。 */
  let ws: StudioWorkspace | null = null;
  const scenarioFile = (p: string) => (p.startsWith(`${scenarioRel}/`) && p.endsWith(".lim") ? p.slice(scenarioRel.length + 1, -4) : null);
  const readNow = (p: string): string | null => {
    const full = workFile(project.root, p);
    return existsSync(full) ? readFileSync(full, "utf8") : null;
  };
  /** ファイルを書き込む（シナリオは StudioWorkspace 経由、その他は直接書き込み）。 */
  const writeNow = (p: string, text: string, current = readNow(p)): void => {
    const f = scenarioFile(p);
    if (f && ws) {
      // 直前に読み取った内容（3-way マージの現在値）のハッシュを条件に書き込み、競合していれば書き込まない
      const r = ws.write(f, text, current === null ? null : hashText(current), false);
      if (!r.ok) throw new Error(`${p} を書けませんでした`);
      return;
    }
    const full = workFile(project.root, p);
    if (current !== null) {
      /** 反映中のファイル変更記録バッファ（非記録時は null）。同一ファイルが複数回書き込まれた場合は初回の before と最終の after を保持する。 */
      const fs = process.getBuiltinModule("node:fs");
      fs.accessSync(full, fs.constants.W_OK);
    }
    if (replaceFile(full, text, current) !== undefined) throw new Error(`${p} は反映中に変更されたため上書きしませんでした`);
  };
  // 書き込み後の内容は引数文字列ではなく実ディスクから読み直す（後でロールバックする際の現在値比較と一致させるため）
  let recording: AdoptUndoFile[] | null = null;
  const recorded = (p: string, before: string | null): void => {
    if (!recording) return;
    // シナリオ削除はゴミ箱へ移動する（後から復元可能）
    const after = readNow(p);
    const had = recording.find((f) => f.path === p);
    if (had) had.after = after;
    else recording.push({ path: p, before, after });
  };
  const writer: AdoptWriter = {
    read: readNow,
    write: (p, text, before = readNow(p)) => {
      writeNow(p, text, before);
      recorded(p, before);
    },
    remove: (p, before = readNow(p)) => {
      const f = scenarioFile(p);
      if (f && ws) {
        if (readNow(p) !== before) throw new Error(`${p} は反映中に変更されたため削除しませんでした`);
        // レジストリ取得に失敗した場合は直前のキャッシュとローカル登録エージェントのみを使用する
        trashScenario(ws, f);
        recorded(p, before);
        return;
      }
      throw new Error(`${p} は反映で消せません（台本のほかは消しません）`);
    },
  };
  const adoptUndo = new AdoptUndoStore(project.root);
  const attachments = new AgentAttachmentStore(store);

  return {
    access,
    enabled: !off,
    scenario: scenarioRel,
    ...(off ? { reason: mobile ? "mobile" : project.restricted ? "restricted" : "off" } : {}),
    knownCatalog() {
      return buildCatalog({ path, local: readLocal(), registry: registry ?? [] });
    },
    get registryLoaded() { return registry !== null; },
    async catalog(refresh = false) {
      if (refresh || registry === null || fetchingRegistry) {
        fetchingRegistry ??= (async () => {
          try {
            const r = await fetch(ACP_REGISTRY_URL, { signal: AbortSignal.timeout(8000) });
            if (r.ok) registry = registryAgents(await r.json());
          } catch {
            // 相談履歴が削除されたら保持中の会話セッションを閉じ、関連する Undo スナップショットも削除する
          } finally {
            registry ??= [];
            fetchingRegistry = undefined;
          }
        })();
        await fetchingRegistry;
      }
      return this.knownCatalog();
    },
    manager() {
      if (off) throw new Error("この作品では AI に任せる機能を使えません（制限付きで開いています）");
      if (manager) return manager;
      manager = new TaskManager({
        root: project.root,
        title: String(project.config.title ?? ""),
        store,
        env,
        guard,
        assets: relativeTo(project.root, project.paths.assets),
        assetLimit: ASSET_LIMIT,
        scenario: scenarioRel,
        ...(lim ? { mcp: (w: string, profile?: "scenario" | "full") => ({ name: "liminalia", command: lim.command, args: [...lim.args, "mcp", "--root", w], env: { ...lim.env, ...agentEnv(w), ...(profile ? { LIMINALIA_MCP_PROFILE: profile } : {}) } }) } : {}),
        checkPlan: async (base, merged, jobs) => checkPlanContinuity(await workspace(), scenarioRel, base, merged, jobs),
        gate: async (w, changes) => {
          const wc = openWorkcopy(w);
          const lines = changedLines(w, changes, scenarioRel, wc?.base ?? new Map());
          const changed = [...lines].map(([f, ls]) => `${f}:${ls.join(",")}`).join(";");
          return JSON.parse(await runLim(["gate", w, ...(changed ? ["--added", changed] : []), "--before", project.root], w)) as GateResult;
        },
        writer,
        rewrite: (workcopy) => ws ? adoptedAssetRewrite({ ws, workcopy, scenario: scenarioRel }) : undefined,
        changed: (task) => {
          announce(task);
          if (task.workcopy && ["ready", "adopted", "failed", "cancelled"].includes(task.status)) scheduleStorage(65_000);
        },
        // エージェント別の自動承認ルール（.liminalia/studio.json。承認要求のたびに参照するため設定変更が即時反映される）
        continuing: (task) => adoptUndo.forget(task.id),
        removed: (task) => {
          consult?.forget(task);
          adoptUndo.forget(task.id);
        },
        // タスク依頼の前置きに添付するプロジェクト共通指示（次回エージェント起動時から反映）
        approvalRules: (agentId) => (readStudioState(project).aiApprovalRules ?? []).filter((r) => r.agent === agentId),
        // キャラクターなりきり依頼用の前置き構築（キャラクター定義・メモ・台詞例・指定範囲までの物語履歴）
        projectInstructions: taskInstructions,
        // ACP レジストリ経由のエージェント（npx・uvx で起動）は PATH 上にランナーが存在する場合のみ有効とする
        characterInstructions: async (ask, signal) => {
          const src = workspaceCharacterSource(await workspace(), () => readStudioState(project).castNotes ?? {});
          const brief = await characterBrief(src, ask, ask.name, signal);
          if (!brief) throw new Error(CHARACTER_UNREACHABLE);
          return characterTaskInstructions(brief);
        },
      });
      scheduleStorage(30_000);
      return manager;
    },
    async ready() {
      ws = await workspace();
    },
    async definition(id) {
      const known = this.knownCatalog().find(x => x.id === id);
      const c = known ?? (registry === null ? (await this.catalog()).find(x => x.id === id) : undefined);
      if (!c) return null;
      if (c.found) return { ...c, command: c.found };
      // オプション定義が静的なプロトコルは CLI プロセスを起動しない。動的プローブ時はスロット待機後も実行直前にレート制限を再確認する
      if (c.protocol === "acp" && c.source === "registry") {
        const runner = findOnPath(c.command, path);
        return runner ? { ...c, command: runner } : null;
      }
      return null;
    },
    pausedAgents() {
      if (off) return [];
      return this.knownCatalog().flatMap(({ id, name }) => {
        const pause = guard.pauseOf(id);
        return pause ? [{ id, name, ...pause }] : [];
      });
    },
    resumeAgent(id, revision) {
      if (off || !this.knownCatalog().some((agent) => agent.id === id) || !guard.resume(id, revision)) return false;
      optionCache.delete(id);
      return true;
    },
    async options(id, refresh = false) {
      return (await this.probe(id, refresh)).options;
    },
    async probe(id, refresh = false) {
      const pending = pendingProbes.get(id);
      if (pending) return pending;
      if (refresh) guard.refreshLogin(id);
      const cached = optionCache.get(id);
      const blocked = guard.cooldownOf(id);
      if (cached && (blocked || (!refresh && Date.now() < cached.expiresAt))) return cached.result;
      const unknown: ProbeResult = { options: [], login: "unknown" };
      if (blocked || off) return unknown;

      const probe = async (): Promise<ProbeResult> => {
        const def = await this.definition(id);
        if (!def) return unknown;
        const query = async () => {
          const p = await agentProbe(def, env, emptyDir);
          for (const error of p.errors ?? []) guard.recordError(id, error);
          if (p.login === "required") guard.recordError(id, "Authentication required");
          return p;
        };
        // 再確認が連打された場合も実行中の同一プローブ Promise に合流させる
        const p = def.protocol === "claude" || def.protocol === "cli" ? await query()
          : await withProbeSlot(() => guard.run(id, query));
        const result = { options: p.options, login: p.login };
        const expiresAt = !p.reached || p.login === "required" || guard.cooldownOf(id) ? Date.now() + PROBE_RETRY_TTL_MS : Infinity;
        optionCache.set(id, { result, expiresAt });
        return result;
      };
      // 選択された複数エージェントを並列に解決する（直列に待つとオプション取得用のエージェント起動時間が加算されるため）
      const request = probe().catch((e: unknown) => {
        if (guard.cooldownOf(id)) return cached?.result ?? unknown;
        throw e;
      }).finally(() => pendingProbes.delete(id));
      pendingProbes.set(id, request);
      return request;
    },
    preface(kind) {
      if (kind === "consult") return consultInstructions(readStudioState(project).aiInstructions ?? "");
      return agentInstructionsPreview({ title: String(project.config.title ?? ""), assets: workcopyAssets(relativeTo(project.root, project.paths.assets)), mcp: !!lim, projectInstructions: taskInstructions() });
    },
    pair(id, p) {
      if (p.includes("\0") || p.split("/").some((x) => x === ".." || x === "") || /^[\\/]|^[A-Za-z]:/.test(p)) throw new Error("path が作品の中を指していません");
      return this.manager().pair(id, p);
    },
    draftScenario(id, file) {
      if (off || !/^[\w-]{1,64}$/.test(id) || !isFileName(file)) return null;
      const w = this.manager().workcopyPath(id);
      if (!w) return null;
      const p = join(w, scenarioRel, `${file}.lim`);
      if (!containedPath(w, p) || !statSync(p, { throwIfNoEntry: false })?.isFile()) return null;
      return readFileSync(p, "utf8");
    },
    async resolvePicks(raw, except = [], remote = false) {
      // エージェント ID 文字列のみ、または `{ id, options }`（オプション指定あり）を受け付ける
      return Promise.all(
        raw.map(async (pick): Promise<ConsultPick> => {
          // オプションが 1 つも指定されていなければ候補一覧との照合が不要なため、プローブ用のエージェント起動を省略する
          const p = pick && typeof pick === "object" ? (pick as { id?: unknown; options?: unknown }) : null;
          const id = typeof pick === "string" ? pick : typeof p?.id === "string" ? p.id : null;
          const def = id ? await this.definition(id) : null;
          if (!def) throw new StudioError(400, `エージェント ${String(id)} が見つかりません`);
          if (remote && (def.protocol === "cli" || def.source === "registry" || (p?.options as Record<string, unknown> | undefined)?.[APPROVAL_OPTION_ID] === "all")) {
            throw new StudioError(403, "この操作はPCで実行してください");
          }
          // 指定されたオプション値はエージェントの有効候補に含まれるもののみ採用する（承認レベルはタスク依頼専用のため相談では除外）
          const chosen = p?.options && typeof p.options === "object" && Object.values(p.options as Record<string, unknown>).some((v) => typeof v === "string" && v !== "");
          const { options, labels } = chosen ? pickOptions((await this.options(def.id)).filter((o) => !except.includes(o.id) && (!remote || phoneModelOption(o))), p?.options) : { options: {}, labels: [] };
          return { def, ...(Object.keys(options).length > 0 ? { options, label: labels.join(" ") } : {}) };
        }),
      );
    },
    async openConsult(id, o) {
      if (off) throw new Error("この作品では AI のエージェントを使えません");
      const def = await this.definition(id);
      if (!def) throw new Error(`エージェント ${id} が見つかりません`);
      // すべてデフォルト値のままなら、オプション検証のためだけに別セッションを起動する必要はない
      // 追加 MCP サーバーは lim と同じ Node（または Electron の Node モード）ランタイムで依存なしの単一 .mjs を起動する
      const chosen = o.options && Object.entries(o.options).some(([k, v]) => k !== APPROVAL_OPTION_ID && v);
      const options = chosen ? pickOptions((await this.options(id)).filter((x) => x.id !== APPROVAL_OPTION_ID), o.options).options : {};
      // 設定画面で「渡す」チェックが外されている参照資料は相談プロンプトに含めない
      const mcp = o.mcp && lim ? { name: o.mcp.name, command: lim.command, args: [o.mcp.script, ...o.mcp.args], env: { ...(lim.env ?? {}) }, tools: o.mcp.tools } : undefined;
      const raw = await guard.run(def.id, () => startConsult(def, { instructions: o.instructions, options, env, ...(mcp ? { mcp } : {}) }), o.signal);
      return {
        ...(raw.images !== undefined ? { images: raw.images } : {}),
        ...(raw.tools !== undefined ? { tools: raw.tools } : {}),
        async ask(prompt, a) {
          return guard.run(def.id, async () => {
            const res = await raw.ask(prompt, a);
            const friendly = a?.expectJson && res.reason === "done"
              ? guard.recordInvalidResponse(def.id, res.text, safeJson(res.text))
              : res.reason === "failed" ? guard.recordError(def.id, res.error) : null;
            if (friendly) return { ...res, reason: "failed" as const, error: friendly };
            return res;
          }, a?.signal);
        },
        close: () => raw.close(),
      };
    },
    consult() {
      consult ??= new ConsultService({
        manager: () => this.manager(),
        open: (id, o) => this.openConsult(id, o),
        project: async () => consultProject(project, await workspace()),
        // 「キャラクターに聞く」用のコンテキスト供給（メモ・台詞・指定範囲までの物語履歴。シナリオ本文は保存済みのものを参照）
        settings: () => consultSettings(readStudioState(project)),
        // 反映で新規追加されたシナリオはゴミ箱へ移し（復元可能）、その他の追加ファイルは直接削除する
        character: async () => workspaceCharacterSource(await workspace(), () => readStudioState(project).castNotes ?? {}),
      });
      return consult;
    },
    routines() {
      routineRunner ??= new RoutineRunner(project.root, {
        routines: () => readStudioState(project).aiRoutines ?? [],
        canAutoReview: (routine, instructions) => {
          if (off) return false;
          const state = readStudioState(project, { migrate: false });
          const current = state.aiRoutines?.find((r) => r.id === routine.id);
          return state.ai?.enabled !== false && JSON.stringify(current) === JSON.stringify(routine)
            && (state.aiInstructions ?? "").trim() === instructions.trim() && access.allowed(routine, instructions);
        },
        instructions: () => readStudioState(project).aiInstructions ?? "",
        scripts: async () => {
          const ws = await workspace();
          return ws.files().map((file) => ({ file, text: ws.fileText(file).text.replace(/\r\n?/g, "\n") }));
        },
        check: async () => (await workspace()).check().diagnostics,
        coverage: async (signal) => (await workspace()).coverage(DEFAULT_COVERAGE_RUNS, undefined, signal),
        variants: async () =>
          textReport(await workspace())
            .variants.slice(0, 30)
            .map((g) => `${g.label}（${g.forms.map((f) => `${f.label} ${f.count}`).join("、")}）`),
        openConsult: (id, o) => this.openConsult(id, o),
      });
      return routineRunner;
    },
    playtests() {
      playtestRunner ??= new PlaytestRunner(project.root, {
        scripts: async () => {
          const ws = await workspace();
          return ws.files().map((file) => {
            const { text, hash, script } = ws.script(file);
            return { file, text, hash, labels: script.body.flatMap((st) => (st.kind === "label" ? [{ name: st.name, line: st.line }] : [])) };
          });
        },
        runtime: async () => (await workspace()).runtimeOptions(),
        entry: async () => {
          const ws = await workspace();
          return ws.readConfig().entry || project.config.entry;
        },
        avoidEndings: async () => (await workspace()).readConfig().playtest?.avoidEndings ?? [],
        screenExclude: async () => (await workspace()).readConfig().playtest?.screenExclude ?? [],
        storyMap: async () => (await workspace()).storyMap(),
        openConsult: (id, o) => this.openConsult(id, o),
      }, { turnGap: 1500 });
      return playtestRunner;
    },
    adoptUndo,
    attachments,
    recordAdoptWrites() {
      const mine: AdoptUndoFile[] = [];
      recording = mine;
      return () => {
        if (recording === mine) recording = null;
        return mine;
      };
    },
    undoWriter() {
      return {
        read: readNow,
        write: writeNow,
        remove: (p) => {
          const f = scenarioFile(p);
          // 反映で足したシナリオは、ごみ箱へ（ごみ箱から戻せる）。ほかのファイルは消す
          if (f && ws) trashScenario(ws, f);
          else rmSync(join(project.root, p), { force: true });
        },
      };
    },
    forPlugins() {
      return {
        list: async () => (off ? [] : (await this.catalog()).filter((c) => c.found && c.protocol !== "cli").map((c) => ({ id: c.id, name: c.name, protocol: c.protocol }))),
        options: (id) => (off ? Promise.resolve([]) : this.options(id)),
        consult: (id, o) => this.openConsult(id, o),
      };
    },
    addLocal(raw) {
      const def = localAgent(raw);
      if (!def) throw new Error("name、protocol（acp か cli）、command を送ってください");
      const now = readLocal().filter((a) => a.id !== def.id);
      mkdirSync(join(localFile, ".."), { recursive: true });
      writeFileSync(localFile, `${JSON.stringify({ agents: [...now, def].map(({ source: _s, ...rest }) => rest) }, null, 2)}\n`);
      return def;
    },
    removeLocal(id) {
      const all = readLocal();
      const rest = all.filter((a) => a.id !== id);
      if (rest.length === all.length) return false;
      writeFileSync(localFile, `${JSON.stringify({ agents: rest.map(({ source: _s, ...r }) => r) }, null, 2)}\n`);
      return true;
    },
    referenceInfo(paths) {
      return referenceInfo(project.root, paths);
    },
    async close() {
      storageClosed = true;
      clearTimeout(storageTimer);
      await routineRunner?.close();
      await playtestRunner?.close();
      await consult?.close();
      await manager?.closeAll();
    },
  };
}

function relativeTo(root: string, path: string): string {
  return relative(root, path).split(sep).join("/");
}

export const AGENT_PATH_DELIMITER = delimiter;
