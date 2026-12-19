import type { EndingRef } from "@liminalia/lang";
import { HeadlessHost, type ChoiceLook, type HeadlessOptions, type PresentEvent, type StageState, type Value } from "@liminalia/runtime";

/**
 * AI テストプレイ（AI 読者がプレイ順に読み進め選択肢を選ぶ）用のヘッドレスランタイム Host 実装。
 * プレイヤーに表示される本文をページ単位でファイル名・行番号付きで収集し、一定文字数ごとおよび選択肢到達ごとに AI 読者コールバックへ渡す。
 * 選択肢では AI 読者の非同期応答を待ってから進行を再開する。
 */

/** AI 読者に渡す 1 ページ分のデータ（表示本文と直前に発生したステージ演出変化）。 */
export interface ReadPage {
  /** プレイ開始からの 1 始まり通しページ番号（プレイヤーの `?skip=` と同一基準）。 */
  n: number;
  file: string;
  line: number;
  speaker: string | null;
  /** メッセージウィンドウの名前欄表示名（スクリプト上の話者名と異なる場合のみ）。 */
  name?: string;
  text: string;
  /** このページの直前に画面上で起きた演出変化（背景・立ち絵の登場/退場/表情・BGM・効果音）。 */
  stage?: string[];
  /** このページ表示時点のステージスナップショット番号（`ReaderHost.scenes` の添字、上限超過等で未記録時は省略）。 */
  scene?: number;
  /** このページのスクリーンショットを AI 読者へ送信済みであることを示すフラグ。 */
  seen?: true;
}

/** AI 読者に提示する選択肢の 1 項目。 */
export interface ReadOption {
  text: string;
  /** 条件未達等で選択不可状態で表示されている選択肢。 */
  locked?: boolean;
  /** バッドエンド後に同じ選択肢へ巻き戻った際、既に試行済みで選択対象外となった選択肢。 */
  tried?: true;
}

export interface ReaderHooks {
  /**
   * 新しい区切りの開始フック（未送信ページが空の状態で次ページまたは選択肢に入る直前に呼ばれる）。
   * `true` を返すとセッション引き継ぎとみなし、次ページに現在のステージ状態全体を付与する。
   */
  begin?(): boolean;
  /** 区切りまでに溜まった未送信ページ群を AI 読者に読ませるコールバック。 */
  read(pages: ReadPage[]): Promise<void>;
  /**
   * 選択肢到達コールバック。直前までの未送信ページ群と選択肢リストを渡し、選ばれたインデックス（0 始まり、中断時は null）を受け取る。
   * `same` は全選択肢が同一ジャンプ先（`ファイル#ラベル`）へ遷移する場合にその遷移先が入り（AI 読者には伏せ、機械検出の指摘として記録）、異なれば null。
   */
  choose(pages: ReadPage[], options: ReadOption[], at: { file: string; line: number } | null, same: string | null): Promise<number | null>;
}

export interface ReaderLimits {
  /** 1 ターンでまとめて読ませる目標文字数（これを超えたら次ページの開始前に `flush` する）。 */
  chunk: number;
  /** 未読の行を通過しないまま連続して許容する最大ページ数（超過時は無限ループとみなして停止、省略時は無制限）。 */
  idle?: number;
  /** 本文ページを 1 度も表示しないまま連続実行を許容する最大ステップ数（超過時は無限ループとみなして停止、省略時は無制限）。 */
  steps?: number;
}

/** 1 回のテストプレイで保持するステージスナップショット群の最大合計 JSON 文字数（超過後は後続ページのスナップショット記録を省略する）。 */
export const SCENES_MAX = 8 * 1024 * 1024;

/**
 * ページ表示時点の `StageState` をプレイ状況プレビュー・スクリーンショット撮影用に正規化する。
 * テキスト欄（`noclickPage`・`nvlPages`）・次行ボイス・場面転換待機リストをクリアし、一時非表示のウィンドウ枠を表示状態に戻す（本文自体は描画側で注入）。
 */
export function sceneOf(stage: StageState): StageState {
  const s = structuredClone(stage);
  delete s.noclickPage;
  delete s.nvlPages;
  delete s.voice;
  delete s.sceneWait;
  delete s.windowSuppressed;
  if (!s.windowHidden) s.window = true;
  return s;
}

/** パス文字列からディレクトリと拡張子を除いたベース名を取り出す。 */
function baseName(path: string): string {
  const last = path.split("/").pop() ?? path;
  return last.replace(/\.[^.]+$/, "");
}

/** AI 読者へのテキスト説明用に抽出する軽量ステージ状態（ランタイムは `StageState` を破壊的更新するため変化のたびにコピーする）。 */
export interface StageLook {
  bg: string | null;
  /** 表示中のキャラクター名 → 現在の立ち絵差分（表情）のマップ。 */
  sprites: Record<string, string>;
  bgm: string | null;
}

