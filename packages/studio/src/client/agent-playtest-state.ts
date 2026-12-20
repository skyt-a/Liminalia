import { createSignal, type Accessor, type Setter } from "solid-js";
import { PLAYTEST_DEFAULT_MAX_RETRIES, PLAYTEST_PERSONA_TEXT, type PlaytestChatMessage, type PlaytestEvaluation, type PlaytestGoalStrategy, type PlaytestMode, type PlaytestPersonaKind, type PlaytestRunDelta, type PlaytestRunView, type PlaytestStartBody, type PlaytestSummary, type PlaytestsState } from "@liminalia/editor/playtest-types";
import type { Api } from "./api.ts";
import { errorText } from "./errors.ts";
import { sameJson } from "./model/playtest-view.ts";
import { S } from "./strings.ts";

/**
 * AI テストプレイの状態管理ストア（実行履歴一覧、選択中の記録、新規実行フォームの入力状態、読み込み済みの実行詳細）。
 * チェック画面のテストプレイタブ（agent-playtest-view.tsx）、完了通知の配線（app/views-wiring.ts）、エディタ上の反応マーカー表示で共有する。
 * 実行記録は開発サーバー側（.liminalia/playtests.json、ローカル専用）に保存され、実行中は完了するまでポーリングで更新する。
 */

export interface PlaytestStoreHost {
  api: Pick<Api, "playtests" | "playtest" | "startPlaytest" | "resumePlaytest" | "cancelPlaytest" | "ignorePlaytestReaction" | "removePlaytest"> &
    Partial<Pick<Api, "playtestDelta" | "pausePlaytest" | "unpausePlaytest" | "evaluatePlaytest" | "chatPlaytest" | "resetPlaytestChat">>;
  notify(text: string): void;
  /** 実行中のポーリング間隔（ミリ秒）。 */
  every?: number;
  /** 1 回の API 読み込みタイムアウト上限（ミリ秒。超過時は中断して次回のポーリングで再取得する）。 */
  wait?: number;
}

/** 1 回の読み込みタイムアウトのデフォルト値（応答がないリクエストでポーリングループ全体が停止するのを防ぐ）。 */
const READ_WAIT = 30_000;

/** 新規テストプレイ設定フォームの入力状態。start が空文字なら「はじめから」、agent 未選択時は null、screen はスクリーンショット送信の有無（デフォルト false）。 */
export interface PlaytestDraft {
  start: string;
  persona: string;
  personaKind: PlaytestPersonaKind;
  agent: { id: string; options?: Record<string, string> } | null;
  screen: boolean;
  /** スクリーンショット送信有効時に画像送信を除外する箇所一覧（`ファイル`、`ファイル#ラベル`、`#ラベル`）。 */
  screenExclude: string[];
  /** 攻略メモ（空文字なら指定なし）および目標エンディングのシーン ID（空文字なら指定なし）。 */
  guide: string;
  goal: string;
  mode: PlaytestMode;
  goalStrategy: PlaytestGoalStrategy;
  maxRetries: number;
  priorKnowledge: string;
  priorScene: string;
  showPrior?: boolean;
}

export type PlaytestStartOutcome = { started: true; id: string } | { started: false; reason: "busy" | "failed"; error?: string };

/** 現在選択中の項目。"new" は新規テストプレイ作成フォーム、null は未選択（履歴先頭または新規作成にフォールバック）。 */
export type PlaytestSelection = string | "new" | null;

