/**
 * プレビュー上の要素選択（ピック機能、docs/design/ai-mode.md 第 10 章 4・第 7 章）。
 * プレイヤー iframe（ゲーム側オリジン）と Studio 間の `postMessage` プロトコル型定義および Studio 側の受信バリデーション（`pickReply`）を提供する。
 *
 * マウス移動やクリック入力は Studio 側のオーバーレイが受け取り、正規化座標（0〜1）のみをプレイヤーへ送信する。ゲーム画面に直接クリックが届かないため、
 * ピック操作でシナリオが進行せず、一時停止中でも要素を選択できる。開発サーバー上のプレイヤーは描画要素に付与された `data-lim-source`（`ファイル:行`）から座標下の要素を返す。
 * 行ジャンプ直後に状態から再構築された背景・立ち絵にはソース行属性がないため、プレイヤーからは種別と名前（キャラクター ID や背景パス）のみを返し、
 * 実際にその要素を表示した行は Studio 側が自身の行状態（Sweep）と照合して特定する（プレイヤーから届いた名前は Studio 側の既知状態と一致するもののみ採用する）。
 *
 * ゲーム側オリジンではプロジェクトの任意スクリプトが動作するため、受信メッセージは信頼せず、ピック待機中に対象 iframe から届いた規定フォーマットのメッセージのみを受け入れる
 * （ファイルと行番号は Studio が認識しているシナリオ範囲のみ有効とし、任意テキストは受け取らない）。ピック完了で起きるのは対象チップの追加と入力欄フォーカスのみで、
 * 自動送信・ファイル書き込み・画面遷移は発生しない。この通信はテストプレイ中継（`origin-split.ts`）とは独立した親子フレーム間の直接 `postMessage` で行う。
 */

/** ピック可能な主要要素の種別（message: メッセージウィンドウ、background: 背景、sprite: 立ち絵、choice: 選択肢）。 */
export const PICK_KINDS = ["message", "background", "sprite", "choice"] as const;
export type PickKind = (typeof PICK_KINDS)[number];

/**
 * 詳細 DOM 要素の種別（レビューコメントの画面箇所指定などで使用）。
 * message: メッセージウィンドウ, name: 名前欄, face: 顔グラフィック, background: 背景, sprite: 立ち絵,
 * choice: 選択肢（個別ボタンを含む）, menu: メニュー / クイックメニュー, image: 画像 / 演出, ui: プラグイン UI / 画面パーツ。
 */
export const PICK_DETAIL_KINDS = ["message", "name", "face", "background", "sprite", "choice", "menu", "image", "ui"] as const;
export type PickDetailKind = (typeof PICK_DETAIL_KINDS)[number];

/** 詳細 DOM 要素の検出結果（名前欄の表示名、個別選択肢テキスト、メニューボタン名、プラグイン UI 要素名など）。 */
export interface PickDetail {
  kind: PickDetailKind;
  name?: string;
}

/** 画面上の正規化矩形範囲（0〜1 の割合）。 */
export interface PickBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** ソース行情報を持つ要素（`source` は `data-lim-source` と同じ `"ファイル:行"` 形式で、ファイル名は拡張子 `.lim` を除いた名前）。 */
export interface PickSourced {
  source: string;
  kind: PickKind;
}

/** 名前ベースで識別する要素の種別（状態から再構築され `data-lim-source` を持たない背景・立ち絵）。 */
export const PICK_NAMED_KINDS = ["background", "sprite"] as const;

/** ソース行情報を持たない要素。`name` は立ち絵ならキャラクター ID（`data-who`）、背景なら画像パス（`data-bg`）。 */
export interface PickNamed {
  kind: (typeof PICK_NAMED_KINDS)[number];
  name: string;
}

/** ピック対象の要素（ソース行付き、または種別＋名前指定）。 */
export type PickElement = PickSourced | PickNamed;

/** Studio 画面 → プレイヤー iframe への送信メッセージ。プレイヤー側は親ウィンドウ（Studio オリジン）からのメッセージのみ受け付ける。 */
export type PickMessage =
  /** ピックモードを開始する。`labels` はハイライト枠のラベルに表示する種別名（`textContent` でのみ描画）、`detail: true` の場合は詳細 DOM 要素も検出する。 */
  | { type: "liminalia:pick-start"; labels: Record<PickKind, string>; detail?: boolean; detailLabels?: Partial<Record<PickDetailKind, string>> }
  /** 正規化座標（0〜1）下の要素をハイライト枠で囲む（`null` でハイライト解除）。 */
  | { type: "liminalia:pick-hover"; at: { x: number; y: number } | null }
  /** 指定座標下の要素を確定して `pick-result` で返させる。 */
  | { type: "liminalia:pick-at"; x: number; y: number }
  /** 正規化矩形範囲（0〜1）内の要素を確定して `pick-result` で返させる。 */
  | { type: "liminalia:pick-box"; box: PickBox }
  /** Studio の要素一覧でホバー・選択中の要素をプレイヤー上でハイライトする（`null` で解除）。ソース行情報がない要素は `named` で種別と名前を指定する。 */
  | { type: "liminalia:pick-mark"; source: string | null; named?: PickNamed | null }
  /** ピックモードを終了し、ハイライト表示を解除する。 */
  | { type: "liminalia:pick-stop" };