export function lookOf(stage: StageState): StageLook {
  return {
    bg: stage.background ? baseName(stage.background) : stage.backgroundColor ? "単色" : null,
    sprites: Object.fromEntries(Object.entries(stage.sprites).map(([who, s]) => [who, s.variant] as const)),
    bgm: stage.bgm?.file ? baseName(stage.bgm.file) : null,
  };
}

/** 前ページ時点（`before`）から現ページ時点（`after`）までのステージ変化を短い説明文リストに変換する。 */
export function stageChanges(before: StageLook | null, after: StageLook | null): string[] {
  if (!after) return [];
  const out: string[] = [];
  if (after.bg !== (before?.bg ?? null)) out.push(after.bg ? `背景 ${after.bg}` : "背景なし");
  const was = before?.sprites ?? {};
  for (const [who, variant] of Object.entries(after.sprites)) {
    const prev = was[who];
    if (prev === undefined) out.push(`${who} 登場（${variant}）`);
    else if (prev !== variant) out.push(`${who} の表情 ${variant}`);
  }
  for (const who of Object.keys(was)) if (!(who in after.sprites)) out.push(`${who} 退場`);
  if (after.bgm !== (before?.bgm ?? null)) out.push(after.bgm ? `BGM ${after.bgm}` : "BGM 停止");
  return out;
}

/** 次ページへ付与待ちのステージ基準状態と単発効果音メモ。 */
export interface Carry {
  look: StageLook | null;
  notes: string[];
}

/** 選択肢通過時点の `ReaderHost` 側チェックポイント（バッドエンド巻き戻し時に復元。`lines` は当時までの既読ユニーク行数）。 */
export interface HostMark extends Carry {
  lines: number;
}

/** 明示的な終了コマンドによって到達したエンディング情報（`ending=`・`title=`）とそのコマンド位置。 */
export interface HostEnding {
  ref: EndingRef;
  at: { file: string; line: number } | null;
}

/** 区切り文字数判定に使うページの文字数（本文＋話者名）を返す。 */
const charsOf = (p: ReadPage) => p.text.length + (p.speaker?.length ?? 0);

export class ReaderHost extends HeadlessHost {
  /** プレイ開始から読了した全ページ配列（時系列順）。 */
  readonly readPages: ReadPage[] = [];
  /** まだ AI 読者へ送信していないページのバッファ。 */
  private pending: ReadPage[] = [];
  /** 直近のページ表示時点のステージ状態と、最新のコマンド実行後のステージ状態。 */
  private shown: StageLook | null = null;
  private latest: StageLook | null = null;
  /** 次のページに添える一過性の演出イベント（単発効果音など）。 */
  private notes: string[] = [];
  /** 本文ページを挟まずに同一選択肢へ戻った回数の記録（テキストなしの選択肢無限ループ検出用）。 */
  private loops = new Map<string, { lines: number; repeats: number }>();
  /**
   * 既読行セット（`ファイル\0行`）・初出順配列（選択肢巻き戻し時に当時の既読集合へ戻す用）・新規行なしの連続ページ数カウンタ。
   */
  private readLines = new Set<string>();
  private readOrder: string[] = [];
  private idle = 0;
  /** 直前のページ表示以降に実行されたコマンドステップ数。 */
  private quiet = 0;
  /** 重複排除済みのステージスナップショット配列（`ReadPage.scene` はこの配列の添字を指す）。 */
  readonly scenes: StageState[] = [];
  private sceneKeys = new Map<string, number>();
  private sceneBytes = 0;
  /** 前ページ以降にステージ状態を変更するイベントが発生したか（未変化ならクローンと JSON 比較を省略して直前の `scene` 番号を再利用する）。 */
  private stageDirty = true;
  private lastScene: number | null = null;
  /** ランタイムの現在ステージ状態を取得するコールバック（未設定時はスナップショットを記録しない）。 */
  stageNow?: () => StageState | null;
  /** 無限ループ検知（新規行なし・ページなしステップ超過・本文なし選択肢ループ）により停止したことを示すフラグ。 */
  stoppedBy: "loop" | null = null;
  /** ループ停止が発生したシナリオ位置（ページ・コマンド・選択肢のいずれかの行）。 */
  loopAt: { file: string; line: number } | null = null;
  /** コマンド名と引数から作品定義のエンディング情報を解決するコールバック（終了コマンド以外は null）。 */
  endingOf?: (name: string, args: Record<string, unknown>) => EndingRef | null;
  /** 直近に実行された終了コマンドのエンディング情報（その後に新規ページが表示された場合はクリアされる）。 */
  ending: HostEnding | null = null;
  /**
   * 再開時の高速リプレイ完了判定フック（直前に読了したページが記録の最終ページに一致したら `true` を返す）。
   * 一致直後の次ページ開始前に `onCaughtUp` を呼び、リプレイ中の未送信バッファをクリアして通常実行へ切り替える（非リプレイ時は null）。
   */
  replayDone: ((lastPage: ReadPage | undefined, count: number) => boolean) | null = null;
  onCaughtUp?: () => void;

