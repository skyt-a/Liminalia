import { createSignal } from "solid-js";
import type { AiRoutine, RoutineRun, RoutinesState, RunTrigger } from "@liminalia/editor/routine-types";
import type { StudioState } from "../protocol.ts";
import { cleanRoutines, newRoutine } from "../model/ai-routines.ts";
import type { Api } from "./api.ts";
import { errorText } from "./errors.ts";
import { S } from "./strings.ts";

/**
 * AI 定期実行の状態管理ストア（登録スケジュール一覧と開発サーバー側の実行結果履歴）。定期実行設定画面とスケジューラ（app/views-wiring.ts）で共有する。
 * スケジュール定義は Studio 用メタデータ（.liminalia/studio.json の aiRoutines、ローカル専用）に Read-Modify-Write で直列保存する。
 * 実行履歴・無視した指摘・実行中ジョブの状態は開発サーバー側（.liminalia/routine-runs.json）が保持し、実行開始後は完了までポーリングで同期する。
 */

export interface RoutineStoreHost {
  api: Pick<Api, "studioState" | "agentRoutines" | "runAgentRoutine" | "ignoreRoutineFinding" | "confirmAiUse" | "setReviewApproval">;
  /** Studio 用メタデータ（studio.json）を最新状態から読み直して更新・保存する（直列実行）。 */
  update(change: (state: StudioState) => void): Promise<unknown>;
  notify(text: string): void;
  /** 実行開始後に完了をポーリング確認する間隔（ミリ秒）。 */
  every?: number;
}

export type RunOutcome = "started" | "busy" | "recent" | "disabled" | "failed";

export interface RoutineStore {
  routines(): AiRoutine[];
  /** 実行結果履歴（新しい順）。 */
  runs(): RoutineRun[];
  ignored(): ReadonlySet<string>;
  /** 現在実行中のジョブ情報（なければ null）。 */
  running(): { routine: string; at: string } | null;
  /** 定期実行 ID ごとの最終実行開始時刻（ミリ秒タイムスタンプ）。 */
  lastAt(): Record<string, number>;
  loaded(): boolean;
  approved(id: string): boolean;
  /** 直近に読み込んだプロジェクト共通の AI 指示文。承認ダイアログに表示し固定するために使う。 */
  instructions(): string;
  setApproval(routine: AiRoutine, allow: boolean, approvedInstructions?: string): Promise<void>;
  /** 保存済みスケジュールと実行履歴を読み込む（画面表示時）。 */
  load(): Promise<void>;
  /** 新規スケジュール（初期値: 毎日 2:00 にチェック実行）を追加して保存する。 */
  add(id: string): AiRoutine;
  /** 指定 ID のスケジュールを更新して保存する（change にはクローンされたオブジェクトが渡される）。 */
  edit(id: string, change: (r: AiRoutine) => void): void;
  remove(id: string): Promise<void>;
  /** 指定スケジュールの即時・定期実行をリクエストする（完了は待たず、結果は runs に反映される）。 */
  run(id: string, trigger: RunTrigger): Promise<RunOutcome>;
  ignore(finding: string, on: boolean): Promise<void>;
  /** 実行完了時に呼ばれるリスナーを登録する（通知表示用）。返り値の関数で登録解除する。 */
  onFinished(listener: (run: RoutineRun) => void): () => void;
}

