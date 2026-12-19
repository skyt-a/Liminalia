/**
 * キャラクター定義（`cast.json` の `cast`）のスキーマと立ち絵の解決規則。構文チェック、描画、インポータで共通の規則を使用する。
 *
 * データ構造と解決順序は Tyrano Tatie（tatie）の設定形式と互換性を持つ:
 * キャラクター → 立ち絵セット（`appearance`: 服装・時間帯・状態など） → 差分（`variant`: 表情・ポーズ） → 画像と枠（`frame`）。
 * tatie とは異なり、`frame` を省略した差分も記述可能（画像の実寸で画面下部中央に表示。TyranoScript の `[chara_new]` 互換）。
 */
import type { CastSubject } from "./ast.ts";

export interface CastPosition {
  left: number;
  top: number;
}

/** 差分の表示枠。指定時の既定サイズは 632×843、既定の立ち位置座標は `left` / `center` / `right` ともに `(0, 0)`（tatie と同一）。 */
export interface CastFrame {
  width?: number;
  height?: number;
  /** 立ち位置名から左上座標へのマップ。 */
  positions?: Record<string, CastPosition>;
  /**
   * 左右反転（`@chara` の `flip`）時の基準軸となる、画像左端からの X 座標（元画像の px 単位、省略時は画像中央）。
   * Studio の「頭の大きさを揃える」機能で、反転時に差分間で顔の位置が横ずれしないよう設定される。
   */
  flipAxis?: number;
}

export interface CastVariant {
  /**
   * 立ち絵画像のパス（`characters` からの相対パス）。パーツ合成差分（`parts` 使用時）ではサムネイルやサイズ基準用の代表画像となり、空文字の場合は最下層レイヤーの画像が使われる。
   */
  image: string;
  /**
   * パーツ合成差分の構成（立ち絵セットの `layers` 名 → 使用するパーツ画像名。`""` 指定時はそのレイヤーを非表示）。
   * 未指定のレイヤーはそのレイヤーの `default`（未設定なら非表示）を使用し、下層から順に重ねて 1 枚の立ち絵として描画する。
   */
  parts?: Record<string, string>;
  /** 画像差し替え時にブラウザキャッシュを回避するためのクエリ用キャッシュキー。 */
  cacheKey?: string;
  /** 表示枠。省略時は画像の実寸で画面下部中央に表示される。 */
  frame?: CastFrame;
  /**
   * 口パク用の重ね合わせ画像配列（`characters` からの相対パス。`image` と同サイズで口部分のみを描画した差分）。
   * 「半開き → 全開」の順に並べ、発話中に `image` の上へ重ねて切り替える。
   */
  lip?: string[];
  /** まばたき用の重ね合わせ画像配列（「半目 → 閉じ目」の順）。一定間隔で `image` の上へ重ねて表示する。 */
  blink?: string[];
  /** 顔グラフィック用の個別画像パス（`characters` からの相対パス）。省略時は立ち絵セットの `face` 矩形で立ち絵から切り出す。 */
  face?: string;
  /**
   * 静止画の代わりにプラグインや組み込みレンダラで描画する立ち絵モデル設定（Live2D、Spine、`sway` など）。
   * `type` で描画方式（`WebPlugin` の `extensions.spriteParts`）を選択し、その他のプロパティは各レンダラに渡される。`image` は配置とサイズ決定用の基準画像として使われる。
   * キャラクター直下の `model` と同じ `type` の場合はプロパティがマージされる（キャラクター側にモデル本体、差分側に表情やモーションだけを指定する使い方が可能）。
   */
  model?: CastModel;
}

/** 立ち絵モデル描画の設定オブジェクト。`type` 以外のフィールドは各レンダラプラグインが定義する。 */
export interface CastModel {
  type: string;
  [key: string]: unknown;
}

/**
 * パーツ合成レイヤー内の選択肢となる画像定義。`characters` からの相対パス文字列、または `{ image, x, y }` 形式で指定する。
 * `x`、`y` は合成キャンバス左上からの描画オフセット（px、省略時は 0）。余白をトリミングしたパーツ画像をベース立ち絵の位置に合わせる際に使用する。
 */
export type CastLayerImage = string | { image: string; x?: number; y?: number };