  constructor(
    options: HeadlessOptions,
    private readonly hooks: ReaderHooks,
    private readonly limits: ReaderLimits,
  ) {
    super(options);
  }

  override async present(event: PresentEvent): Promise<Value | void> {
    switch (event.type) {
      case "page": {
        this.ending = null;
        // 記録のリプレイ追いつき完了: 記録済みページは既に応答確定済みのため AI へ再送せずバッファを破棄する
        if (this.replayDone !== null && this.replayDone(this.readPages.at(-1), this.readPages.length)) {
          this.replayDone = null;
          this.pending = [];
          this.onCaughtUp?.();
        }
        // 未送信バッファが目標文字数に達していれば、次ページを開始する前にフラッシュして AI 読者へ渡す
        if (this.pending.reduce((n, p) => n + charsOf(p), 0) >= this.limits.chunk) await this.flush();
        if (this.pending.length === 0 && this.hooks.begin?.()) this.shown = null;
        const stage = [...stageChanges(this.shown, this.latest), ...this.notes];
        this.notes = [];
        this.shown = this.latest;
        const scene = this.keepScene();
        const page: ReadPage = { n: this.readPages.length + 1, file: event.at.file, line: event.at.line, speaker: event.speaker, ...(event.label ? { name: event.label } : {}), text: "", ...(stage.length > 0 ? { stage } : {}), ...(scene !== null ? { scene } : {}) };
        this.readPages.push(page);
        this.pending.push(page);
        this.quiet = 0;
        this.see(page);
        break;
      }
      case "text": {
        const page = this.pending.at(-1);
        // インライン画像プレースホルダー文字（`{img}` 用の U+FFFC）はテキストから除外する
        if (page && event.text !== "￼") page.text += event.text;
        break;
      }
      case "br": {
        const page = this.pending.at(-1);
        if (page) page.text += "\n";
        break;
      }
      case "command": {
        this.stageDirty = true;
        this.latest = lookOf(event.stage);
        const ref = this.endingOf?.(event.name, event.args) ?? null;
        this.ending = ref ? { ref, at: this.where?.() ?? null } : null;
        if (event.name === "se") {
          const file = Object.values(event.args).find((v): v is string => typeof v === "string");
          if (file) this.notes.push(`効果音 ${baseName(file)}`);
        }
        break;
      }
    }
    const r = await super.present(event);
    if (event.type === "page" && this.limits.idle !== undefined && this.idle >= this.limits.idle) this.stopLoop(event.at);
    return r;
  }

  /** 現在のステージ状態をスナップショット配列へ登録して添字を返す（直前と同一なら既存添字、未設定または上限超過時は null）。 */
  private keepScene(): number | null {
    const now = this.stageNow?.();
    if (!now) return null;
    if (!this.stageDirty && this.lastScene !== null) return this.lastScene;
    let scene: StageState;
    try {
      scene = sceneOf(now);
    } catch (e) {
      // クローン不能な値（プラグイン独自オブジェクト等）が含まれる場合は当該ページのスナップショット記録をスキップする
      console.warn(e);
      return null;
    }
    const key = JSON.stringify(scene);
    const known = this.sceneKeys.get(key);
    if (known !== undefined) {
      this.stageDirty = false;
      this.lastScene = known;
      return known;
    }
    if (this.sceneBytes + key.length > SCENES_MAX) return null;
    this.sceneBytes += key.length;
    this.scenes.push(scene);
    const index = this.scenes.length - 1;
    this.sceneKeys.set(key, index);
    this.stageDirty = false;
    this.lastScene = index;
    return index;
  }

  /** 通過行を既読として記録し、新規行が出ない連続ページ数をカウントして上限超過時にループ停止させる。 */
  private see(page: ReadPage): void {
    const key = `${page.file}\u0000${page.line}`;
    if (this.readLines.has(key)) this.idle++;
    else {
      this.readLines.add(key);
      this.readOrder.push(key);
      this.idle = 0;
    }
  }

  /** 選択肢直前のホスト側チェックポイント（未反映ステージ状態と既読行数）を作成する。 */
  mark(): HostMark {
    return { look: this.latest ? { ...this.latest, sprites: { ...this.latest.sprites } } : null, notes: [...this.notes], lines: this.readOrder.length };
  }