export interface PlaytestStore {
  /** 実行履歴一覧（新しい順）。 */
  runs(): PlaytestSummary[];
  ignored(): ReadonlySet<string>;
  /** 現在実行中のテストプレイ ID（なければ null）。 */
  running(): string | null;
  /** プロジェクトの開始位置（`ファイル` または `ファイル#ラベル`、未取得時は空文字）。 */
  entry(): string;
  loaded(): boolean;
  /** 実行履歴一覧を取得する（タブ表示時）。実行中のジョブがあれば完了までポーリングを開始する。 */
  load(): Promise<void>;
  /** 読み込み済みのテストプレイ詳細データ（未取得時は null。取得は read を使う）。 */
  view(id: string): PlaytestRunView | null;
  /** 指定 ID のテストプレイ詳細を取得する（実行中の場合は完了までポーリングで追従する）。 */
  read(id: string): Promise<void>;
  /** 読み込み済みの全テストプレイ詳細を再取得する（シナリオ保存後に行移動した反応位置や変更行フラグを更新するため）。 */
  reread(): void;
  selected(): PlaytestSelection;
  select(sel: PlaytestSelection): void;
  draft(): PlaytestDraft;
  setDraft(change: Partial<PlaytestDraft>): void;
  /** シナリオエディタ上に反応マーカーを表示中のテストプレイ ID（非表示または削除済みの場合は null）と、その切り替え（localStorage に永続化）。 */
  marks(): string | null;
  setMarks(id: string | null): void;
  /** プレイ順ログ上でスクロール表示させる対象の反応 ID（エディタ上のマーカーから「記録で表示」を押した際にセットされ、表示完了後に null に戻る）。 */
  focus(): string | null;
  setFocus(reaction: string | null): void;
  /** 右ペインの指摘一覧でフォーカス表示する反応 ID（プレイ順ログの指摘クリック時やマーカーの「記録で表示」でセットされ、表示完了後に null に戻る）。 */
  pick(): string | null;
  setPick(reaction: string | null): void;
  /** 新規テストプレイを開始する（完了は待たず、実行中は runs の先頭に表示される）。 */
  start(body: PlaytestStartBody): Promise<PlaytestStartOutcome>;
  /** 失敗または中止されたテストプレイを最後の引き継ぎ地点から再開する（完了は待たず、同じ記録が実行中状態に戻る）。 */
  resume(id: string): Promise<PlaytestStartOutcome>;
  /** 実行中のテストプレイを一時停止する。 */
  pause(id: string): Promise<void>;
  /** 一時停止中のテストプレイを再開する。 */
  unpause(id: string): Promise<void>;
  cancel(id: string): Promise<void>;
  ignore(reaction: string, on: boolean): Promise<void>;
  remove(id: string): Promise<void>;
  /** AI による多観点シナリオ評価を生成し、テストプレイ記録に反映する。 */
  evaluate(id: string): Promise<PlaytestEvaluation | null>;
  /** テストプレイ完了後の AI 読者とチャットし、会話履歴を更新する。 */
  chat(id: string, text: string): Promise<PlaytestChatMessage[] | null>;
  /** AI 読者とのチャット履歴とセッションをリセットする。 */
  resetChat(id: string): Promise<void>;
  /** テストプレイ完了時に呼ばれるリスナーを登録する（通知表示用）。返り値の関数で登録解除する。 */
  onFinished(listener: (run: PlaytestSummary) => void): () => void;
}

/** 反応マーカー表示中のテストプレイ ID を保存する localStorage キー（ID はランダム生成のためプロジェクト横断で 1 つ保持する）。 */
const MARKS_KEY = "liminalia.playtest.marks";

function readMarks(): string | null {
  try {
    return localStorage.getItem(MARKS_KEY);
  } catch {
    // localStorage が使えない環境では永続化せず非表示から開始する
    return null;
  }
}

/** 新規テストプレイ設定の初期値（ペルソナはライト層プレイヤー、エージェントは未選択）。 */
export function defaultDraft(): PlaytestDraft {
  return { start: "", persona: PLAYTEST_PERSONA_TEXT.casual, personaKind: "casual", agent: null, screen: false, screenExclude: [], guide: "", goal: "", mode: "blind", goalStrategy: "fixed", maxRetries: PLAYTEST_DEFAULT_MAX_RETRIES, priorKnowledge: "", priorScene: "" };
}

/** レスポンスが増分データ（PlaytestRunDelta）かどうかを判定する。 */
function isDelta(v: PlaytestRunView | PlaytestRunDelta): v is PlaytestRunDelta {
  return "delta" in v && v.delta === true;
}

/** 2 つの実行サマリーが同一内容かを判定する（変化がなければ既存オブジェクト参照を再利用して不要な再描画を防ぐ）。 */
function sameSummary(a: PlaytestSummary, b: PlaytestSummary): boolean {
  return (
    a.id === b.id &&
    a.status === b.status &&
    a.pages === b.pages &&
    a.findings === b.findings &&
    a.ms === b.ms &&
    a.rev === b.rev &&
    a.error === b.error &&
    a.timeout === b.timeout &&
    a.screenNote === b.screenNote &&
    a.resumeFrom === b.resumeFrom &&
    a.resumeChoice === b.resumeChoice &&
    a.hasPriorKnowledge === b.hasPriorKnowledge &&
    a.ending?.kind === b.ending?.kind &&
    a.ending?.title === b.ending?.title &&
    a.ending?.bad === b.ending?.bad &&
    a.upto?.scene === b.upto?.scene &&
    a.upto?.next === b.upto?.next &&
    a.loop?.file === b.loop?.file &&
    a.loop?.line === b.loop?.line &&
    a.last?.file === b.last?.file &&
    a.last?.line === b.last?.line
  );
}