/**
 * パーツ合成の 1 レイヤー定義（素体、衣装、顔、目、口、眉、頬染めなど）。配列の先頭が最背面になる。
 * 各パーツ画像は同一キャンバスサイズ（PSD 書き出し相当）で揃えるか、トリミング画像に `options` の `x`、`y` でオフセットを指定する。
 */
export interface CastLayer {
  name: string;
  /** パーツ名から画像パス（または `{ image, x, y }`）へのマップ。 */
  options: Record<string, CastLayerImage>;
  /** 差分の `parts` でこのレイヤーが指定されなかった場合に使用する既定パーツ名（省略時は非表示）。 */
  default?: string;
}

export interface CastAppearance {
  /** 立ち絵セットの表示名。 */
  label?: string;
  /** パーツ合成のレイヤー定義配列。差分の `parts` で各レイヤーのパーツを選択するほか、`@chara` で `smile+blush` のように `+` 区切りでパーツを上書き合成できる。 */
  layers?: CastLayer[];
  /** 差分名を指定せずに表示した際の標準の差分。省略時は `normal` → `default` の順で存在するものが使われる。 */
  defaultVariant?: string;
  /** 顔グラフィック表示用に立ち絵（パーツ合成時は合成後の画像）から切り出す矩形範囲（px）。差分個別の `face` 画像が未設定の場合に使用する。 */
  face?: FaceRect;
  variants: Record<string, CastVariant>;
}

export interface CastEntry {
  /** `appearance` パラメータ省略時に使用する既定の立ち絵セット名。 */
  defaultAppearance?: string;
  /** シナリオ台詞行での話者名（キャラクター ID と異なる場合に指定）。口パクやメッセージ装飾の対象キャラクター判定に使用する。 */
  speaker?: string;
  /** 名前欄の文字色（`"#e05a7a"` などの CSS カラー）。省略時はシステム UI の既定色を使用する。 */
  color?: string;
  /**
   * このキャラクターの台詞本文のテキストスタイル（メッセージウィンドウ、NVL、吹き出し共通）。
   * `color` は文字色、`font` はフォント（CSS の `font-family`）、`italic` は斜体指定。省略項目はプロジェクトの既定設定（`ui.text`）に従い、本文内の `{c …}` 等のインライン装飾が優先される。
   */
  text?: CastText;
  /** このキャラクターの発話時に名前欄の背景として表示する画像パス（`images` からの相対パス。テキストは重ねて表示され、省略時は `ui.name.image` に従う）。 */
  nameImage?: string;
  /** このキャラクターの発話中に使用するメッセージウィンドウ画像（`images` からの相対パス。`@window-image` 指定が優先され、省略時は `ui.message.image` に従う）。 */
  windowImage?: string;
  /** 立ち絵セットのマップ。立ち絵を持たないキャラクター（名前色のみ設定する話者など）は空オブジェクトでよい。 */
  appearances: Record<string, CastAppearance>;
  /**
   * このキャラクターの全差分に共通適用する立ち絵モデル設定（差分の `model` と同形式。差分側に異なる `type` があれば差分側を優先し、同一 `type` なら設定をマージする）。
   * `{ "type": "sway" }` を指定すると一枚絵の立ち絵に呼吸・首の傾き・髪揺れのアニメーションを付与できる。
   * 公式プラグイン導入時は `{ "type": "live2d", "src": "…" }`（Live2D）や `{ "type": "spine", "src": "…" }`（Spine）も指定可能。
   */
  model?: CastModel;
  /**
   * 登場順の自動配置における優先配置側。`left` は左寄せ、`right` は右寄せにする（同じ側どうしは登場順）。
   * `at=` 等で立ち位置を明示して表示した場合には影響しない。
   */
  side?: "left" | "right";
}

export type Cast = Record<string, CastEntry>;

/** キャラクター別の台詞テキストスタイル設定（`CastEntry.text`）。 */
export interface CastText {
  color?: string;
  font?: string;
  italic?: boolean;
}

/** 立ち絵画像内の切り出し矩形範囲（画像左上からの px 単位）。 */
export interface FaceRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 話者名に対応するキャラクター ID を解決する（キャラクター ID が一致し別の `speaker` が設定されていないエントリ → `speaker` が一致するエントリの順で検索し、該当なしは `null`）。 */
export function castForSpeaker(cast: Readonly<Record<string, CastEntry>>, speaker: string): string | null {
  const own = cast[speaker];
  if (own && (own.speaker === undefined || own.speaker === speaker)) return speaker;
  return Object.keys(cast).find((k) => cast[k]?.speaker === speaker) ?? null;
}

