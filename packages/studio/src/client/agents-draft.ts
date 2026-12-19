import { createEffect, createSignal, onCleanup, untrack } from "solid-js";
import { TASK_TARGETS_MAX, taskTargetKey, type TaskTargetItem } from "@liminalia/editor/agent-targets";
import { CONSULT_NEEDS_INSTRUCTION, type ConsultActionId, type ConsultRequestBody, type PromptAttachmentKind } from "@liminalia/editor/agent-types";
import type { AgentCatalogView, AgentTaskView } from "../protocol.ts";
import { type AgentTarget, type AgentsSource } from "./agents-shared.ts";
import { BLIND_KEY, aiPrefs, readFlag, readPick, writePick, writeStore, type Picks } from "./agents-memory.ts";
import { startOptions, startPicks, withApprovalDefault } from "./model/ai-prefs.ts";
import { errorText } from "./errors.ts";
import { withAttachment } from "./model/agent-attach.ts";
import { withPickedContext } from "./model/pick-info.ts";
import { DEFAULT_SCOPE, scopeFields, type ReadScope } from "./model/agent-scope.ts";
import { consultRange } from "./model/consult.ts";
import { isScenarioFile, type ProblemAskItem } from "./model/problem-ask.ts";
import type { ThingAskItem } from "./model/thing-ask.ts";
import { S } from "./strings.ts";

/**
 * 入力欄にピン留めされた固定ターゲット要素（実線枠のタグ）。
 * - `place`: シナリオの行範囲またはシーン
 * - `thing`: アセット、キャラクター、または画面パーツ
 * - `comments` / `problems`: コメント起点・チェック問題起点のタグ表示位置マーカー（実データはセッションストア側が保持）
 */
export type Pin = { kind: "place"; key: string; target: AgentTarget } | { kind: "thing"; key: string; thing: ThingAskItem } | { kind: "comments"; key: "comments" } | { kind: "problems"; key: "problems" };

/** 行範囲またはシーンの一意識別キーを生成する（同一ターゲットの重複ピン留め防止用）。 */
export const placeKey = (t: Pick<AgentTarget, "file" | "line" | "to" | "label">): string => (t.line ? `lines:${t.file}:${t.line}-${Math.max(t.line, t.to ?? t.line)}` : `scene:${t.file}#${t.label ?? ""}`);

/** 入力欄に個別ピン留めできる行範囲・シーン・アセット等の最大件数（コメントとチェック問題は別枠）。 */
export const PIN_MAX = 12;

/** API 送信用のターゲット項目（行範囲・シーンには対象行の本文テキストをプロンプトに添付するかの `attach` フラグを付与可能）。 */
export type SendTarget = TaskTargetItem & { attach?: boolean };

/** 入力欄に添付されたプロジェクト外のローカルファイル（送信時にサーバーの一時領域へアップロードする）。 */
export interface DraftAttachment {
  id: string;
  file: File;
  name: string;
  kind: PromptAttachmentKind;
  bytes: number;
  /** 画像添付のサムネイル表示用 Object URL（添付解除・送信完了・破棄時に revoke する）。 */
  previewUrl: string | null;
}

/** 1 回の送信に添付できる外部ファイルの最大件数。 */
export const DRAFT_ATTACHMENTS_MAX = 8;
const ATTACH_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const ATTACH_TEXT_MAX_BYTES = 512 * 1024;
const ATTACH_FILE_MAX_BYTES = 20 * 1024 * 1024;
const CLIENT_IMAGE_EXT = /\.(png|jpe?g|webp|gif)$/i;
const CLIENT_IMAGE_MIME = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const CLIENT_TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|yaml|yml|toml|xml|svg|html?|css|scss|less|m?c?[jt]sx?|lim|py|rb|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|php|sh|bash|zsh|ps1|sql|ini|conf|cfg|env|log|srt|vtt|ass|diff|patch)$/i;
const CLIENT_TEXT_MIME = new Set([
  "application/json",
  "application/xml",
  "application/javascript",
  "application/x-javascript",
  "application/typescript",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "image/svg+xml",
]);