/** 増分データを既存のキャッシュ済みビューにマージする（既存要素の参照は維持し、追加分のみ末尾に結合する。変化がなければ null）。 */
function mergeDelta(prev: PlaytestRunView, d: PlaytestRunDelta): PlaytestRunView | null {
  const hasNewSeen = (d.seenPages?.length ?? 0) > 0 && d.seenPages!.some((n) => prev.pages[n - 1] && !prev.pages[n - 1]!.seen);
  const changed =
    d.status !== prev.status ||
    d.pages.length > 0 ||
    d.reactions.length > 0 ||
    d.choices.length > 0 ||
    d.turns.length > 0 ||
    d.handoffs.length > 0 ||
    d.retries.length > 0 ||
    d.memo !== undefined ||
    hasNewSeen ||
    d.screenNote !== prev.screenNote ||
    !sameJson(prev.pending ?? null, d.pending ?? null);
  if (!changed) {
    // 表示内容に変化がなければオブジェクト参照を更新せず、リビジョン番号のみ同期する
    prev.rev = d.rev;
    return null;
  }
  let pages = d.pages.length > 0 ? prev.pages.concat(d.pages) : prev.pages;
  if (hasNewSeen) {
    pages = pages === prev.pages ? [...pages] : pages;
    for (const n of d.seenPages!) {
      const p = pages[n - 1];
      if (p && p.n === n && !p.seen) pages[n - 1] = { ...p, seen: true as const };
    }
  }
  const reactions = d.reactions.length > 0 ? prev.reactions.concat(d.reactions) : prev.reactions;
  const choices = d.choices.length > 0 ? prev.choices.concat(d.choices) : prev.choices;
  const turns = d.turns.length > 0 ? prev.turns.concat(d.turns) : prev.turns;
  const handoffs = d.handoffs.length > 0 ? [...(prev.handoffs ?? []), ...d.handoffs] : prev.handoffs;
  const retries = d.retries.length > 0 ? [...(prev.retries ?? []), ...d.retries] : prev.retries;
  const next: PlaytestRunView = {
    ...prev,
    rev: d.rev,
    ms: d.ms,
    status: d.status,
    ...(d.screenNote ? { screenNote: d.screenNote } : {}),
    pages,
    reactions,
    choices,
    turns,
    ...(handoffs && handoffs.length > 0 ? { handoffs } : {}),
    ...(retries && retries.length > 0 ? { retries } : {}),
    ...(d.memo !== undefined ? { memo: d.memo, memoLog: [...(prev.memoLog ?? []), ...(d.memoLog ?? [])] } : {}),
  };
  if (d.pending) next.pending = d.pending;
  else delete next.pending;
  return next;
}

/** 全量取得した 2 つの実行詳細データが同一内容かを判定する（JSON.stringify の前に配列長やステータス等の軽量な比較で早期判定する）。 */
function sameView(a: PlaytestRunView, b: PlaytestRunView): boolean {
  if (a === b) return true;
  if (
    a.id !== b.id ||
    a.status !== b.status ||
    a.ms !== b.ms ||
    a.rev !== b.rev ||
    a.changed !== b.changed ||
    a.error !== b.error ||
    a.screenNote !== b.screenNote ||
    a.pages.length !== b.pages.length ||
    a.reactions.length !== b.reactions.length ||
    a.choices.length !== b.choices.length ||
    a.turns.length !== b.turns.length ||
    (a.handoffs?.length ?? 0) !== (b.handoffs?.length ?? 0) ||
    (a.retries?.length ?? 0) !== (b.retries?.length ?? 0) ||
    a.stale.length !== b.stale.length
  ) {
    return false;
  }
  return sameJson(a, b);
}