/** 差分の顔グラフィック設定を解決する。差分個別の `face` 画像 → 立ち絵セットの `face` 切り出し範囲の順で探し、どちらも無ければ `null` を返す。 */
export function variantFace(appearance: CastAppearance | undefined, variant: CastVariant): { image: string } | { crop: FaceRect } | null {
  if (variant.face) return { image: variant.face };
  return appearance?.face ? { crop: appearance.face } : null;
}

export const DEFAULT_APPEARANCE = "default";
/** `frame` の幅・高さ省略時の既定サイズ（tatie と同一）。 */
export const DEFAULT_FRAME_SIZE = { width: 632, height: 843 } as const;
/** `frame` を持つ差分に標準で存在する基本立ち位置名。 */
export const FRAME_POSITIONS = ["left", "center", "right"] as const;
/** 自動配置を表す予約済みの立ち位置名。 */
export const AUTO_POSITION = "auto";

/** 使用する立ち絵セット名を解決する（明示指定 → `defaultAppearance` → `"default"` → 先頭エントリの順で存在するものを返す）。 */
export function appearanceKey(entry: CastEntry, requested = ""): string {
  const appearances = entry.appearances ?? {};
  if (requested !== "" && appearances[requested]) return requested;
  if (entry.defaultAppearance && appearances[entry.defaultAppearance]) return entry.defaultAppearance;
  if (appearances[DEFAULT_APPEARANCE]) return DEFAULT_APPEARANCE;
  return Object.keys(appearances)[0] ?? DEFAULT_APPEARANCE;
}

/**
 * 差分名省略時に使用する標準の差分名を解決する（`defaultVariant` → `"normal"` → `"default"` → 先頭エントリの順で存在するものを返す）。
 * 先頭エントリへのフォールバックは定義順に依存するため、構文チェック（`castWarnings`）で警告対象となる。
 */
export function baseVariant(appearance: CastAppearance | undefined): string | null {
  const variants = appearance?.variants ?? {};
  return [appearance?.defaultVariant, "normal", "default", Object.keys(variants)[0]].find((k): k is string => !!k && !!variants[k]) ?? null;
}

/**
 * 立ち絵セットと差分を解決する。立ち絵セットは `appearanceKey` の規則で選択し、該当差分が存在しなければ `variant` は `null` となる。
 * `variant` が空文字の場合は標準の差分（`baseVariant`、`@chara` で差分名を省略したとき）を使用する。
 */
export function resolveVariant(entry: CastEntry, appearance: string, variant: string): { appearance: string; variant: CastVariant | null } {
  const key = appearanceKey(entry, appearance);
  const set = entry.appearances?.[key];
  const variants = set?.variants ?? {};
  // "smile+blush" 形式: ベース差分（空なら標準の差分）に指定パーツを上書き合成する（パーツ合成の立ち絵セットのみ対応）
  const [name = "", ...extras] = variant.split("+");
  const baseName = name === "" ? baseVariant(set) : name;
  const base = baseName ? (variants[baseName] ?? null) : null;
  if (extras.length === 0 || !base) return { appearance: key, variant: base };
  const parts = { ...(base.parts ?? {}) };
  for (const extra of extras) {
    const layer = set?.layers?.find((l) => Object.hasOwn(l.options, extra));
    if (!layer) return { appearance: key, variant: null };
    parts[layer.name] = extra;
  }
  return { appearance: key, variant: { ...base, parts } };
}

/** パーツ合成差分の各レイヤー画像パス（`characters` からの相対パス）と配置座標（キャンバス左上からの px）を背面から順に返す。パーツ合成でない場合は `null`。 */
export function variantPlacements(appearance: CastAppearance | undefined, variant: CastVariant): { path: string; x: number; y: number }[] | null {
  const layers = appearance?.layers;
  if (!variant.parts || !layers?.length) return null;
  const out: { path: string; x: number; y: number }[] = [];
  for (const layer of layers) {
    const pick = variant.parts[layer.name] ?? layer.default;
    const option = pick ? layer.options[pick] : undefined;
    if (!option) continue;
    if (typeof option === "string") out.push({ path: option, x: 0, y: 0 });
    else out.push({ path: option.image, x: option.x ?? 0, y: option.y ?? 0 });
  }
  return out;
}