  /**
   * バッドエンド後に選択肢チェックポイントへ巻き戻す（ランタイム側は別途セーブデータをロードする）。
   * ステージ状態と既読行集合を当時の時点まで戻し（別分岐で既読行を通ってもループ誤検知しないようにする）、バッドエンドまでの残りページは次の選択肢プロンプトへ引き継ぐ。
   */
  rewind(mark: HostMark): void {
    this.latest = mark.look ? { ...mark.look, sprites: { ...mark.look.sprites } } : null;
    this.notes = [...mark.notes];
    this.shown = null;
    this.stageDirty = true;
    this.lastScene = null;
    while (this.readOrder.length > mark.lines) this.readLines.delete(this.readOrder.pop()!);
    // 既読行を巻き戻したため選択肢ループとアイドルページ数のカウンタもリセットする
    this.loops.clear();
    this.idle = 0;
    this.quiet = 0;
    this.ending = null;
  }

  /**
   * リプレイ追いつき完了時に、リプレイ通過分のページとステージスナップショットを元レコードの保存値に差し替える。
   * 後続のページ番号とスナップショット添字を連続させ、新規セッションの初回ページにはステージ状態全体を付与させる。
   */
  rebase(pages: readonly ReadPage[], scenes: readonly StageState[]): void {
    this.pending = [];
    this.readPages.length = 0;
    for (const p of pages) this.readPages.push(p);
    this.scenes.length = 0;
    this.sceneKeys.clear();
    this.sceneBytes = 0;
    for (const scene of scenes) {
      const key = JSON.stringify(scene);
      this.sceneBytes += key.length;
      this.scenes.push(scene);
      if (!this.sceneKeys.has(key)) this.sceneKeys.set(key, this.scenes.length - 1);
    }
    this.shown = null;
    this.stageDirty = true;
    this.lastScene = null;
  }

  /** ランタイムの 1 ステップ実行ごとに呼ばれ（`onStep`）、ページ出力のないステップが上限を超えたらループ停止させる。 */
  step(at: { file: string; line: number }): void {
    if (this.limits.steps !== undefined && ++this.quiet > this.limits.steps) this.stopLoop(at);
  }

  /** 無限ループによる停止フラグと停止位置を一度だけ記録する。 */
  private stopLoop(at: { file: string; line: number } | null): void {
    if (this.stoppedBy) return;
    this.stoppedBy = "loop";
    this.loopAt = at ? { file: at.file, line: at.line } : null;
    this.onLimit?.();
  }

  /** 未送信のページバッファがあれば `read` コールバックへ渡してフラッシュする。 */
  async flush(): Promise<void> {
    const pages = this.take();
    if (pages.length > 0) await this.hooks.read(pages);
  }

  /** 未送信のページバッファを取り出して空にする。 */
  take(): ReadPage[] {
    const pages = this.pending;
    this.pending = [];
    return pages;
  }

  override async choose(texts: string[], _signal?: AbortSignal, looks?: (ChoiceLook | null)[], targets?: (string | null)[]): Promise<number | null> {
    const options: ReadOption[] = texts.map((t, i) => ({ text: t || looks?.[i]?.image || `選択肢 ${i + 1}`, ...(looks?.[i]?.locked ? { locked: true } : {}) }));
    const at = this.where?.() ?? null;
    // 新規の行を 1 行も読まずに同一選択肢へ戻り続けるループは、選択肢数ぶん一巡しても抜けられなければ停止させる（HeadlessHost と同じ基準）。
    // 誤答時に毎回同じ定型台詞を出して質問へ戻る構造でも確実に検知できるよう、ページ数ではなく新規既読行の増加有無で判定する
    const key = `${at ? `${at.file}:${at.line}` : ""}\u0000${options.map((o) => o.text).join("\u0000")}`;
    const loop = this.loops.get(key);
    const repeats = loop && loop.lines === this.readOrder.length ? loop.repeats + 1 : 0;
    this.loops.set(key, { lines: this.readOrder.length, repeats });
    if (repeats > Math.max(2, options.length * 2)) {
      this.trace.push({ type: "choice", options: options.map((o) => o.text), selected: null });
      this.stopLoop(at);
      return null;
    }
    const first = targets?.[0] ?? null;
    const same = targets && targets.length > 1 && first !== null && targets.every((t) => t === first) ? first : null;
    if (this.pending.length === 0 && this.hooks.begin?.()) this.shown = null;
    this.stageDirty = true;
    const picked = await this.hooks.choose(this.take(), options, at, same);
    this.trace.push({ type: "choice", options: options.map((o) => o.text), selected: picked });
    if (picked === null) this.onLimit?.();
    return picked;
  }
}
