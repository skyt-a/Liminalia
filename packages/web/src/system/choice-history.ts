import { walk, type CommandImpl, type PresentEvent, type Runtime, type RuntimeOptions, type SaveData, type Scope, type Value } from "@liminalia/runtime";
import type { ChoicePoint } from "./storage.ts";

/** 「前の選択肢へ」で遡れる選択肢チェックポイントの最大保持数（新しい順）。 */
export const CHOICE_KEEP = 50;
/** 「次の選択肢へ」の先読み探索上限（ページ数および実行ステップ数。これを超えた場合は選択肢なしと判定する）。 */
const NEXT_CHOICE_PAGES = 5000;
const NEXT_CHOICE_STEPS = 2_000_000;

/**
 * 「前の選択肢へ」機能のための選択肢チェックポイント履歴（選択肢表示時点のセーブデータと当時のバックログ件数）。
 * システム画面は選択肢表示時（`setChoosing(true)`）に `remember` を呼び、
 * 戻る際は `previous` で取得したセーブデータから新規ランタイムを開始してバックログを `log` 件目までに切り詰める。
 */
export class ChoiceHistory {
  private list: ChoicePoint[] = [];

  constructor(private readonly keep = CHOICE_KEEP) {}

  get points(): readonly ChoicePoint[] {
    return this.list;
  }

  /** 選択肢表示時点の状態を記録する。`logLength` は当時のバックログ件数。ロード直後の再表示など直前と同一位置の場合は重複記録しない。 */
  remember(runtime: Runtime, logLength: number): void {
    const pos = runtime.state.position;
    const at = `${pos.unit}:${pos.index}`;
    const last = this.list.at(-1);
    if (last && last.at === at && last.log === logLength) return;
    this.list.push({ save: runtime.save(), log: logLength, at });
    if (this.list.length > this.keep) this.list.splice(0, this.list.length - this.keep);
  }

  /**
   * 戻り先のチェックポイント（現在選択肢を表示中なら 1 つ前の選択肢）と、戻った後に残す履歴配列を返す。戻れる選択肢がなければ `null`。
   * 実際に戻った後は新規ランタイム開始後に `replace(before)` で履歴を巻き戻す。
   */
  previous(choosing: boolean): { point: ChoicePoint; before: ChoicePoint[] } | null {
    const i = this.list.length - (choosing ? 2 : 1);
    const point = this.list[i];
    return point ? { point, before: this.list.slice(0, i) } : null;
  }

  /** チェックポイント履歴を一括置換する（巻き戻し後やロード時用。不正な形式の要素は除外する）。 */
  replace(points: readonly unknown[]): void {
    this.list = points.filter(isChoicePoint).slice(-this.keep);
  }

  clear(): void {
    this.list = [];
  }

  /**
   * セーブスロット保存用に直近 `count` 件を切り出す。`dropped` にはセーブから切り捨てた古いバックログ件数を渡し、保存される履歴先頭基準のインデックスへ補正する。
   */
  forSave(dropped: number, count = 10): ChoicePoint[] {
    return this.list.slice(-count).map((p) => ({ ...p, log: Math.max(0, p.log - dropped) }));
  }
}

export function isChoicePoint(p: unknown): p is ChoicePoint {
  const o = p as ChoicePoint | null;
  return !!o && typeof o === "object" && !!o.save && typeof o.save === "object" && typeof o.log === "number" && typeof o.at === "string";
}

/** 「次の選択肢へ」実行前に現在位置からヘッドレスで先読み実行し、前方の選択肢や未読ページを探索するためのオプション。 */
export interface ChoiceAheadOptions {
  /** 現在プレイ中の `Runtime`。先読み用ランタイムはこの `runtime.options` と現在の言語・翻訳設定を引き継いで生成する（`AHEAD_RUNTIME_OPTIONS`）。 */
  runtime: Runtime;
  loadSource(file: string): Promise<string>;
  /** 話者一覧およびカスタムコマンド実装（省略時は `runtime.options` の値を使用）。 */
  speakers?: readonly string[];
  commands?: readonly CommandImpl[];
  /** 変数の初期値マップ（省略時は `runtime.options` の値を使用）。 */
  variables?: Record<string, Value>;
  /**
   * プロジェクトの JSON データ読み込み関数（コマンドの `ctx.data` 用）。
   * ヘッドレス先読み時にもデータ参照コマンド（調査パート等）が中断せず後続の選択肢まで到達できるように渡す。
   */
  loadData?(name: string): unknown;
}