/** パーツ合成差分の各レイヤー画像パス（`characters` からの相対パス）を背面から順に返す。パーツ合成でない場合は `null`。 */
export function variantLayers(appearance: CastAppearance | undefined, variant: CastVariant): string[] | null {
  return variantPlacements(appearance, variant)?.map((p) => p.path) ?? null;
}

/** サムネイル表示やサイズ基準に用いる代表画像パスを返す（`variant.image`、未設定時はパーツ合成の最背面レイヤー画像）。 */
export function variantPreview(appearance: CastAppearance | undefined, variant: CastVariant): string {
  return variant.image || variantLayers(appearance, variant)?.[0] || "";
}

/**
 * 実行時の立ち絵指定の不整合を検証する（構文チェックの `unknown-appearance`、`unknown-variant`、`unknown-position` と同一判定。問題なければ `null`）。
 * `appearance`、`variant`、`at` はランタイム状態の値（`""` は既定値）。描画時は未定義の立ち絵セットは既定セット、未定義の位置は `center` にフォールバックし、未定義の差分は非表示となる。
 */
export function spriteProblem(cast: Readonly<Record<string, CastEntry>>, who: string, appearance: string, variant: string, at: string): { code: string; message: string } | null {
  const entry = cast[who];
  if (!entry) return { code: "unknown-cast", message: `キャラクター ${who} はありません（立ち絵を表示しません）` };
  const appearances = entry.appearances ?? {};
  if (appearance !== "" && !appearances[appearance]) {
    return { code: "unknown-appearance", message: `${who} に立ち絵セット ${appearance} はありません（${appearanceKey(entry)} で表示します）` };
  }
  const key = appearanceKey(entry, appearance);
  const resolved = resolveVariant(entry, key, variant).variant;
  if (!resolved) return { code: "unknown-variant", message: `${who} の ${key} に差分 ${variant === "" ? "（標準の差分）" : variant} はありません（立ち絵を表示しません）` };
  if (at !== "" && at !== AUTO_POSITION && !positionNames(resolved).includes(at)) {
    return { code: "unknown-position", message: `${who} の ${key} / ${variant || "標準の差分"} に立ち位置 ${at} はありません（center に表示します）` };
  }
  return null;
}

/**
 * `cast.json` の定義のうち、エラーではないが暗黙のフォールバックにより意図しない表示になりうる箇所を警告として検出する。
 * - 立ち絵セットが 2 つ以上あるのに既定セット（`defaultAppearance` または `"default"`）がない（先頭エントリが使われる）
 * - 差分が 2 つ以上あるのに標準の差分（`defaultVariant`、`"normal"`、`"default"`）がない（先頭エントリが使われる）
 * - `frame.positions` に基本立ち位置 `left`、`center`、`right` のいずれかが欠けている（欠けた位置は `center`、それも無ければ `(0, 0)` にフォールバックする）
 */
export function castWarnings(cast: Readonly<Record<string, CastEntry>>): ({ who: string; message: string; hint: string } & Omit<CastSubject, "who">)[] {
  const out: ({ who: string; message: string; hint: string } & Omit<CastSubject, "who">)[] = [];
  for (const [who, entry] of Object.entries(cast)) {
    const appearances = entry.appearances ?? {};
    const keys = Object.keys(appearances);
    if (keys.length > 1 && !(entry.defaultAppearance && appearances[entry.defaultAppearance]) && !appearances[DEFAULT_APPEARANCE]) {
      out.push({ who, message: `${who} の既定の立ち絵セットが設定されていないため、最初の ${keys[0]} を使います`, hint: `${who} に "defaultAppearance": "…" を書きます`, kind: "default-appearance" });
    }
    if (entry.defaultAppearance && !appearances[entry.defaultAppearance]) {
      out.push({ who, message: `${who} の defaultAppearance ${entry.defaultAppearance} という立ち絵セットはありません`, hint: keys.join(" / "), kind: "default-appearance" });
    }
    for (const [key, appearance] of Object.entries(appearances)) {
      const variants = Object.keys(appearance.variants ?? {});
      if (appearance.defaultVariant && !appearance.variants?.[appearance.defaultVariant]) {
        out.push({ who, message: `${who} の ${key} の defaultVariant ${appearance.defaultVariant} という差分はありません`, hint: variants.join(" / "), appearance: key, kind: "default-variant" });
      } else if (variants.length > 1 && !["normal", "default", appearance.defaultVariant].some((k) => k && appearance.variants[k])) {
        out.push({ who, message: `${who} の ${key} の標準の差分が設定されていないため、差分を書かずに表示すると最初の ${variants[0]} になります`, hint: `${key} に "defaultVariant": "…" を書きます`, appearance: key, kind: "default-variant" });
      }
      for (const [name, variant] of Object.entries(appearance.variants ?? {})) {
        const positions = variant.frame?.positions;
        if (!variant.frame) continue;
        const missing = FRAME_POSITIONS.filter((p) => !positions?.[p]);
        if (missing.length > 0) {
          out.push({ who, message: `${who} の ${key} / ${name} のフレーム（frame）に立ち位置 ${missing.join("、")} がありません（${positions?.center ? "center" : "左上（0, 0）"}に表示します）`, hint: "frame.positions に書きます", appearance: key });
        }
      }
    }
  }
  return out;
}