function classifyClientFile(file: File): PromptAttachmentKind {
  const mime = (file.type || "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (CLIENT_IMAGE_EXT.test(file.name) || CLIENT_IMAGE_MIME.has(mime)) return "image";
  if (CLIENT_TEXT_EXT.test(file.name) || mime.startsWith("text/") || CLIENT_TEXT_MIME.has(mime) || mime.endsWith("+json") || mime.endsWith("+xml")) return "text";
  return "file";
}

/**
 * AI 入力欄のドラフト状態（プロンプト本文、対象スコープ、選択エージェント、匿名比較設定、外部添付ファイル）と送信操作インターフェース。
 * 別スレッドを閲覧しても新規依頼の入力途中状態は維持される。
 *
 * 対象スコープは「ピン留めした固定ターゲット配列（実線タグ）」と「現在のエディタ／画面選択に追従する動的ターゲット（破線タグ）」で構成される。
 */
export interface Draft {
  prompt(): string;
  setPrompt(text: string): void;
  /** ピン留め済みの固定ターゲット一覧（UI 描画用のリアクティブ値、追加順）。 */
  pins(): readonly Pin[];
  /** ピン留め済みの固定ターゲット一覧（非リアクティブな最新スナップショット。ピン追加直後の同期判定や即時送信で使用）。 */
  pinsNow(): readonly Pin[];
  /** 行範囲またはシーンを固定ターゲットに追加する（重複はスキップし上限 PIN_MAX まで。追加できたら true）。 */
  pin(target: AgentTarget): boolean;
  /** アセット・キャラクター・画面パーツを固定ターゲットに追加する（同一キーが既にあれば最新情報で更新）。 */
  pinThing(thing: ThingAskItem): boolean;
  /** コメントまたはチェック問題タグの表示位置を現在のピン配列末尾に記録する（未登録の場合のみ）。 */
  mark(kind: "comments" | "problems"): void;
  /** 指定キーの固定ターゲットを解除する。 */
  dropPin(key: string): void;
  /** 行範囲・シーンの固定ターゲットを指定の 1 件のみに置き換える（レシピ適用や提案への質問用。null 指定時は動的ターゲット追従もオフにする）。 */
  setTarget(target: AgentTarget | null): void;
  /** 最初の行範囲・シーン固定ターゲットを返す（なければ null）。 */
  target(): AgentTarget | null;
  /** 行範囲・シーン・アセット等の個別ピン留めをすべて解除し、動的ターゲット追従に戻す（コメントとチェック問題は維持）。 */
  unpin(): void;
  /**
   * コメントやチェック問題も含め、すべての固定ターゲットをクリアする。
   * ターゲットタグ行を持たない簡易入力 UI（インライン相談やクイック操作）を開始する前に呼び出し、前回の未送信ピンが暗黙に混入するのを防ぐ。
   */
  clearPins(): void;
  /** 現在のエディタ選択に追従する動的ターゲット（破線タグ）が手動で非表示にされているか。 */
  liveOff(): boolean;
  setLiveOff(off: boolean): void;
  /** 現在のエディタ選択に追従する動的シナリオターゲット（カーソル行または選択行範囲、無効時は null）。 */
  live(): AgentTarget | null;
  /** 現在の画面選択に追従するシナリオ外の動的ターゲット（選択中のアセット・キャラクター・画面パーツ、無効時は null）。 */
  liveThing(): ThingAskItem | null;
  /** 現在表示中の動的ターゲット（破線タグ）を固定ピンに昇格する／一時除外する。 */
  pinLive(): void;
  dropLive(): void;
  /** エディタや各画面で現在選択されている要素を返す（`@` メンションメニューの「現在の選択」表示用）。 */
  here(): { place: AgentTarget | null; thing: ThingAskItem | null };
  /** 送信対象となるすべての行範囲・シーン一覧（固定ピン＋有効な動的ターゲット）。 */
  places(): AgentTarget[];
  /** 送信対象となるすべてのアセット・キャラクター・画面パーツ一覧（固定ピン＋有効な動的ターゲット）。 */
  things(): ThingAskItem[];
  /**
   * 送信時の代表シナリオターゲット（相談モードの行範囲指定およびタスク記録の `target` 用）。
   * 先頭の行範囲・シーンを返し、なければチェック問題の対象範囲、相談モードで単一アセット等のみの場合はその使用箇所行を返す（該当なしは null）。
   */
  aim(): AgentTarget | null;
  /** API 送信用のターゲット配列を構築する（forConsult が true または attach 有効時は対象行本文の添付フラグを付与）。 */
  sendTargets(forConsult: boolean): SendTarget[];
  /** プロンプトに添付する補足コンテキスト文字列（アセット等のメモ・使用箇所、プレビュー選択要素の状況など。なければ null）を組み立てる。 */
  sendNote(): Promise<string | null>;
  /** 送信完了後のターゲット・添付ファイルリセット処理（追加入力欄の送信後にも呼び出す）。 */
  sent(): void;
  picks(): Picks;
  setPick(id: string, list: Record<string, string>[] | null): void;
  /** 現在選択中で利用可能なエージェント ID 一覧。 */
  picked(): string[];
  /** 並列実行される構成の総数（各選択エージェントのバリエーション数の合計）。 */
  count(): number;
  busy(): boolean;
  /** 相談モード非対応のエージェント（標準出力のみを返すローカル CLI）が選択に含まれているか。含まれる間は相談モードを実行できない。 */
  consultBlocked(): boolean;
  /** 次回送信時にエージェント名を伏せる匿名比較（マスク）を有効にするか（送信前にのみ変更可能）。 */
  blindNext(): boolean;
  setBlind(on: boolean): void;
  /** 依頼送信時に対象行範囲のシナリオ本文をプロンプトへ自動添付するか（デフォルト true）。 */
  attach(): boolean;
  setAttach(on: boolean): void;
  /** 相談モードで AI に渡すコンテキスト範囲設定（前後の行数、未保存バッファの使用有無、除外する参照資料）。 */
  scope(): ReadScope;
  setScope(patch: Partial<ReadScope>): void;
  /** 質問対象の提案情報（label は入力欄の表示チップ名、text はプロンプトに添付する提案差分テキスト。送信後にクリアされる）。 */
  about(): About | null;
  setAbout(about: About | null): void;
  /** 選択エージェントを指定の 1 エージェント・構成のみに絞り込む（特定の提案について質問する際にその担当エージェントへ固定する用途）。 */
  pickOnly(id: string, variants: Record<string, string>[]): void;
  /** 定型クイック操作を実行する（追加指示が必須の操作では入力欄のテキストを指示として添え、空なら入力を促す通知を出す）。 */
  operate(action: ConsultActionId): void;
  /** 入力欄のプロンプトを送信する（⌘Enter または送信ボタン押下時）。 */
  submit(): void;
  /** 入力欄のテキストエリアへフォーカスを移すコールバック参照（コンポーネントマウント時に登録）。 */
  focusPrompt: { run: () => void };
  /** 依頼対象になっているレビューコメント件数（コメント依頼モード以外は null）と、その解除メソッド。 */
  comments(): number | null;
  clearComments(): void;
  /** 依頼に添付されるコメントのスクリーンショット枚数（添付オフまたは画像なしの場合は 0）。 */
  commentShots(): number;
  /** 依頼対象になっているチェック問題・定期実行指摘の一覧と、個別除外・全解除メソッド。 */
  problems(): readonly ProblemAskItem[];
  dropProblem(key: string): void;
  clearProblems(): void;
  /** 対象に含まれている先頭のアセット・キャラクター・画面パーツ項目（なければ null。プレースホルダ文言の切り替え等に使用）。 */
  thing(): ThingAskItem | null;
  /** プロジェクト外から添付されたファイル一覧。 */
  files(): readonly DraftAttachment[];
  /** プロジェクト外のファイルを添付リストへ追加する（件数上限およびファイルサイズ上限を検証）。 */
  addFiles(list: readonly File[]): void;
  /** 指定 ID の添付ファイルを除外する。 */
  removeFile(id: string): void;
  /** 添付ファイルをすべてクリアする。 */
  clearFiles(): void;
  /** 添付ファイルをすべて開発サーバーへアップロードし、発行された添付 ID の配列を返す。 */
  uploadFiles(): Promise<string[]>;
  /** 相談モードでは送信できないバイナリファイル（テキスト・画像以外）が添付に含まれているか。 */
  hasBinaryFile(): boolean;
}

/** 特定の提案に対する質問コンテキスト。label は入力欄チップの表示名、text は添付する変更差分テキスト（相談の継続スレッド等では null）。 */
export interface About {
  label: string;
  text: string | null;
}

/** Draft の初期化オプション。thread を指定した場合はそのスレッド固有の追加入力用ドラフトとなる（エージェント選択変更を localStorage に保存しない）。 */
export interface DraftInit {
  thread?: string;
  target?: AgentTarget | null;
  /** 初期状態でピン留めしておく複数の行範囲・シーン（直前ターンの対象が複数ある場合など。指定時は単体の target より優先）。 */
  targets?: readonly AgentTarget[];
  picks?: Picks;
  /** 送信時にプロンプト末尾へ追加する動的コンテキスト取得関数（プレビュー要素選択時の状況テキストなど）。 */
  extraContext?: () => Promise<string | null>;
  /** レビューコメント起点の依頼データ連携（新規依頼用ドラフトのみ保持）。 */
  comments?: { count(): number | null; /** 対象コメントが存在するか（非リアクティブ。セット直後の同期参照用）。 */ has(): boolean; clear(): void; shots(): number; items(): TaskTargetItem[] };
  /**
   * チェック問題・定期実行指摘起点の依頼データ連携（新規依頼用ドラフトのみ保持）。
   * aim は問題箇所が含まれるシーン／ファイル（依頼時）または行範囲（相談時）を返し、記録の target や相談対象行の解決に使う。
   */
  problems?: { list(): readonly ProblemAskItem[]; /** 対象の問題項目が存在するか（非リアクティブ。セット直後の同期参照用）。 */ has(): boolean; drop(key: string): void; clear(): void; aim(forConsult?: boolean): AgentTarget | null };
  /**
   * 各専門画面で現在選択中のアセット・キャラクター・画面パーツの参照口（セッションストアが保持し全入力欄で共有）。
   * off を呼ぶと別の項目を選択し直すまで動的ターゲットへの追従を一時解除する。
   */
  thing?: { live(): ThingAskItem | null; off(): void };
  /** プレビュー上で選択された画面要素のターゲット情報（該当行が対象に含まれる間、タスク記録の targets に追加する）。 */
  element?: () => TaskTargetItem | null;
  /** 行範囲を持たない相談スレッド（アセットや画面パーツ単体の相談）の継続フラグ。後続ターンでもカーソル行を自動添付せず行範囲なしで送信する。 */
  noRange?: boolean;
  /** スレッド追加入力欄での動的ターゲット（破線タグ）の追従設定。true なら常時追従、false なら追従せず `@` で明示追加した対象のみ送信する。 */
  live?: boolean;
}

export function createDraft(src: AgentsSource, agents: () => AgentCatalogView, reload: () => Promise<void>, created: (tasks: AgentTaskView[]) => void, init: DraftInit = {}): Draft {
  /** 特定スレッド専用のドラフトかどうか（true の場合はエージェント選択を新規依頼のデフォルト設定へ書き戻さない）。 */
  const own = init.thread !== undefined;
  const [prompt, setPrompt] = createSignal("");
  const placePin = (t: AgentTarget): Pin => ({ kind: "place", key: placeKey(t), target: t });
  /**
   * ピン留めされた固定ターゲット配列（コメント・問題は位置マーカーのみ保持し、実データが空の間は表示から除外）。
   * storedNow は Signal 反映を待たず同期参照できる最新スナップショット（連続ピン追加やインライン入力からの即時送信で使用）。
   */
  let storedNow: readonly Pin[] = (init.targets ?? (init.target ? [init.target] : [])).slice(0, PIN_MAX).map(placePin);
  const [stored, setStoredSignal] = createSignal<readonly Pin[]>(storedNow);
  const setStored = (next: readonly Pin[]) => {
    storedNow = next;
    setStoredSignal(next);
  };
  // スレッド追加入力欄（live: false）や、元スレッドがプロジェクト全体対象のときはエディタ選択行の自動追従を初期オフにする
  const noLive = init.live === false;
  let liveOffNow = noLive || (own && !init.live && !init.target && !(init.targets && init.targets.length > 0));
  const [liveOff, setLiveOffSignal] = createSignal(liveOffNow);
  const setLiveOff = (off: boolean) => {
    const next = noLive ? true : off;
    liveOffNow = next;
    setLiveOffSignal(next);
  };
  /** 固定ピン配列に有効なコメント・問題のマーカーを合成する（位置未記録の場合は末尾に追加）。 */
  const withMarkers = (list: readonly Pin[], comments: boolean, problems: boolean): readonly Pin[] => {
    const kept = list.filter((p) => (p.kind === "comments" ? comments : p.kind === "problems" ? problems : true));
    return [...kept, ...(comments && !kept.some((p) => p.kind === "comments") ? [{ kind: "comments", key: "comments" } as const] : []), ...(problems && !kept.some((p) => p.kind === "problems") ? [{ kind: "problems", key: "problems" } as const] : [])];
  };
  /** UI 描画用の固定ピン配列（リアクティブ）。 */
  const pins = (): readonly Pin[] => withMarkers(stored(), (init.comments?.count() ?? null) !== null, (init.problems?.list().length ?? 0) > 0);
  /** 同期処理・送信用の固定ピン配列（非リアクティブ、更新直後でも最新値を返す）。 */
  const pinsNow = (): readonly Pin[] => withMarkers(storedNow, init.comments?.has() ?? false, init.problems?.has() ?? false);
  const add = (p: Pin): boolean => {
    const at = storedNow.findIndex((x) => x.key === p.key);
    // 同一キーのピンが既に存在する場合は位置を維持したまま内容を更新する
    if (at >= 0) {
      setStored(storedNow.map((x, i) => (i === at ? p : x)));
      return true;
    }
    if (storedNow.filter((x) => x.kind === "place" || x.kind === "thing").length >= PIN_MAX) {
      src.notify(S.agents.pane.pinMax(PIN_MAX));
      return false;
    }
    setStored([...storedNow, p]);
    return true;
  };
  const pin = (t: AgentTarget): boolean => {
    const ok = add(placePin(t));
    if (ok) setLiveOff(false);
    return ok;
  };
  const pinThing = (t: ThingAskItem): boolean => add({ kind: "thing", key: t.key, thing: t });
  const mark = (k: "comments" | "problems") => {
    if (!storedNow.some((p) => p.kind === k)) setStored([...storedNow, { kind: k, key: k } as Pin]);
  };
  const dropPin = (key: string) => {
    if (key === "comments") init.comments?.clear();
    if (key === "problems") init.problems?.clear();
    setStored(storedNow.filter((p) => p.key !== key));
  };
  /** 行範囲・シーンの固定ピンを指定の 1 件のみに置き換える（null の場合は動的ターゲット追従もオフにする。アセット等のピンは維持）。 */
  const setTarget = (t: AgentTarget | null) => {
    const rest = storedNow.filter((p) => p.kind !== "place");
    setStored(t ? [placePin(t), ...rest] : rest);
    setLiveOff(t === null);
  };
  const unpin = () => {
    setStored(storedNow.filter((p) => p.kind === "comments" || p.kind === "problems"));
    setLiveOff(false);
  };
  const target = (): AgentTarget | null => {
    for (const p of pins()) if (p.kind === "place") return p.target;
    return null;
  };
  const hereThing = (): ThingAskItem | null => init.thing?.live() ?? null;
  /**
   * 現在のターゲット状態をまとめて解決する内部ヘルパー（now が true なら非リアクティブな最新値、false なら UI 用のリアクティブ値）。
   * 固定ピンがある場合でも、エディタ等で別箇所を選択していれば重複しない限り動的ターゲット（破線タグ）を横に併記する
   * （コメント・問題依頼中や手動で動的追従を閉じた場合は非表示）。
   */
  const read = (now: boolean) => {
    const list = now ? pinsNow() : pins();
    const off = now ? liveOffNow : liveOff();
    const hasSpecial = list.some((p) => p.kind === "comments" || p.kind === "problems");
    const pinnedKeys = new Set(list.map((p) => p.key));
    const curThing = off || hasSpecial ? null : hereThing();
    const liveThing = curThing && !pinnedKeys.has(curThing.key) ? curThing : null;
    const curPlace = off || hasSpecial || liveThing ? null : src.cursor();
    const live = curPlace && !pinnedKeys.has(placeKey(curPlace)) ? curPlace : null;
    const pinnedPlaces = list.flatMap((p) => (p.kind === "place" ? [p.target] : []));
    const pinnedThings = list.flatMap((p) => (p.kind === "thing" ? [p.thing] : []));
    const places = live ? [...pinnedPlaces, live] : pinnedPlaces;
    const things = liveThing ? [...pinnedThings, liveThing] : pinnedThings;
    /**
     * 代表の単一シナリオターゲットを解決する。先頭の行範囲・シーン、なければチェック問題の範囲を返す。
     * シナリオ対象がなくアセット等が 1 件のみの場合、相談モードではその使用箇所行を返し、依頼モードでは null（補足テキスト側で伝達）とする。
     * 未使用アセットや画面パーツの相談では null を返し、置換提案なしの行範囲なし相談として扱う。
     */
    const aim = (forConsult = false): AgentTarget | null => {
      if (places[0]) return places[0];
      const hidden = init.problems?.aim(forConsult) ?? null;
      if (hidden) return hidden;
      const only = things.length === 1 ? things[0]! : null;
      return forConsult && only?.range ? { file: only.range.file, line: only.range.from, ...(only.range.to > only.range.from ? { to: only.range.to } : {}) } : null;
    };
    return { list, live, liveThing, places, things, aim };
  };
  const liveThing = (): ThingAskItem | null => read(false).liveThing;
  const live = (): AgentTarget | null => read(false).live;
  const places = (): AgentTarget[] => read(false).places;
  const things = (): ThingAskItem[] => read(false).things;
  const thing = (): ThingAskItem | null => things()[0] ?? null;
  const aim = (): AgentTarget | null => read(false).aim();
  /** 送信用のターゲット項目配列を確定順序で構築する（非リアクティブな最新値を参照）。 */
  const sendTargets = (forConsult: boolean): SendTarget[] => {
    const now = read(true);
    const out: SendTarget[] = [];
    const seen = new Set<string>();
    const push = (t: SendTarget) => {
      const key = taskTargetKey(t);
      if (seen.has(key)) return;
      seen.add(key);
      out.push(t);
    };
    const withText = forConsult || attach();
    const place = (t: AgentTarget) => {
      if (t.line) push({ kind: "lines", file: t.file, line: t.line, ...(t.to && t.to > t.line ? { to: t.to } : {}), ...(t.label ? { label: t.label } : {}), ...(withText ? { attach: true } : {}) });
      else {
        // シーン対象で本文添付が有効（または相談モード）の場合はシーンの開始〜終了行も解決して付与する（サーバー側で該当行本文を抽出して添付するため）
        const range = withText && t.label ? src.sceneRange(t.file, t.label) : null;
        push({ kind: "scene", file: t.file, ...(t.label ? { label: t.label } : {}), ...(range ? { line: range.from, ...(range.to > range.from ? { to: range.to } : {}), attach: true } : {}) });
      }
      // プレビュー上で選択された要素があり、対象行と一致していれば合わせて記録する
      const el = init.element?.();
      if (el && el.kind === "element" && el.file === t.file && el.line === t.line) push(el);
    };
    const one = (t: ThingAskItem) => {
      if (t.ref) push(t.ref);
    };
    for (const p of now.list) {
      if (p.kind === "place") place(p.target);
      else if (p.kind === "thing") one(p.thing);
      else if (p.kind === "comments") for (const c of init.comments?.items() ?? []) push(c);
      else for (const pr of init.problems?.list() ?? []) push({ kind: "problem", message: pr.message.replace(/\s+/g, " ").trim().slice(0, 300) || pr.kind, ...(isScenarioFile(pr.file) ? { file: pr.file, ...(pr.line > 0 ? { line: pr.line } : {}) } : {}), type: pr.kind.slice(0, 40), ...(pr.look === "error" || pr.look === "warning" ? { look: pr.look } : {}) });
    }
    if (now.liveThing) one(now.liveThing);
    else if (now.live) place(now.live);
    return out.slice(0, TASK_TARGETS_MAX);
  };
  /** 送信プロンプトに添付する補足コンテキスト（固定アセット等のメモ・使用箇所と extraContext）を結合して返す。 */
  const sendNote = async (): Promise<string | null> => {
    const notes = read(true).things.map((t) => t.note);
    const extra = init.extraContext ? await init.extraContext() : null;
    const parts = [extra, ...notes].filter((x): x is string => !!x);
    return parts.length > 0 ? parts.join("\n\n") : null;
  };
  const [picks, setPicks] = createSignal<Picks>(init.picks ?? readPick());
  const [busy, setBusy] = createSignal(false);
  const [blindNext, setBlindNext] = createSignal(own ? false : readFlag(BLIND_KEY));
  const [about, setAbout] = createSignal<About | null>(null);
  const [scope, setScopeState] = createSignal<ReadScope>(DEFAULT_SCOPE);
  const [attach, setAttach] = createSignal(true);
  const focusPrompt: { run: () => void } = { run: () => undefined };
  let filesNow: readonly DraftAttachment[] = [];
  const [files, setFilesSignal] = createSignal<readonly DraftAttachment[]>([]);
  let fileSeq = 0;
  const setFiles = (next: readonly DraftAttachment[]) => {
    filesNow = next;
    setFilesSignal(next);
  };
  const revokeAttachment = (a: DraftAttachment) => {
    if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
  };
  const addFiles = (list: readonly File[]) => {
    if (list.length === 0) return;
    const added: DraftAttachment[] = [];
    for (const file of list) {
      if (filesNow.length + added.length >= DRAFT_ATTACHMENTS_MAX) {
        src.notify(S.agents.pane.attach.max(DRAFT_ATTACHMENTS_MAX));
        break;
      }
      if (file.size === 0) {
        src.notify(S.agents.pane.attach.empty);
        continue;
      }
      const kind = classifyClientFile(file);
      if (kind === "image" && file.size > ATTACH_IMAGE_MAX_BYTES) {
        src.notify(S.agents.pane.attach.tooLargeImage);
        continue;
      }
      if (kind === "text" && file.size > ATTACH_TEXT_MAX_BYTES) {
        src.notify(S.agents.pane.attach.tooLargeText);
        continue;
      }
      if (file.size > ATTACH_FILE_MAX_BYTES) {
        src.notify(S.agents.pane.attach.tooLargeFile);
        continue;
      }
      const name = file.name?.trim() || (kind === "image" ? `image-${++fileSeq}.png` : `attachment-${++fileSeq}`);
      const previewUrl = kind === "image" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function" ? URL.createObjectURL(file) : null;
      added.push({ id: `f-${++fileSeq}`, file, name, kind, bytes: file.size, previewUrl });
    }
    if (added.length > 0) setFiles([...filesNow, ...added]);
  };
  const removeFile = (id: string) => {
    const found = filesNow.find((f) => f.id === id);
    if (!found) return;
    revokeAttachment(found);
    setFiles(filesNow.filter((f) => f.id !== id));
  };
  const clearFiles = () => {
    if (filesNow.length === 0) return;
    for (const f of filesNow) revokeAttachment(f);
    setFiles([]);
  };
  const uploadFiles = async (): Promise<string[]> => {
    if (filesNow.length === 0) return [];
    const uploaded = await Promise.all(filesNow.map((a) => src.api.uploadAgentAttachment(a.file)));
    return uploaded.map((u) => u.id);
  };
  const hasBinaryFile = () => files().some((f) => f.kind === "file");
  onCleanup(() => {
    for (const f of filesNow) revokeAttachment(f);
    filesNow = [];
  });

  /** ユーザーがエージェント選択を手動変更したか。未操作の間は設定のデフォルト選択（またはブラウザの前回記憶値）に従う。 */
  let touched = init.picks !== undefined || Object.keys(untrack(picks)).length > 0;
  /** 現在の選択が AI 設定のデフォルト選択（aiPrefs）由来かどうか（設定側でデフォルト選択が解除された際に追従してクリアするため）。 */
  let fromPrefs = false;
  createEffect(
    () => aiPrefs(),
    (prefs) => {
      if (touched) return;
      // 未インストールのエージェントが含まれていても picked() 側でフィルタされるため、ここでは全設定を展開する
      const start = startPicks(prefs, () => true);
      if (Object.keys(start).length > 0) {
        fromPrefs = true;
        setPicks(start);
      } else if (fromPrefs) {
        fromPrefs = false;
        setPicks({});
      }
    },
  );
  // デフォルト選択が未設定かつ記憶値もない場合は、直近の相談で使用されたエージェントを初期選択にする
  if (!touched) {
    void (async () => {
      try {
        const last = await src.lastConsult();
        if (last && !touched && !fromPrefs && Object.keys(untrack(picks)).length === 0) setPicks({ [last.agent]: [last.options ?? {}] });
      } catch {
        // 履歴取得に失敗した場合は未選択状態のまま開始する
      }
    })();
  }

  const picked = () => Object.keys(picks()).filter((id) => agents().some((a) => a.id === id && (a.found || a.source === "registry")));
  const count = () => picked().reduce((n, id) => n + (picks()[id]?.length ?? 0), 0);
  /** 相談モード非対応の CLI エージェントが選択に含まれているかを判定する。 */
  const cliPicked = () => picked().some((id) => agents().find((a) => a.id === id)?.protocol === "cli");
  const consultBlocked = () => cliPicked();
  const setPick = (id: string, list: Record<string, string>[] | null) => {
    touched = true;
    const now = { ...picks() };
    if (list && list.length > 0) {
      // 新規にチェックを入れたエージェントは、AI 設定の「エージェント」で指定された初期オプション値を適用して開始する
      const fresh = !(id in now) && list.length === 1 && Object.keys(list[0]!).length === 0;
      now[id] = fresh ? [startOptions(untrack(aiPrefs), id)] : list;
    } else delete now[id];
    setPicks(now);
    if (!own) writePick(now);
  };
  const pickOnly = (id: string, variants: Record<string, string>[]) => {
    touched = true;
    const now = { [id]: variants.length > 0 ? variants : [{}] };
    setPicks(now);
    if (!own) writePick(now);
  };
  /** API 送信用のエージェント指定リスト（オプション指定があれば `{ id, options }`、なければエージェント ID 文字列を構成数分並べる）。 */
  const pickList = () =>
    picked().flatMap((id) =>
      (picks()[id] ?? [{}]).map((values) => {
        const o = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== ""));
        return Object.keys(o).length > 0 ? { id, options: o } : id;
      }),
    );

  /** 送信完了後にピン留めと添付ファイルをリセットする（新規依頼は動的追従に戻し、スレッド追加入力は元の対象行を維持する）。 */
  const sentNow = () => {
    clearFiles();
    // コメント・問題リスト本体のクリアはセッションストア側のコールバックが行う
    if (!own || init.live !== undefined) {
      setStored([]);
      return setLiveOff(false);
    }
    setStored(storedNow.filter((p) => p.kind === "place"));
  };

  /** 作業コピーへの編集を伴う依頼タスクを開始する。 */
  async function ask(): Promise<void> {
    const text = prompt().trim();
    // 個別の承認レベルが未指定の構成には、AI 設定の「権限と承認」で指定されたデフォルト承認レベルを適用する
    const list = withApprovalDefault(pickList(), untrack(aiPrefs).approval);
    if (!text || list.length === 0 || busy()) return;
    setBusy(true);
    try {
      const items = sendTargets(false);
      const t = read(true).aim();
      const { excerpt: _excerpt, ...sent } = t ?? { file: "" };
      // ターゲットが単一の行範囲・シーン（または指定なし）の場合は従来の単一 target 形式で送り、複数またはシナリオ外ターゲットを含む場合は targets 配列も併送する
      const single = items.length === 0 || (items.length === 1 && (items[0]!.kind === "lines" || items[0]!.kind === "scene"));
      // 対象行の本文添付が有効な場合は行範囲を解決する（サーバーはディスク上のファイルを読むため、先に未保存の編集をフラッシュする）
      const range = single && t && attach() ? consultRange(t, (f, label) => src.sceneRange(f, label)) : null;
      const asked = t ? (range ? { ...sent, line: range.from, ...(range.to > range.from ? { to: range.to } : {}), attach: true } : sent) : undefined;
      const attachText = about()?.text ?? null;
      const note = await sendNote();
      const attachmentIds = await uploadFiles();
      const body = withPickedContext(attachText ? withAttachment(text, attachText) : text, note);
      const made = await src.api.startAgents(body, list, asked, blindNext() && list.length > 1, init.thread, single ? undefined : items, attachmentIds.length > 0 ? attachmentIds : undefined);
      setPrompt("");
      setAbout(null);
      // 送信完了後に対象スコープを初期状態へリセットする
      sentNow();
      // タスク一覧全体の再取得完了を待たず、生成されたタスクを先に画面へ反映してスレッド遷移を即座に行う
      created(made);
      void reload();
    } catch (e) {
      src.notify(S.agents.failed(errorText(e)));
    } finally {
      setBusy(false);
    }
  }

  /**
   * 読み取り専用の相談リクエストを送信する（履歴は依頼と同じスレッド一覧に記録される）。
   * シナリオ行範囲が 2 箇所以上選択されている場合はテキスト回答のみとし、コード置換案の生成や単一範囲向けの定型クイック操作は行わない。
   */
  async function sendConsult(what: Pick<ConsultRequestBody, "mode"> & Partial<ConsultRequestBody>): Promise<void> {
    const list = pickList();
    if (list.length === 0 || busy()) return;
    if (filesNow.some((f) => f.kind === "file")) return src.notify(S.agents.pane.attach.consultNoBinary);
    // 入口アクションでターゲットを設定した直後に同期送信されるケースがあるため、非リアクティブな最新値（read(true)）を参照する
    const now = read(true);
    const many = now.places.length > 1;
    if (many && what.mode === "action") return src.notify(S.agents.consulting.oneRange);
    const at = many ? null : now.aim(true);
    const lines = at ? consultRange(at, (f, label) => src.sceneRange(f, label)) : null;
    // 行範囲なしで相談できるのは、アセット・キャラクター・画面パーツ対象、外部添付ファイル対象、その継続スレッド、または複数行範囲の自由相談のみ（定型操作は単一行範囲が必須）
    const rangeless = !lines && what.mode === "chat" && (many || now.things.length > 0 || filesNow.length > 0 || init.noRange === true);
    if (!lines && !rangeless) return src.notify(S.agents.consulting.needTarget);
    setBusy(true);
    try {
      // サーバー側はディスク上のシナリオを読むため、「未保存の本文を含める」が有効なら送信前にエディタの未保存変更を保存する
      const range = scope();
      if (range.unsaved) await src.flush();
      // 単一行範囲の場合はトップレベルの file / from / to で渡し（シナリオ外ターゲットを併用しない限り targets 配列は省略）、
      // 複数行範囲の場合はトップレベルの行指定を省いて targets 配列側に各範囲と本文添付フラグを含める
      const items = sendTargets(true);
      const plain = many ? items : items.map(({ attach: _attach, ...rest }) => rest as SendTarget);
      const listed = !many && plain.every((i) => i.kind === "lines" || i.kind === "scene") ? [] : plain;
      // 特定の提案に対する質問モードであれば、提案の変更差分テキストをプロンプト末尾に添付する
      const attach = about()?.text ?? null;
      const extra = await sendNote();
      const mergeExtra = (base: string) => withPickedContext(attach ? withAttachment(base, attach) : base, extra);
      const sent =
        attach || extra
          ? what.mode === "chat"
            ? { ...what, message: mergeExtra(what.message ?? "") }
            : what.instruction
              ? { ...what, instruction: mergeExtra(what.instruction) }
              : what
          : what;
      // 前後のコンテキスト行数や除外資料の指定がデフォルトから変更されている場合のみリクエストパラメータに含める
      const fields = scopeFields(range, await src.references().catch(() => []));
      const attachmentIds = await uploadFiles();
      const made = await src.api.consult({ ...sent, ...(lines ?? {}), ...fields, agents: list, ...(listed.length > 0 ? { targets: listed } : {}), ...(attachmentIds.length > 0 ? { attachments: attachmentIds } : {}), ...(blindNext() && list.length > 1 ? { blind: true } : {}), ...(init.thread ? { thread: init.thread } : {}) });
      setPrompt("");
      setAbout(null);
      // 既存スレッドへの追加相談では同一行範囲を引き続き対象に維持する（新規相談やアセット等の相談では固定を残さない）
      const keep = own && now.list.length === 0 && at && now.things.length === 0 ? at : null;
      sentNow();
      if (keep) setTarget(keep);
      const first = list[0]!;
      src.rememberConsult(typeof first === "string" ? { agent: first } : { agent: first.id, ...(first.options ? { options: first.options } : {}) });
      created(made);
      void reload();
    } catch (e) {
      src.notify(S.agents.failed(errorText(e)));
    } finally {
      setBusy(false);
    }
  }

  return {
    prompt,
    setPrompt,
    pins,
    pin,
    pinThing,
    mark,
    dropPin,
    target,
    setTarget,
    unpin,
    liveOff,
    setLiveOff,
    live,
    liveThing,
    pinsNow,
    clearPins: () => {
      init.comments?.clear();
      init.problems?.clear();
      setStored([]);
      setLiveOff(false);
    },
    pinLive: () => {
      const t = liveThing();
      const l = live();
      if (t) pinThing(t);
      else if (l) pin(l);
    },
    dropLive: () => {
      if (liveThing()) init.thing?.off();
      else setLiveOff(true);
    },
    here: () => ({ place: src.cursor(), thing: hereThing() }),
    places,
    things,
    aim,
    sendTargets,
    sendNote,
    sent: sentNow,
    picks,
    setPick,
    picked,
    count,
    consultBlocked,
    busy,
    blindNext,
    setBlind: (on) => {
      setBlindNext(on);
      if (!own) writeStore(BLIND_KEY, on ? "1" : "0");
    },
    attach,
    setAttach,
    scope,
    setScope: (patch) => setScopeState({ ...scope(), ...patch }),
    about,
    setAbout,
    pickOnly,
    operate: (action) => {
      const instruction = prompt().trim();
      if (CONSULT_NEEDS_INSTRUCTION.includes(action) && !instruction) {
        src.notify(S.agents.consulting.needInstruction);
        focusPrompt.run();
        return;
      }
      void sendConsult({ mode: "action", action, ...(instruction ? { instruction } : {}) });
    },
    submit: () => {
      void ask();
    },
    focusPrompt,
    comments: () => init.comments?.count() ?? null,
    clearComments: () => dropPin("comments"),
    commentShots: () => init.comments?.shots() ?? 0,
    problems: () => init.problems?.list() ?? [],
    dropProblem: (key) => init.problems?.drop(key),
    clearProblems: () => dropPin("problems"),
    thing,
    files,
    addFiles,
    removeFile,
    clearFiles,
    uploadFiles,
    hasBinaryFile,
  };
}