/**
 * プレイ中ランタイムの各 `RuntimeOptions` 項目を先読み用ランタイムへどう引き継ぐかの分類マップ:
 * - `copy`: プレイ中ランタイム生成時の設定をそのままコピーする（分岐・状態遷移を実プレイと完全一致させる）
 * - `play`: 引き継がない（実プレイ専用フック）
 * - `ahead`: 先読み側で明示指定する（現在の表示言語、翻訳関数、ステップ上限など）
 * `RuntimeOptions` に新項目が追加された際に分類漏れを型エラーで検知し、通常進行時と先読みジャンプ時で状態（自動レイアウト、CG 解放、言語分岐など）が食い違う不具合を防ぐ。
 */
export const AHEAD_RUNTIME_OPTIONS: Readonly<Record<keyof RuntimeOptions, "copy" | "play" | "ahead">> = {
  speakers: "copy",
  commands: "copy",
  commandDefaults: "copy",
  seed: "copy",
  variables: "copy",
  chapters: "copy",
  achievementGoals: "copy",
  endingAchievements: "copy",
  endingKinds: "copy",
  cast: "copy",
  autoLayout: "copy",
  voiceLock: "copy",
  cg: "copy",
  chatDialogue: "copy",
  // インライン選択肢を NVL 本文に残す設定。不一致だとジャンプ後の NVL 本文が通常進行時とずれるため引き継ぐ
  inlineChoices: "copy",
  stripQuotes: "copy",
  gameVersion: "copy",
  saveMigrations: "copy",
  // パース済みシナリオのキャッシュ。ソース文字列一致時のみヒットするため先読み側と共有してよい
  programCache: "copy",
  // ヘッドレス高速実行フラグは `walk` 内部で制御される
  fastHeadless: "play",
  // カスタム画面待機や Studio ブレークポイント停止用フックのため、先読み実行では無効化する
  beforeStep: "play",
  // Studio の変数代入行トラッキング用フック（`walk` 側が独自に設定するため引き継がない）
  onAssign: "play",
  onStep: "play",
  // 表示言語と翻訳データはプレイ中に変更されうるため、起動時ではなく現在値を使用する
  language: "ahead",
  translator: "ahead",
  platform: "ahead",
  // ヘッドレス host はデータローダーを持たないため、引数指定または起動時のローダーを引き継ぐ
  loadData: "ahead",
  onError: "ahead",
  maxSteps: "ahead",
  // サブルーチン外 `@return` の挙動（カバレッジ計測の単一ファイル走査のみ `continue` を使うため、実プレイと同じ設定をコピーする）
  returnWithoutCall: "copy",
};

/** `AHEAD_RUNTIME_OPTIONS` の分類に従ってプレイ中ランタイムから先読み用の `RuntimeOptions` を構築する。 */
export function aheadRuntimeOptions(o: ChoiceAheadOptions): Omit<RuntimeOptions, "onAssign" | "onStep"> {
  const live = o.runtime.options ?? {};
  const copied: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(live)) if (AHEAD_RUNTIME_OPTIONS[key as keyof RuntimeOptions] === "copy" && value !== undefined) copied[key] = value;
  const loadData = o.loadData ?? live.loadData;
  const chatDialogue = live.chatDialogue ?? o.runtime.chatDialogue;
  return {
    ...(copied as RuntimeOptions),
    ...(o.speakers ? { speakers: [...o.speakers] } : {}),
    ...(o.commands ? { commands: [...o.commands] } : {}),
    ...(o.variables ? { variables: o.variables } : {}),
    ...(chatDialogue ? { chatDialogue } : {}),
    ...(loadData ? { loadData } : {}),
    language: o.runtime.language,
    translator: o.runtime.translator,
    platform: o.runtime.platform,
    onError: "continue",
    maxSteps: NEXT_CHOICE_STEPS,
  };
}

/**
 * 先読みランタイムが最初に出力したページが、現在画面に表示中のページと同一か判定する関数を生成する。
 * ページ表示途中（クリック待ち等）のセーブ状態はページ先頭から再開するため初回 `page` イベントは表示中ページの再実行になる一方、
 * ページ完了後の `@wait` 中などでは初回 `page` イベントが次の未表示ページになる。
 */
function replaysCurrentPage(runtime: Runtime): (at: { file: string; line: number }) => boolean {
  const here = runtime.at;
  let first = true;
  return (at) => {
    const same = first && !!here && here.file === at.file && here.line === at.line;
    first = false;
    return same;
  };
}

/**
 * 現在位置から次の選択肢までに未読ページが存在するか先読み判定する。
 * `"unread"`（未読ページあり）、`"choice"`（次の選択肢まで全既読）、`"none"`（終端または探索上限まで既読・選択肢なし）を返す（現在表示中のページは除外）。
 */