/** 表示枠の幅と高さを返す（未指定時は既定サイズ）。 */
export function frameSize(frame: CastFrame): { width: number; height: number } {
  return { width: frame.width ?? DEFAULT_FRAME_SIZE.width, height: frame.height ?? DEFAULT_FRAME_SIZE.height };
}

/**
 * 左右反転時の基準軸位置を、枠幅に対する比率（0〜1）で返す（描画時は画像を枠サイズに伸縮したうえでこの位置を軸に反転する）。
 * `imageWidth` は元画像のピクセル幅。`flipAxis` 未設定時や画像幅が不明な場合は `0.5`（中央）を返す。
 */
export function flipAxisRatio(frame: CastFrame | undefined, imageWidth: number): number {
  const axis = frame?.flipAxis;
  return typeof axis === "number" && Number.isFinite(axis) && imageWidth > 0 ? axis / imageWidth : 0.5;
}

/** 枠内の指定された立ち位置座標を返す。未定義の位置名は `center`、それも無ければ `(0, 0)` にフォールバックする。 */
export function framePosition(frame: CastFrame, at: string): CastPosition {
  return frame.positions?.[at] ?? frame.positions?.center ?? { left: 0, top: 0 };
}

/** その差分に指定可能な立ち位置名の一覧を返す（`auto` を除く）。`frame` がある場合は `left` / `center` / `right` と `positions` のキー、無い場合は `center` のみ。 */
export function positionNames(variant: CastVariant): string[] {
  if (!variant.frame) return ["center"];
  return [...new Set([...FRAME_POSITIONS, ...Object.keys(variant.frame.positions ?? {})])];
}