/** プレイヤー iframe → Studio 画面への返信メッセージ。 */
export type PickReply =
  /** 現在画面上に表示されているピック可能要素の一覧（可視要素のみ、最大 `PICK_MAX_ELEMENTS` 件）。ピック開始時および画面更新時に送信される。 */
  | { type: "liminalia:pick-elements"; elements: PickElement[] }
  /** 現在ホバー中の要素（`pick-hover` への応答、該当なしは `null`）。`detail` は詳細 DOM 要素モード時のみ付与される。 */
  | { type: "liminalia:pick-hovered"; element: PickElement | null; detail?: PickDetail | null }
  /** `pick-at` / `pick-box` による選択結果（該当要素なしは `null`）。`detail` は詳細 DOM 要素モード時のみ付与される。 */
  | { type: "liminalia:pick-result"; element: PickElement | null; detail?: PickDetail | null }
  /** プレイヤー側でピックモードがキャンセルされた通知（Esc キー押下時など）。 */
  | { type: "liminalia:pick-ended" };

/** 要素一覧の最大件数および `source` 文字列の最大長。 */
export const PICK_MAX_ELEMENTS = 32;
export const PICK_SOURCE_MAX = 200;
/** ハイライト枠ラベルに表示する種別名の最大文字数。 */
export const PICK_LABEL_MAX = 40;
/** 名前識別要素（`PickNamed`）の `name` の最大文字数。 */
export const PICK_NAME_MAX = 200;

/** `"ファイル:行"` 形式の文字列をパースする（行番号は 1〜999999 の整数）。不正な形式は null を返す。 */
export function parseSource(source: unknown): { file: string; line: number } | null {
  if (typeof source !== "string" || source.length > PICK_SOURCE_MAX) return null;
  const at = source.lastIndexOf(":");
  if (at <= 0) return null;
  const file = source.slice(0, at);
  const digits = source.slice(at + 1);
  if (!/^[1-9]\d{0,5}$/.test(digits)) return null;
  return { file, line: Number(digits) };
}

/** 未知の値を検証して正規化された `PickNamed` に変換する（背景または立ち絵で、`name` が非空かつ上限長以内の場合のみ有効、それ以外は null）。 */
export function pickNamed(v: unknown): PickNamed | null {
  if (!v || typeof v !== "object") return null;
  const e = v as { kind?: unknown; name?: unknown };
  const kind = PICK_NAMED_KINDS.find((k) => k === e.kind);
  if (!kind || typeof e.name !== "string" || e.name === "" || e.name.length > PICK_NAME_MAX) return null;
  return { kind, name: e.name };
}

const element = (v: unknown): PickElement | null => {
  if (!v || typeof v !== "object") return null;
  const e = v as { source?: unknown; kind?: unknown };
  // source がない場合は種別＋名前形式（PickNamed）として解釈し、両方ある場合はソース行付き要素を優先する
  if (e.source === undefined) return pickNamed(v);
  const kind = PICK_KINDS.find((k) => k === e.kind);
  if (!kind || !parseSource(e.source)) return null;
  return { source: e.source as string, kind };
};

/** 同一要素判定用のユニークキーを生成する（要素一覧の重複排除やハイライト照合に使用）。 */
export const pickKey = (e: PickElement): string => ("source" in e ? `${e.kind}|${e.source}` : `${e.kind}||${e.name}`);

/** 未知の値を検証して正規化された `PickDetail` に変換する（不正な場合は null）。 */
export function pickDetail(v: unknown): PickDetail | null {
  if (!v || typeof v !== "object") return null;
  const e = v as { kind?: unknown; name?: unknown };
  const kind = PICK_DETAIL_KINDS.find((k) => k === e.kind);
  if (!kind) return null;
  if (e.name === undefined) return { kind };
  if (typeof e.name !== "string") return null;
  const name = e.name.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, PICK_NAME_MAX);
  return name ? { kind, name } : { kind };
}

/** 未知の値を検証して正規化された `PickBox`（座標 0〜1、幅・高さが正）に変換する（不正な場合は null）。 */
export function pickBox(v: unknown): PickBox | null {
  if (!v || typeof v !== "object") return null;
  const b = v as { x?: unknown; y?: unknown; width?: unknown; height?: unknown };
  if (!unit(b.x) || !unit(b.y) || !unit(b.width) || !unit(b.height)) return null;
  if (b.width <= 0 || b.height <= 0) return null;
  const round = (n: number) => Math.round(n * 10000) / 10000;
  const width = round(Math.min(b.width, 1 - b.x));
  const height = round(Math.min(b.height, 1 - b.y));
  if (width <= 0 || height <= 0) return null;
  return { x: round(b.x), y: round(b.y), width, height };
}