export async function unreadAhead(o: ChoiceAheadOptions & { isRead(at: { file: string; line: number; key?: string }): boolean }): Promise<"unread" | "choice" | "none"> {
  let result: "unread" | "choice" | "none" = "none";
  let pages = 0;
  const current = replaysCurrentPage(o.runtime);
  await walk({
    loadSource: (f) => o.loadSource(f),
    runtime: aheadRuntimeOptions(o),
    start: { save: o.runtime.save(), temp: o.runtime.state.temp, system: o.runtime.system },
    choice: () => {
      result = "choice";
      return true;
    },
    page: (at) => {
      pages++;
      if (!current(at) && !o.isRead(at)) {
        result = "unread";
        return true;
      }
      return pages > NEXT_CHOICE_PAGES;
    },
  }).catch(() => undefined);
  return result;
}

/**
 * 現在位置より先に選択肢が存在するかをヘッドレス先読みで判定する（探索上限内に見つからなければ `false`）。
 * `true` の場合、システム画面は未読も含めたスキップで次の選択肢まで進行し、選択肢到達時（`setChoosing(true)`）にスキップを停止する。
 */
export async function hasChoiceAhead(o: ChoiceAheadOptions): Promise<boolean> {
  let found = false;
  let pages = 0;
  await walk({
    loadSource: (f) => o.loadSource(f),
    runtime: aheadRuntimeOptions(o),
    start: { save: o.runtime.save(), temp: o.runtime.state.temp, system: o.runtime.system },
    choice: () => (found = true),
    page: () => ++pages > NEXT_CHOICE_PAGES,
  }).catch(() => undefined);
  return found;
}

/** 「次の選択肢へ」／「次の未読へ」先読みジャンプの到達点データ（選択肢表示直前、またはその手前の最初の未読ページ先頭）。 */
export interface ChoiceJump {
  /** 到達点種別: `"choice"` は次の選択肢、`"unread"` は選択肢手前の未読ページ（`isRead` 指定時のみ）。 */
  kind: "choice" | "unread";
  /** 到達点から再開するためのセーブデータ。 */
  save: SaveData;
  /** 到達時点の一時変数（`temp`）およびシステム変数（`system`、スキップ途中の解放フラグ更新等を含む）。 */
  temp: Scope;
  system: Scope;
}

/**
 * 現在位置からヘッドレスで先読み実行し、次の選択肢（`isRead` 指定時はその手前の未読ページ先頭）の時点データを返す（上限内に見つからなければ `null`）。
 * 通過中の描画イベントは `present` コールバックへ渡され、バックログ記録や CG 解放などの副作用を通常スキップ時と同様に反映できる
 * （停止した未読ページ自体の `page` イベントも届くため呼び出し側で除外する。一方、現在表示中ページの再実行分の `page` / `text` / `br` は重複防止のため渡さない）。
 * `save()` はその時点の再開用セーブデータを生成し、`runtime` は当時のステージ状態を参照するための先読み実行中インスタンスを渡す。
 */
export async function findChoiceAhead(o: ChoiceAheadOptions & { present?(event: PresentEvent, save: () => SaveData, runtime: Runtime): void; isRead?(at: { file: string; line: number; key?: string }): boolean }): Promise<ChoiceJump | null> {
  let found: ChoiceJump | null = null;
  let pages = 0;
  const current = replaysCurrentPage(o.runtime);
  /** 現在表示中のページを再実行している区間か。 */
  let replaying = false;
  await walk({
    loadSource: (f) => o.loadSource(f),
    runtime: aheadRuntimeOptions(o),
    start: { save: o.runtime.save(), temp: o.runtime.state.temp, system: o.runtime.system },
    present: (event, w) => {
      if (event.type === "page") {
        pages++;
        replaying = current(event.at);
      }
      if (replaying && (event.type === "page" || event.type === "text" || event.type === "br")) return;
      o.present?.(event, () => w.runtime.save(), w.runtime);
    },
    choice: (_at, _options, w) => {
      found = { kind: "choice", save: w.runtime.save(), temp: structuredClone(w.runtime.state.temp), system: structuredClone(w.runtime.system) };
      return true;
    },
    page: (at, w) => {
      if (!replaying && o.isRead && !o.isRead(at)) {
        found = { kind: "unread", save: w.runtime.save(), temp: structuredClone(w.runtime.state.temp), system: structuredClone(w.runtime.system) };
        return true;
      }
      return pages > NEXT_CHOICE_PAGES;
    },
  }).catch(() => undefined);
  return found;
}