export function createRoutineStore(host: RoutineStoreHost): RoutineStore {
  const [routines, setRoutinesSignal] = createSignal<AiRoutine[]>([]);
  /**
   * スケジュール配列の最新スナップショット。
   * Solid の Signal は setter 直後の同期読み取りで旧値を返す場合があるため、連続編集や永続化処理はこの配列を基準にする。
   */
  let list: AiRoutine[] = [];
  const setRoutines = (next: AiRoutine[]): void => {
    list = next;
    setRoutinesSignal(next);
  };
  /**
   * ユーザーによるローカル編集カウンタ（追加・編集・削除のたびに加算）。
   * 初回ロードのレスポンス到着前にローカル編集が行われた場合、古いレスポンスで画面状態を上書きして追加分が消えるのを防ぐ。
   */
  let edits = 0;
  const edited = (next: AiRoutine[]): void => {
    edits++;
    setRoutines(next);
  };
  const [state, setState] = createSignal<RoutinesState | null>(null);
  const [loaded, setLoaded] = createSignal(false);
  const listeners = new Set<(run: RoutineRun) => void>();
  let polling = false;
  /** 直列化された保存処理の Promise（実行リクエスト前に未保存の編集を確実に書き終えるために await する）。 */
  let saving: Promise<unknown> = Promise.resolve();
  /** 直近に読み込んだプロジェクト指示（承認ダイアログ表示およびリクエスト時の変更照合に使用）。 */
  const [instructions, setInstructions] = createSignal("");

  const persist = (): Promise<unknown> => {
    // 呼び出し時点の配列スナップショットを保存する（待機中に後続の編集が発生しても編集順どおり直列に書き込む）
    const now = list;
    const next = host
      .update((st) => {
        setInstructions(st.aiInstructions ?? "");
        if (now.length > 0) st.aiRoutines = now;
        else delete st.aiRoutines;
      })
      .catch((e: unknown) => {
        host.notify(S.agents.routines.saveFailed(errorText(e)));
        // 保存に失敗した場合はローカル変更を破棄し、サーバー上の保存済み状態を再読み込みしてロールバックする
        return load(true);
      });
    saving = next;
    return next;
  };

  const readServer = async (): Promise<RoutinesState> => {
    const s = await host.api.agentRoutines();
    setState(s);
    return s;
  };

  /** 保存済みスケジュールと実行履歴を取得する。force が true の場合は読み込み中のローカル編集があってもサーバー側の値で強制上書きする（保存失敗時のロールバック用）。 */
  async function load(force = false): Promise<void> {
    try {
      const at = edits;
      const st = await host.api.studioState();
      setInstructions(st.aiInstructions ?? "");
      if (force || at === edits) setRoutines(cleanRoutines(st.aiRoutines) ?? []);
      const s = await readServer();
      if (s.running) void poll(s.running);
    } catch (e) {
      host.notify(S.agents.routines.loadFailed(errorText(e)));
    } finally {
      setLoaded(true);
    }
  }

  /**
   * 実行中ジョブ（running）が完了するまで開発サーバーの状態をポーリングし、完了時にリスナーへ通知する。
   * Signal 更新直後の参照ずれを避けるため、実行中ジョブ情報を引数で受け取る。
   */
  async function poll(running: { routine: string; at: string }): Promise<void> {
    if (polling) return;
    polling = true;
    try {
      let before: { routine: string; at: string } | null = running;
      while (before) {
        await new Promise((done) => setTimeout(done, host.every ?? 2000));
        const s = await readServer().catch((e: unknown) => {
          // 一時的な通信エラー（開発サーバー再起動中など）は通知しつつ実行継続中とみなして待機を続ける
          host.notify(S.agents.routines.runFailed(errorText(e)));
          return null;
        });
        if (!s) continue;
        if (!s.running) {
          // 完了した実行結果の特定には、開発サーバー側で記録された最終開始時刻（last[routine].at）との一致を使う
          const startedAt = s.last[before.routine]?.at;
          const finished = s.runs.find((r) => r.routine === before!.routine && r.at === startedAt);
          if (finished) for (const listener of listeners) listener(finished);
          before = null;
        } else before = s.running;
      }
    } finally {
      polling = false;
    }
  }

  return {
    routines,
    approved: (id) => state()?.approvedReviews?.includes(id) ?? false,
    instructions,
    async setApproval(routine, allow, approvedInstructions) {
      // ダイアログを開いた時点（または呼び出し時点）の共通指示を固定し、待機中の変更を黙って承認しない
      const fixedInstructions = approvedInstructions ?? instructions();
      try {
        await saving;
        if (allow && !await host.api.confirmAiUse()) return;
        setState(await host.api.setReviewApproval(routine, allow, fixedInstructions));
      } catch (e) {
        host.notify(errorText(e));
        await load();
      }
    },
    runs: () => state()?.runs ?? [],
    ignored: () => new Set(state()?.ignored ?? []),
    running: () => state()?.running ?? null,
    lastAt: () => Object.fromEntries(Object.entries(state()?.last ?? {}).map(([id, v]) => [id, Date.parse(v.at)])),
    loaded,
    load: () => load(),
    add(id) {
      const made = newRoutine(id, S.agents.routines.untitled);
      edited([...list, made]);
      void persist();
      return made;
    },
    edit(id, change) {
      const s = state();
      if (s?.approvedReviews?.includes(id)) setState({ ...s, approvedReviews: s.approvedReviews.filter((k) => k !== id) });
      edited(
        list.map((r) => {
          if (r.id !== id) return r;
          const copy = structuredClone(r);
          change(copy);
          return copy;
        }),
      );
      void persist();
    },
    async remove(id) {
      edited(list.filter((r) => r.id !== id));
      await persist();
    },
    async run(id, trigger) {
      try {
        // 未保存のスケジュール編集をすべてディスクへ書き終えてから実行をリクエストする（サーバーは保存済み設定を読み込んで実行するため）
        await saving;
        const ai = list.find((r) => r.id === id)?.run.includes("aiReview");
        if (trigger === "manual" && ai && !await host.api.confirmAiUse()) return "failed";
        const r = await host.api.runAgentRoutine(id, trigger);
        if (!r.started) return r.reason;
        const at = new Date().toISOString();
        const running = { routine: id, at };
        setState({ ...(state() ?? { runs: [], ignored: [], last: {}, running: null }), running });
        void poll(running);
        return "started";
      } catch (e) {
        host.notify(S.agents.routines.runFailed(errorText(e)));
        return "failed";
      }
    },
    async ignore(finding, on) {
      try {
        setState(await host.api.ignoreRoutineFinding(finding, on));
      } catch (e) {
        host.notify(S.agents.routines.saveFailed(errorText(e)));
      }
    },
    onFinished(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