/**
 * プレイヤーから受信したメッセージを検証し、規定フォーマットの `PickReply` のみを通す（構造・文字列長・配列上限を検証し、余分なプロパティは破棄する）。
 * ファイルや行番号の実在確認は受信した Studio 側で行う。規定外のメッセージは null を返す。
 */
export function pickReply(m: unknown): PickReply | null {
  if (!m || typeof m !== "object") return null;
  const v = m as Record<string, unknown>;
  if (v.type === "liminalia:pick-ended") return { type: v.type };
  if (v.type === "liminalia:pick-hovered" || v.type === "liminalia:pick-result") {
    const detail = v.detail === undefined ? undefined : v.detail === null ? null : pickDetail(v.detail);
    if (v.detail !== undefined && v.detail !== null && !detail) return null;
    const withDetail = detail === undefined ? {} : { detail };
    if (v.element === null) return { type: v.type, element: null, ...withDetail };
    const e = element(v.element);
    return e ? { type: v.type, element: e, ...withDetail } : null;
  }
  if (v.type === "liminalia:pick-elements") {
    if (!Array.isArray(v.elements)) return null;
    const out: PickElement[] = [];
    for (const item of v.elements.slice(0, PICK_MAX_ELEMENTS)) {
      const e = element(item);
      // 不正な要素は個別に除外し、配列全体は破棄しない
      if (e) out.push(e);
    }
    return { type: v.type, elements: out };
  }
  return null;
}

/** 0 以上 1 以下の有限数（正規化座標として有効な値）か判定する。 */
export const unit = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1;

/** 種別ラベルマップを検証し、既知の種別のみ最大長で切り詰めて整形する（不足キーは空文字、プレイヤー側の受信検証でも使用）。 */
export function pickLabels(raw: unknown): Record<PickKind, string> {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const text = (k: PickKind) => (typeof r[k] === "string" ? (r[k] as string).slice(0, PICK_LABEL_MAX) : "");
  return { message: text("message"), background: text("background"), sprite: text("sprite"), choice: text("choice") };
}

/** 詳細 DOM 要素の種別ラベルマップを最大長で切り詰めて整形する。 */
export function pickDetailLabels(raw: unknown, base?: Record<PickKind, string>): Record<PickDetailKind, string> {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const fallback = base ?? pickLabels(raw);
  const text = (k: PickDetailKind) => (typeof r[k] === "string" ? (r[k] as string).slice(0, PICK_LABEL_MAX) : k in fallback ? fallback[k as PickKind] : "");
  return {
    message: text("message"),
    name: text("name"),
    face: text("face"),
    background: text("background"),
    sprite: text("sprite"),
    choice: text("choice"),
    menu: text("menu"),
    image: text("image"),
    ui: text("ui"),
  };
}

// ---- 提案の並列比較プレビューで現在表示中の選択肢通知（プレイヤー → Studio 画面） ----

/**
 * Studio 内の比較プレビュー iframe（`?play=1`）が現在表示している選択肢テキスト一覧を通知するメッセージ（非表示時は空配列）。
 * 並列比較画面で「すべての案で同じ選択肢を選ぶ」操作を可能にするために使い、テキストは選択肢ボタン表示とプレイヤーへの `choose` 送信のみに使用する（AI プロンプトには含めない）。
 */
export type PlayOffered = { type: "liminalia:play-offered"; options: string[] };

/** 通知する選択肢の最大件数と、選択肢 1 件あたりの最大文字数。 */
export const PLAY_OFFER_MAX = 12;
export const PLAY_OFFER_TEXT_MAX = 120;

/**
 * プレイヤーから受信した選択肢通知メッセージを検証し、件数・文字数上限で切り詰めた文字列配列を返す（非文字列や空文字列は除外、形式不正は null）。
 * ゲーム内の任意スクリプトからも送信可能なため、Studio 側で送信元 iframe とオリジンを検証したうえで UI の選択肢一覧表示のみに使用する。
 */
export function playOffered(m: unknown): string[] | null {
  if (!m || typeof m !== "object") return null;
  const v = m as { type?: unknown; options?: unknown };
  if (v.type !== "liminalia:play-offered" || !Array.isArray(v.options)) return null;
  return v.options
    .slice(0, PLAY_OFFER_MAX)
    .filter((x): x is string => typeof x === "string" && x.trim() !== "")
    .map((x) => x.trim().slice(0, PLAY_OFFER_TEXT_MAX));
}