/** `cast.json` の `cast` オブジェクトのスキーマエラーをキャラクター ID ごとに検証する。 */
export function castProblems(cast: Readonly<Record<string, unknown>>): { who: string; message: string; hint?: string }[] {
  const out: { who: string; message: string; hint?: string }[] = [];
  for (const [who, raw] of Object.entries(cast)) {
    const entry = raw as Partial<CastEntry> & { outfits?: unknown };
    if (!entry || typeof entry !== "object") {
      out.push({ who, message: `キャラクター ${who} の定義がオブジェクトではありません` });
      continue;
    }
    if (entry.outfits !== undefined) {
      out.push({ who, message: `キャラクター ${who} は古い形式（outfits）で書かれています`, hint: "outfits → appearances、defaultOutfit → defaultAppearance、差分の width / height / positions → frame に移します" });
      continue;
    }
    if (!entry.appearances || typeof entry.appearances !== "object" || Array.isArray(entry.appearances)) {
      out.push({ who, message: `キャラクター ${who} に立ち絵セット（appearances）がありません`, hint: "立ち絵のないキャラクターは appearances を {} にします" });
      continue;
    }
    if (entry.color !== undefined && (typeof entry.color !== "string" || entry.color === "")) out.push({ who, message: `キャラクター ${who} の color は色の文字列で書きます` });
    // 台詞のテキストスタイル、名前欄画像、メッセージウィンドウ画像の型検証
    const text = entry.text as unknown;
    if (text !== undefined) {
      if (!text || typeof text !== "object" || Array.isArray(text)) out.push({ who, message: `キャラクター ${who} の text は { color, font, italic } で書きます` });
      else {
        const t = text as Record<string, unknown>;
        for (const k of ["color", "font"] as const) if (t[k] !== undefined && (typeof t[k] !== "string" || t[k] === "")) out.push({ who, message: `キャラクター ${who} の text の ${k} は文字列で書きます` });
        if (t.italic !== undefined && typeof t.italic !== "boolean") out.push({ who, message: `キャラクター ${who} の text の italic は true か false で書きます` });
        const unknown = Object.keys(t).filter((k) => !["color", "font", "italic"].includes(k));
        if (unknown.length > 0) out.push({ who, message: `キャラクター ${who} の text に ${unknown.join("、")} は書けません`, hint: "color、font、italic" });
      }
    }
    for (const k of ["nameImage", "windowImage"] as const) {
      if (entry[k] !== undefined && (typeof entry[k] !== "string" || entry[k] === "")) out.push({ who, message: `キャラクター ${who} の ${k} は image からのパスで書きます` });
    }
    for (const [key, appearance] of Object.entries(entry.appearances)) {
      const face = appearance?.face;
      if (face !== undefined && !(face && typeof face === "object" && (["x", "y", "width", "height"] as const).every((k) => typeof face[k] === "number" && Number.isFinite(face[k]) && face[k] >= 0) && face.width > 0 && face.height > 0)) {
        out.push({ who, message: `キャラクター ${who} の ${key} の face は { x, y, width, height }（px）で書きます` });
      }
      // パーツ合成レイヤー（レイヤー名とパーツ画像マップ）の検証
      const layers = appearance?.layers;
      if (layers !== undefined) {
        if (!Array.isArray(layers)) out.push({ who, message: `キャラクター ${who} の ${key} の layers は層の配列で書きます` });
        else {
          for (const [i, l] of layers.entries()) {
            const okOption = (p: unknown): boolean => {
              if (typeof p === "string") return p !== "";
              if (!p || typeof p !== "object" || Array.isArray(p)) return false;
              const o = p as { image?: unknown; x?: unknown; y?: unknown };
              return typeof o.image === "string" && o.image !== ""
                && (o.x === undefined || (typeof o.x === "number" && Number.isFinite(o.x)))
                && (o.y === undefined || (typeof o.y === "number" && Number.isFinite(o.y)));
            };
            const ok = !!l && typeof l === "object" && typeof l.name === "string" && l.name !== "" && !!l.options && typeof l.options === "object" && Object.values(l.options).every(okOption);
            if (!ok) out.push({ who, message: `キャラクター ${who} の ${key} の layers の ${i + 1} 番目は { name, options: { 絵の名前: パスか { image, x, y } } } で書きます` });
            else if (l.default !== undefined && !Object.hasOwn(l.options, l.default)) out.push({ who, message: `キャラクター ${who} の ${key} の層 ${l.name} の default ${l.default} という絵はありません`, hint: Object.keys(l.options).join(" / ") });
          }
        }
      }
      for (const [name, variant] of Object.entries(appearance?.variants ?? {})) {
        const parts = variant?.parts;
        if (parts !== undefined) {
          if (!parts || typeof parts !== "object" || Array.isArray(parts)) out.push({ who, message: `キャラクター ${who} の ${key} / ${name} の parts は 層 → 絵の名前 の組で書きます` });
          else {
            for (const [layer, pick] of Object.entries(parts)) {
              const l = Array.isArray(layers) ? layers.find((x) => x?.name === layer) : undefined;
              if (!l) out.push({ who, message: `キャラクター ${who} の ${key} / ${name} の parts の層 ${layer} はありません`, hint: Array.isArray(layers) ? layers.map((x) => x?.name).join(" / ") : "立ち絵セットに layers を書きます" });
              else if (typeof pick !== "string" || (pick !== "" && !Object.hasOwn(l.options ?? {}, pick))) out.push({ who, message: `キャラクター ${who} の ${key} / ${name} の層 ${layer} に絵 ${String(pick)} はありません`, hint: Object.keys(l.options ?? {}).join(" / ") });
            }
          }
        }
        if (typeof variant?.image !== "string" || (variant.image === "" && parts === undefined)) out.push({ who, message: `キャラクター ${who} の ${key} / ${name} に image がありません` });
        for (const part of ["lip", "blink"] as const) {
          const v = variant?.[part];
          if (v !== undefined && (!Array.isArray(v) || v.some((x) => typeof x !== "string" || x === ""))) out.push({ who, message: `キャラクター ${who} の ${key} / ${name} の ${part} は画像のパスの配列で書きます` });
        }
        if (variant?.face !== undefined && (typeof variant.face !== "string" || variant.face === "")) out.push({ who, message: `キャラクター ${who} の ${key} / ${name} の face は画像のパスで書きます` });
        const flipAxis = (variant?.frame as CastFrame | undefined)?.flipAxis as unknown;
        if (flipAxis !== undefined && (typeof flipAxis !== "number" || !Number.isFinite(flipAxis))) out.push({ who, message: `キャラクター ${who} の ${key} / ${name} の frame の flipAxis は、画像の左端からの X（px）の数で書きます` });
        const model = variant?.model;
        if (model !== undefined && (typeof model !== "object" || model === null || typeof model.type !== "string" || model.type === "")) out.push({ who, message: `キャラクター ${who} の ${key} / ${name} の model に type がありません` });
      }
    }
    const model = (entry as { model?: unknown }).model as CastModel | undefined;
    if (model !== undefined && (typeof model !== "object" || model === null || typeof model.type !== "string" || model.type === "")) out.push({ who, message: `キャラクター ${who} の model に type がありません` });
  }
  return out;
}