export function createPlaytestStore(host: PlaytestStoreHost): PlaytestStore {
  const [runs, setRuns] = createSignal<PlaytestSummary[]>([]);
  const [ignored, setIgnored] = createSignal<ReadonlySet<string>>(new Set());
  const [running, setRunning] = createSignal<string | null>(null);
  const [loaded, setLoaded] = createSignal(false);
  const [entry, setEntry] = createSignal("");
  let runsCache: PlaytestSummary[] = [];
  let ignoredKey = "";
  let runningCache: string | null = null;
  /**
   * 取得済み実行詳細の内部キャッシュ。
   * Solid の Signal は setter 呼び出し直後に同期参照しても反映前の値を返す場合があるため、連続更新時はこのキャッシュを基準にする。
   */
  const cache = new Map<string, PlaytestRunView>();
  const viewSignals = new Map<string, [Accessor<PlaytestRunView | null>, Setter<PlaytestRunView | null>]>();
  const slotOf = (id: string): [Accessor<PlaytestRunView | null>, Setter<PlaytestRunView | null>] => {
    let slot = viewSignals.get(id);
    if (!slot) {
      slot = createSignal<PlaytestRunView | null>(cache.get(id) ?? null);
      viewSignals.set(id, slot);
    }
    return slot;
  };
  const setView = (id: string, next: PlaytestRunView | null): void => {
    if (next === null) cache.delete(id);
    else cache.set(id, next);
    const slot = viewSignals.get(id);
    if (slot) slot[1](next);
  };
  let current: PlaytestDraft = defaultDraft();
  const [selected, setSelected] = createSignal<PlaytestSelection>(null);
  const [draft, setDraftSignal] = createSignal<PlaytestDraft>(current);
  const [marks, setMarksSignal] = createSignal<string | null>(readMarks());
  const [focus, setFocus] = createSignal<string | null>(null);
  const [pick, setPick] = createSignal<string | null>(null);
  const listeners = new Set<(run: PlaytestSummary) => void>();
  let polling = false;
  /** 現在実行中の詳細取得 Promise マップ（取得中に重複リクエストが来た場合は相乗りまたは完了待ちに使う）。 */
  const reading = new Map<string, Promise<void>>();

  let lastWarning: PlaytestsState["storageWarning"];
  const take = (s: PlaytestsState): PlaytestsState => {
    if (s.storageWarning && lastWarning !== s.storageWarning) host.notify(S.agents.playtest.storageWarning[s.storageWarning]);
    lastWarning = s.storageWarning;
    if (s.entry && s.entry !== entry()) setEntry(s.entry);
    // 無視リストは内容が変化したときのみ Signal を更新する（2 秒ごとのポーリングで指摘一覧やマーカーの再計算を走らせない）
    const nextIgnoredKey = s.ignored.join("\0");
    if (nextIgnoredKey !== ignoredKey) {
      ignoredKey = nextIgnoredKey;
      setIgnored(new Set(s.ignored));
    }
    if (s.running !== runningCache) {
      runningCache = s.running;
      setRunning(s.running);
    }
    // 履歴一覧は内容が変わっていない要素のオブジェクト参照を再利用する
    const prevById = new Map(runsCache.map((r) => [r.id, r] as const));
    let runsChanged = s.runs.length !== runsCache.length;
    const nextRuns = s.runs.map((r, i) => {
      const prev = prevById.get(r.id);
      if (prev && sameSummary(prev, r)) {
        if (runsCache[i] !== prev) runsChanged = true;
        return prev;
      }
      runsChanged = true;
      return r;
    });
    if (runsChanged) {
      runsCache = nextRuns;
      setRuns(nextRuns);
    }
    // 一覧から削除された記録（別ウィンドウでの削除や保持上限超過）のキャッシュを破棄する
    const keep = new Set(s.runs.map((r) => r.id));
    for (const id of [...cache.keys()]) if (!keep.has(id)) setView(id, null);
    return s;
  };

  /** 単一リクエスト用のタイムアウト AbortSignal を生成する（応答停止でポーリングループがハングするのを防ぐ）。 */
  const limit = (): AbortSignal => AbortSignal.timeout(host.wait ?? READ_WAIT);
  const readState = async (): Promise<PlaytestsState> => take(await host.api.playtests(limit()));

  /** 指定 ID の実行詳細を取得してキャッシュと Signal を更新する（実行中でキャッシュ済みの場合は増分取得を使い、失敗時は通知する）。 */
  const fetchView = async (id: string, full = false): Promise<void> => {
    try {
      const prev = cache.get(id);
      if (!full && prev && (prev.status === "running" || prev.status === "paused") && host.api.playtestDelta) {
        const res = await host.api.playtestDelta(id, {
          pages: prev.pages.length,
          reactions: prev.reactions.length,
          choices: prev.choices.length,
          turns: prev.turns.length,
          handoffs: prev.handoffs?.length ?? 0,
          retries: prev.retries?.length ?? 0,
          memoEdits: prev.memoLog?.length ?? 0,
          ...(prev.rev !== undefined ? { rev: prev.rev } : {}),
        }, limit());
        if (isDelta(res)) {
          const merged = mergeDelta(prev, res);
          if (merged) setView(id, merged);
          return;
        }
        if (sameView(prev, res)) return;
        setView(id, res);
        return;
      }
      const v = await host.api.playtest(id, limit());
      if (prev && sameView(prev, v)) return;
      setView(id, v);
    } catch (e) {
      host.notify(S.agents.playtest.loadFailed(errorText(e)));
    }
  };

  /** 詳細を取得する。fresh が true の場合は進行中のリクエストに相乗りせず、完了を待ってから最新データを再取得する（実行完了直後の確定データ取得用）。 */
  async function read(id: string, fresh = false): Promise<void> {
    const before = reading.get(id);
    if (before && !fresh) return before;
    if (before) await before;
    const job = fetchView(id, fresh);
    reading.set(id, job);
    try {
      await job;
    } finally {
      // 後続の再取得リクエストが登録されている場合は上書き削除しない
      if (reading.get(id) === job) reading.delete(id);
    }
  }

  /**
   * 実行中のテストプレイ（id）が完了するまで一覧と表示中の詳細を定期ポーリングし、完了時にリスナーへ通知する。
   * Signal 更新直後の参照ずれを避けるため、開始対象の ID を引数で直接受け取る。
   */
  async function poll(id: string): Promise<void> {
    if (polling) return;
    polling = true;
    try {
      let now: string | null = id;
      while (now) {
        await new Promise((done) => setTimeout(done, host.every ?? 2000));
        // 一時的な通信失敗（開発サーバー再起動中など）は実行継続中とみなして次回ポーリングまで待機する
        const s = await readState().catch(() => null);
        if (!s) continue;
        const watched = cache.get(now);
        if (s.running === now) {
          if (watched) {
            const sum = s.runs.find((r) => r.id === now);
            // リビジョン番号（rev）が変わっていなければ内容は未変更のため詳細取得をスキップする
            if (sum?.rev === undefined || watched.rev !== sum.rev) await read(now);
          }
          continue;
        }
        // 実行完了時: 詳細を表示中だった記録は最終結果（総評や到達地点など）を全量再取得する
        if (watched) await read(now, true);
        const finished = s.runs.find((r) => r.id === now);
        if (finished) for (const listener of listeners) listener(finished);
        now = s.running;
      }
    } finally {
      polling = false;
    }
  }

  let rereadTimer: ReturnType<typeof setTimeout> | null = null;

  return {
    runs,
    ignored,
    running,
    entry,
    loaded,
    async load() {
      try {
        const s = await readState();
        if (s.running) void poll(s.running);
      } catch (e) {
        host.notify(S.agents.playtest.loadFailed(errorText(e)));
      } finally {
        setLoaded(true);
      }
    },
    view: (id) => slotOf(id)[0](),
    read,
    reread() {
      // 連続保存時に毎回リクエストしないようデバウンスして最後の保存後に 1 回だけ再取得する
      if (rereadTimer) clearTimeout(rereadTimer);
      rereadTimer = setTimeout(() => {
        rereadTimer = null;
        const live = runningCache;
        for (const id of cache.keys()) if (id !== live) void read(id, true);
      }, 800);
    },
    selected,
    select: (sel) => void setSelected(sel),
    draft,
    setDraft(change) {
      current = { ...current, ...change };
      setDraftSignal(current);
    },
    marks: () => {
      const id = marks();
      return id !== null && runs().some((r) => r.id === id) ? id : null;
    },
    setMarks(id) {
      setMarksSignal(id);
      try {
        if (id === null) localStorage.removeItem(MARKS_KEY);
        else localStorage.setItem(MARKS_KEY, id);
      } catch {
        // localStorage への保存に失敗しても現在のウィンドウ内の表示状態は更新する
      }
    },
    focus,
    setFocus: (reaction) => void setFocus(reaction),
    pick,
    setPick: (reaction) => void setPick(reaction),
    async start(body) {
      try {
        const r = await host.api.startPlaytest(body);
        if (!r.started) return { started: false, reason: r.reason };
        // 開始直後の一覧取得に失敗しても、開始した実行を選択状態にして詳細表示とポーリングを開始する
        const s = await readState().catch(() => null);
        setSelected(r.id);
        await read(r.id);
        void poll(s?.running ?? r.id);
        return { started: true, id: r.id };
      } catch (e) {
        host.notify(S.agents.playtest.startFailed(errorText(e)));
        return { started: false, reason: "failed" };
      }
    },
    async resume(id) {
      try {
        const r = await host.api.resumePlaytest(id);
        if (!r.started) return { started: false, reason: r.reason };
        // 再開直後の一覧取得に失敗しても、再開した実行を選択状態にしてポーリングを開始する
        const s = await readState().catch(() => null);
        setSelected(r.id);
        // キャッシュ済みの詳細は再開前の状態なので、引き継ぎ地点に切り詰められた最新データを強制再取得する
        await read(r.id, true);
        void poll(s?.running ?? r.id);
        // 旧バージョンの記録で末尾到達時にエンディング判定のみ未記録だった場合（即座に完了扱いとなった場合）の通知
        if (r.ended) host.notify(S.agents.playtest.resumeEnded);
        return { started: true, id: r.id };
      } catch (e) {
        // シナリオ変更等により記録時点の分岐位置を再現できなかった場合はエラー理由を通知する（元の記録は維持される）
        const error = S.agents.playtest.resumeFailed(errorText(e));
        host.notify(error);
        return { started: false, reason: "failed", error };
      }
    },
    async pause(id) {
      if (!host.api.pausePlaytest) return;
      try {
        take(await host.api.pausePlaytest(id));
        const cur = cache.get(id);
        if (cur && cur.status === "running") setView(id, { ...cur, status: "paused" });
      } catch (e) {
        host.notify(S.agents.playtest.loadFailed(errorText(e)));
      }
    },
    async unpause(id) {
      if (!host.api.unpausePlaytest) return;
      try {
        take(await host.api.unpausePlaytest(id));
        const cur = cache.get(id);
        if (cur && cur.status === "paused") setView(id, { ...cur, status: "running" });
      } catch (e) {
        host.notify(S.agents.playtest.loadFailed(errorText(e)));
      }
    },
    async cancel(id) {
      try {
        take(await host.api.cancelPlaytest(id));
      } catch (e) {
        host.notify(S.agents.playtest.loadFailed(errorText(e)));
      }
    },
    async ignore(reaction, on) {
      try {
        take(await host.api.ignorePlaytestReaction(reaction, on));
      } catch (e) {
        host.notify(S.agents.playtest.loadFailed(errorText(e)));
      }
    },
    async remove(id) {
      try {
        take(await host.api.removePlaytest(id));
        if (selected() === id) setSelected(null);
      } catch (e) {
        host.notify(S.agents.playtest.loadFailed(errorText(e)));
      }
    },
    async evaluate(id) {
      if (!host.api.evaluatePlaytest) return null;
      try {
        const evaluation = await host.api.evaluatePlaytest(id);
        const cur = cache.get(id);
        if (cur) setView(id, { ...cur, evaluation });
        void readState().catch((e: unknown) => host.notify(S.agents.playtest.loadFailed(errorText(e))));
        return evaluation;
      } catch (e) {
        host.notify(S.agents.playtest.eval.failed(errorText(e)));
        return null;
      }
    },
    async chat(id, text) {
      if (!host.api.chatPlaytest) return null;
      try {
        const res = await host.api.chatPlaytest(id, text);
        const cur = cache.get(id);
        if (cur) setView(id, { ...cur, chat: res.chat });
        void readState().catch((e: unknown) => host.notify(S.agents.playtest.loadFailed(errorText(e))));
        return res.chat;
      } catch (e) {
        host.notify(S.agents.playtest.chat.failed(errorText(e)));
        return null;
      }
    },
    async resetChat(id) {
      if (!host.api.resetPlaytestChat) return;
      try {
        await host.api.resetPlaytestChat(id);
        const cur = cache.get(id);
        if (cur) {
          const next = { ...cur };
          delete next.chat;
          setView(id, next);
        }
      } catch (e) {
        host.notify(S.agents.playtest.chat.failed(errorText(e)));
      }
    },
    onFinished(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