/** エンジン組み込みの立ち絵モデル種別（`model.type`、`@liminalia/web` の `BUILTIN_SPRITE_PARTS` に対応）。 */
export const BUILTIN_MODEL_TYPES: readonly string[] = ["sway"];
/** 公式プラグインが提供する立ち絵モデル種別（`model.type` → 表示名。プラグイン識別子はキーと同名）。 */
export const OFFICIAL_MODEL_TYPES: Readonly<Record<string, string>> = { live2d: "Live2D", spine: "Spine" };

/**
 * `cast.json` の `model`（キャラクター直下および差分）に対応するレンダラプラグインが不足している箇所を検出する（`model-plugin-missing` の元データ、キャラクター×種別ごとに 1 件。ゲーム実行時は静止画立ち絵にフォールバックする）。
 * `available` は指定 `type` を描画できるプラグインが有効かの判定関数（読み込み済みプラグインと `liminalia.json` の `plugins` から呼び出し側が決定）。
 * 公式種別（`live2d`、`spine`）はプラグイン未導入なら報告し、未知の種別はプロジェクト独自プラグインのカスタム種別を誤検知しないよう、組み込み・公式種別とのタイポ（1 文字差）のみを報告する。`src` パス等の検証は各プラグイン側の `check` が担う。
 */
export function castModelProblems(cast: Readonly<Record<string, unknown>>, available: (type: string) => boolean): { who: string; message: string; hint: string }[] {
  const out: { who: string; message: string; hint: string }[] = [];
  const known = [...BUILTIN_MODEL_TYPES, ...Object.keys(OFFICIAL_MODEL_TYPES)];
  for (const [who, raw] of Object.entries(cast)) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Partial<CastEntry>;
    const types = new Set<string>();
    const add = (m: unknown) => {
      if (m && typeof m === "object" && typeof (m as CastModel).type === "string" && (m as CastModel).type !== "") types.add((m as CastModel).type);
    };
    add(entry.model);
    for (const appearance of Object.values(entry.appearances ?? {})) for (const variant of Object.values(appearance?.variants ?? {})) add(variant?.model);
    for (const type of types) {
      if (BUILTIN_MODEL_TYPES.includes(type) || available(type)) continue;
      const label = OFFICIAL_MODEL_TYPES[type];
      if (label !== undefined) {
        out.push({
          who,
          message: `${who} の model の ${label}（type ${type}）を描くプラグインが入っていません（ゲーム画面では画像の立ち絵で表示されます）`,
          hint: `Studio の「プラグイン」の「公式のプラグイン」で ${label} をインストールします。使わないなら model を削除します`,
        });
        continue;
      }
      const near = known.find((k) => k === type.toLowerCase() || typoDistanceAtMostOne(k, type.toLowerCase()));
      if (near !== undefined) out.push({ who, message: `${who} の model の type ${type} を描くものがありません（ゲーム画面では画像の立ち絵で表示されます）`, hint: `${near} のことですか？` });
    }
  }
  return out;
}

/** 2 文字列間の編集距離が 1 以内（1 文字の置換・欠落・余剰）か判定する。 */
function typoDistanceAtMostOne(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i);
}
