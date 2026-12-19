import { createSignal, For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Icon } from "./ui/icon.tsx";
import { S } from "./strings.ts";
import { withPathPicker } from "./path-picker.tsx";

/**
 * ゲーム設定画面において、`liminalia.json` のネストされた UI 設定を生 JSON ではなく専用フォームコントロールで編集するコンポーネント群。
 * - `slice`: 9-slice 画像の切り分け幅（単一数値、または上・右・下・左の4数値）
 * - `object`: 固定プロパティ群の複合オブジェクト（タイトル画面ボタン配置など）
 * - `list`: 同型オブジェクトの配列（クリア後タイトル分岐、ヘルプページ一覧など）
 * - `record`: キー → 値のマップ（効果音別の字幕、背景別の立ち絵色調など）
 * - `voices`: システムボイス（場面別候補をフラットな表で編集し、`title`・`confirm`・`actions` 構造へ書き戻す）
 * フォーム未対応の手書きプロパティは削除せず保持し、値が空になった項目は `undefined` を渡して設定から除去する。
 */

/** 複合フィールド内の1サブ項目定義。 */
export type SubField =
  | { key: string; label: string; kind: "text" | "textarea" | "color"; placeholder?: string; mono?: boolean }
  | { key: string; label: string; kind: "number"; min?: number; max?: number; step?: number; placeholder?: string }
  /** `boolean: true` 指定時は `"true"` / `"false"` の選択を真偽値として保存する（未選択の空文字は保存せず上位設定へ委ねる）。 */
  | { key: string; label: string; kind: "select"; options: [value: string, label: string][]; boolean?: boolean }
  | { key: string; label: string; kind: "asset"; folder: string }
  | { key: string; label: string; kind: "bool" }
  /** 9-slice 切り分け幅または余白（単一数値、または上・右・下・左の4数値）。 */
  | { key: string; label: string; kind: "slice"; placeholder?: string };

export type Path = [group: string, key: string, sub: string] | [group: string, key: string] | [key: string];

/** ゲーム設定の1項目定義（`asset` は素材フォルダ選択、`advanced: true` は「詳細設定」に折りたたむ項目）。 */
export type Field = { advanced?: true } & (
  | { path: Path; label: string; type: "number"; min?: number; max?: number; step?: number; unit?: string; placeholder?: string }
  | { path: Path; label: string; type: "color" }
  | { path: Path; label: string; type: "text"; placeholder?: string }
  /** 文字の影・縁取り（CSS 値をオフセット・ぼかし・太さ・色の個別入力に分解し、分解不能な複雑値は生 CSS 入力へフォールバック）。 */
  | { path: Path; label: string; type: "shadow" | "stroke" }
  /** 文字間隔（`em` 単位の数値入力。`px` 等の他単位は生 CSS モードで編集可能）。 */
  | { path: Path; label: string; type: "em"; placeholder?: string }
  | { path: Path; label: string; type: "select"; options: [value: string, label: string][] }
  | { path: Path; label: string; type: "bool"; default: boolean }
  | { path: Path; label: string; type: "asset"; folder: string }
  | { path: Path; label: string; type: "font" }
  /** 複数行テキスト入力欄。 */
  | { path: Path; label: string; type: "textarea" }
  /** キー → 文字列の対応表（1行1組の `左 -> 右` 形式）。 */
  | { path: Path; label: string; type: "map"; placeholder?: string }
  /** 9-slice 画像の切り分け幅（単一数値または上・右・下・左の4数値）。 */
  | { path: Path; label: string; type: "slice"; placeholder?: string }
  /** 固定キーを持つ複合オブジェクト項目。 */
  | { path: Path; label: string; type: "object"; fields: SubField[] }
  /** 同型レコードの可変長リスト項目。 */
  | { path: Path; label: string; type: "list"; fields: SubField[]; add: string; required: string }
  /** キー → 値（単一値または複合フィールド）の辞書マップ項目。 */
  | { path: Path; label: string; type: "record"; keyField: SubField; valueField?: SubField; fields?: SubField[]; add: string; nested?: boolean }
  /** システムボイス（場面ごとの音声ファイル・条件・キャラクター設定）。 */
  | { path: Path; label: string; type: "voices" }
);

/** フォント選択欄のプリセット候補（CSS `font-family`）。 */
export const FONTS: [string, string][] = [
  ["", S.game.unset],
  ['"Hiragino Mincho ProN", "Yu Mincho", "Noto Serif JP", serif', S.game.options.mincho!],
  ['"Hiragino Sans", "Yu Gothic", "Noto Sans JP", sans-serif', S.game.options.gothic!],
  ['"Hiragino Maru Gothic ProN", "Zen Maru Gothic", "M PLUS Rounded 1c", sans-serif', S.game.options.maru!],
];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** `undefined` のプロパティを除去したオブジェクトを返す（全プロパティが空なら `undefined`）。 */
function compact(o: Obj): Obj | undefined {
  const out = Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== ""));
  return Object.keys(out).length > 0 ? out : undefined;
}

/** `<select>` 用の `<option>` リストを生成する（初期値 `current` を選択状態にする）。 */
function optionList(list: readonly (readonly [string, string])[], current: string) {
  return (
    <For each={list}>
      {([v, label]) => (
        <option value={v} selected={v === current}>
          {label}
        </option>
      )}
    </For>
  );
}

/** 素材フォルダ選択用の `<option>` リストを生成する（現在値が一覧に存在しない場合も先頭に残して表示する）。 */
function assetOptions(files: readonly string[], current: string) {
  const list = current && !files.includes(current) ? [current, ...files] : files;
  return (
    <>
      <option value="">{S.game.unset}</option>
      <For each={list}>
        {(p) => (
          <option value={p} selected={p === current}>
            {p}
          </option>
        )}
      </For>
    </>
  );
}

/** サブフィールド1つ分の入力コントロールを構築する（`value` は現在値、空欄時は `set(undefined)` を呼ぶ）。 */
function subView(f: SubField, value: unknown, set: (v: unknown) => void, assets: Record<string, string[]>): JSX.Element {
  switch (f.kind) {
    case "number":
      return (
        <input
          type="number"
          class="game-number"
          value={typeof value === "number" ? String(value) : ""}
          placeholder={f.placeholder ?? ""}
          min={f.min}
          max={f.max}
          step={f.step ?? "any"}
          aria-label={f.label}
          onChange={(e) => {
            const v = e.currentTarget.value.trim();
            set(v === "" || !Number.isFinite(Number(v)) ? undefined : Number(v));
          }}
        />
      );
    case "select": {
      const current = value === undefined ? "" : String(value);
      const known = f.options.some(([v]) => v === current);
      return (
        <select aria-label={f.label} onChange={(e) => set(e.currentTarget.value === "" ? undefined : f.boolean ? e.currentTarget.value === "true" : e.currentTarget.value)}>
          {optionList(f.options, current)}
          {known ? null : (
            <option value={current} selected>
              {current}
            </option>
          )}
        </select>
      );
    }
    case "asset":
      return withPathPicker(
        <select aria-label={f.label} onChange={(e) => set(e.currentTarget.value === "" ? undefined : e.currentTarget.value)}>
          {assetOptions(assets[f.folder] ?? [], typeof value === "string" ? value : "")}
        </select>,
        { base: "assets", under: f.folder, paths: () => assets[f.folder] ?? [] },
      );
    case "bool":
      return <input type="checkbox" checked={value === true} aria-label={f.label} onChange={(e) => set(e.currentTarget.checked ? true : undefined)} />;
    case "slice":
      return sliceView(value, set, f.label, f.placeholder);
    case "textarea":
      return (
        <textarea
          class="game-textarea"
          rows={3}
          placeholder={f.placeholder ?? ""}
          aria-label={f.label}
          defaultValue={typeof value === "string" ? value : ""}
          onChange={(e) => set(e.currentTarget.value.trim() === "" ? undefined : e.currentTarget.value)}
        />
      );
    default:
      return (
        <input
          type="text"
          class={["game-text", { mono: f.kind === "color" || !!f.mono }]}
          value={typeof value === "string" ? value : ""}
          placeholder={f.placeholder ?? ""}
          spellcheck={false}
          aria-label={f.label}
          onChange={(e) => set(e.currentTarget.value.trim() === "" ? undefined : e.currentTarget.value.trim())}
        />
      );
  }
}

/** 複数のサブフィールドをコンパクトな横並び・グリッドで描画する。 */
function subGridView(fields: readonly SubField[], value: Obj, change: (next: Obj) => void, assets: Record<string, string[]>) {
  // フォーム未表示の既存プロパティを失わないよう現在のオブジェクトを複製して引き継ぐ
  let current: Obj = { ...value };
  return (
    <div class="game-sub">
      <For each={fields}>
        {(f) => (
          <label class="game-sub-field">
            <span class="game-sub-label">{f.label}</span>
            {subView(f, value[f.key], (v) => change((current = { ...current, [f.key]: v })), assets)}
          </label>
        )}
      </For>
    </div>
  );
}

// ---- 文字の影・縁取り・字間（CSS 文字列と個別数値・色入力の相互変換） ----

/** 単一の `text-shadow` 分解値（単位は `px`、`color` が空文字なら文字色継承）。 */
export interface ShadowParts {
  x: number;
  y: number;
  blur: number;
  color: string;
}

/** CSS 長さトークン（`px` 付き、または単位なし `0`）を数値に変換する（非対応形式は `null`）。 */
function pxOf(token: string): number | null {
  const m = /^(-?\d*\.?\d+)(px)?$/.exec(token);
  if (!m || (!m[2] && Number(m[1]) !== 0)) return null;
  return Number(m[1]);
}

/** CSS 値文字列を空白でトークン分割する（`rgba(…)` 等の関数括弧内の空白では分割しない）。 */
function tokens(css: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const c of css.trim()) {
    if (c === "(") depth++;
    if (c === ")") depth = Math.max(0, depth - 1);
    if (/\s/.test(c) && depth === 0) {
      if (cur) out.push(cur);
      cur = "";
    } else cur += c;
  }
  if (cur) out.push(cur);
  return out;
}

/** `text-shadow` を横オフセット・縦オフセット・ぼかし・色に分解する（カンマ区切りの複数影や非対応単位は `null` を返し生 CSS 編集にする）。 */
export function parseShadow(css: string): ShadowParts | null {
  if (/,(?![^(]*\))/.test(css)) return null;
  const ts = tokens(css);
  // 2〜3個の長さトークンの連続と、その前後いずれか1つの色トークンの並びのみ受け付ける
  if (!/^(?:c?L{2,3}|L{2,3}c)$/.test(ts.map((t) => (pxOf(t) === null ? "c" : "L")).join(""))) return null;
  const lengths = ts.map(pxOf).filter((n): n is number => n !== null);
  const color = ts.find((t) => pxOf(t) === null) ?? "";
  return { x: lengths[0]!, y: lengths[1]!, blur: lengths[2] ?? 0, color };
}

const px = (n: number) => `${n}px`;

/** 分解値から `text-shadow` 文字列を組み立てる（ぼかし `0` は省略し、色が空なら省略）。 */
export function formatShadow(p: ShadowParts): string {
  return [px(p.x), px(p.y), ...(p.blur !== 0 ? [px(p.blur)] : []), ...(p.color ? [p.color] : [])].join(" ");
}

/** `-webkit-text-stroke`（例: `"0.5px #000"`）を太さと色に分解する（非対応形式は `null`）。 */
export function parseStroke(css: string): { width: number; color: string } | null {
  const ts = tokens(css);
  const width = ts[0] !== undefined ? pxOf(ts[0]) : null;
  if (width === null || ts.length > 2) return null;
  return { width, color: ts[1] ?? "" };
}

export function formatStroke(p: { width: number; color: string }): string {
  return [px(p.width), ...(p.color ? [p.color] : [])].join(" ");
}

/** `letter-spacing` を `em` 単位の数値に変換する（`"0"` は `0`、`px` 等の他単位は `null` を返して生 CSS 編集にする）。 */
export function parseEm(css: string): number | null {
  const m = /^\s*(-?\d*\.?\d+)(em)?\s*$/.exec(css);
  if (!m || (!m[2] && Number(m[1]) !== 0)) return null;
  return Number(m[1]);
}

export function formatEm(n: number): string {
  return `${n}em`;
}

/** CSS 分解入力の1パーツ定義（`px` / `em` 数値または `color`）。 */
interface CssPart {
  key: string;
  label: string;
  kind: "px" | "em" | "color";
  step?: number;
  min?: number;
  placeholder?: string;
}

/**
 * CSS プロパティ（影・縁取り・字間）の分解入力コンポーネント。`parse` で個別欄に展開し、編集時は `format` で CSS 文字列に戻して `change` へ渡す。
 * 分解できない複雑な CSS 値はテキスト入力でそのまま編集でき、「CSS で入力」トグルでいつでも相互に切り替えられる。
 */
function cssPartsView<T extends Record<string, number | string>>(o: { value: unknown; label: string; parts: readonly CssPart[]; parse: (css: string) => T | null; format: (v: T) => string; empty: T; placeholder?: string }, change: (v: unknown) => void) {
  const css = typeof o.value === "string" ? o.value : "";
  const parsed = css === "" ? null : o.parse(css);
  const [raw, setRaw] = createSignal(css !== "" && parsed === null);
  // 分解欄で編集した最新 CSS 値を保持し、「CSS で入力」へ切り替えた際に引き継ぐ
  let latest = css;
  const set = (v: string | undefined) => {
    latest = v ?? "";
    change(v);
  };
  /** 生の CSS 文字列を直接編集するテキスト入力欄。 */
  const rawInput = (current: string) => (
    <input
      type="text"
      class="game-text mono"
      value={current}
      placeholder={o.placeholder ?? S.game.defaultValue}
      spellcheck={false}
      aria-label={o.label}
      data-part="css"
      onChange={(e) => set(e.currentTarget.value.trim() === "" ? undefined : e.currentTarget.value.trim())}
    />
  );
  /** 分解された個別数値・色入力欄群（モード切替のたびにその時点の CSS 値から初期化する）。 */
  const partInputs = (current: string) => {
    const values: Record<string, number | string> = { ...(current === "" ? {} : (o.parse(current) ?? {})) };
    const inputs = new Map<string, HTMLInputElement>();
    const read = () => {
      let any = false;
      const out: Record<string, number | string> = { ...o.empty };
      for (const p of o.parts) {
        const v = inputs.get(p.key)!.value.trim();
        if (v === "") continue;
        any = true;
        if (p.kind === "color") out[p.key] = v;
        else if (Number.isFinite(Number(v))) out[p.key] = Number(v);
      }
      set(any ? o.format(out as T) : undefined);
    };
    return (
      <For each={o.parts}>
        {(p) => {
          const v = values[p.key];
          if (p.kind === "color") {
            const hex = /^#[0-9a-f]{6}$/i.test(String(v ?? ""));
            const [empty, setEmpty] = createSignal(!v);
            let text!: HTMLInputElement;
            let swatch!: HTMLInputElement;
            return (
              <span class="game-css-part is-color">
                <input
                  type="color"
                  class={["game-swatch", { "is-empty": empty() }]}
                  aria-label={`${o.label} ${p.label}`}
                  ref={(el) => {
                    swatch = el;
                    // 初期値は生成時に1回だけ設定し、クラス変更による再評価で入力中の値を上書きしないようにする
                    el.value = hex ? String(v) : "#000000";
                  }}
                  onInput={() => {
                    text.value = swatch.value;
                    setEmpty(false);
                    read();
                  }}
                />
                <input
                  type="text"
                  class="game-color-text mono"
                  value={typeof v === "string" ? v : ""}
                  placeholder={S.game.defaultValue}
                  spellcheck={false}
                  aria-label={`${o.label} ${p.label}`}
                  data-part={p.key}
                  ref={(el) => {
                    text = el;
                    inputs.set(p.key, el);
                  }}
                  onChange={() => {
                    if (/^#[0-9a-f]{6}$/i.test(text.value.trim())) swatch.value = text.value.trim();
                    setEmpty(text.value.trim() === "");
                    read();
                  }}
                />
              </span>
            );
          }
          // ラベル・数値入力・単位を改行不可の1グループにまとめ、狭い画面幅ではグループ単位で折り返す
          return (
            <span class="game-css-part">
              {p.label ? <span class="game-unit">{p.label}</span> : null}
              <input
                type="number"
                class="game-number is-part"
                value={typeof v === "number" ? String(v) : ""}
                step={p.step ?? 1}
                min={p.min}
                placeholder={p.placeholder ?? ""}
                title={p.label}
                aria-label={`${o.label} ${p.label}`}
                data-part={p.key}
                ref={(el) => inputs.set(p.key, el)}
                onChange={read}
              />
              <span class="game-unit">{p.kind}</span>
            </span>
          );
        }}
      </For>
    );
  };
  return (
    <span class="game-inline game-css-parts">
      <Show when={raw()} fallback={partInputs(latest)}>
        {rawInput(latest)}
      </Show>
      <button
        type="button"
        class="ghost game-css-toggle"
        aria-pressed={raw() ? "true" : "false"}
        title={S.game.cssInput}
        onClick={() => {
          setRaw(!raw());
        }}
      >
        {S.game.cssInput}
      </button>
    </span>
  );
}

/** `text-shadow` 編集コントロール（横ずれ・縦ずれ・ぼかし・色）。 */
function shadowView(value: unknown, change: (v: unknown) => void, label: string) {
  const G = S.game.sub;
  return cssPartsView<ShadowParts & Record<string, number | string>>(
    {
      value,
      label,
      parts: [
        { key: "x", label: G.shadowX, kind: "px", placeholder: "0" },
        { key: "y", label: G.shadowY, kind: "px", placeholder: "2" },
        { key: "blur", label: G.shadowBlur, kind: "px", min: 0, placeholder: "6" },
        { key: "color", label: G.shadowColor, kind: "color" },
      ],
      parse: (css) => parseShadow(css) as (ShadowParts & Record<string, number | string>) | null,
      format: formatShadow,
      empty: { x: 0, y: 0, blur: 0, color: "" },
      placeholder: "0 2px 6px rgba(0, 0, 0, 0.9)",
    },
    change,
  );
}

/** `-webkit-text-stroke` 編集コントロール（太さ・色）。 */
function strokeView(value: unknown, change: (v: unknown) => void, label: string) {
  const G = S.game.sub;
  return cssPartsView<{ width: number; color: string }>(
    {
      value,
      label,
      parts: [
        { key: "width", label: G.strokeWidth, kind: "px", step: 0.05, min: 0, placeholder: "0.35" },
        { key: "color", label: G.shadowColor, kind: "color" },
      ],
      parse: parseStroke,
      format: formatStroke,
      empty: { width: 0, color: "" },
      placeholder: "0.35px rgba(0, 0, 0, 0.7)",
    },
    change,
  );
}

/** `letter-spacing` 編集コントロール（`em` 数値）。 */
function emView(value: unknown, change: (v: unknown) => void, label: string, placeholder?: string) {
  return cssPartsView<{ size: number }>(
    {
      value,
      label,
      parts: [{ key: "size", label: "", kind: "em", step: 0.01, ...(placeholder ? { placeholder: String(parseEm(placeholder) ?? "") } : {}) }],
      parse: (css) => {
        const n = parseEm(css);
        return n === null ? null : { size: n };
      },
      format: (v) => formatEm(v.size),
      empty: { size: 0 },
      ...(placeholder ? { placeholder } : {}),
    },
    change,
  );
}

/** 9-slice 切り分け幅コントロール（単一数値、または上・右・下・左の4数値）。 */
function sliceView(value: unknown, change: (v: unknown) => void, label: string, placeholder = "24") {
  const four = Array.isArray(value) ? value.map((n) => (typeof n === "number" ? n : null)) : typeof value === "number" ? [value, null, null, null] : [null, null, null, null];
  const G = S.game.sub;
  const names = [G.top, G.right, G.bottom, G.left];
  const inputs: HTMLInputElement[] = [];
  const read = () => {
    const nums = inputs.map((i) => (i.value.trim() === "" || !Number.isFinite(Number(i.value)) ? null : Number(i.value)));
    if (nums.every((n) => n === null)) return change(undefined);
    // 上のみ入力されている場合、または4辺すべて同値の場合は単一数値として簡潔に保存する
    if (nums.slice(1).every((n) => n === null || n === nums[0])) return change(nums[0] ?? undefined);
    const top = nums[0] ?? 0;
    change(nums.map((n) => n ?? top));
  };
  return (
    <span class="game-inline game-slice">
      <For each={names}>
        {(name, i) => (
          <>
            <span class="game-unit">{name}</span>
            <input
              type="number"
              class="game-number is-short"
              min={0}
              step={1}
              value={four[i()] === null || four[i()] === undefined ? "" : String(four[i()])}
              placeholder={i() === 0 ? placeholder : ""}
              title={name}
              aria-label={`${label} ${name}`}
              ref={(el) => inputs.push(el)}
              onChange={read}
            />
          </>
        )}
      </For>
    </span>
  );
}

/** 固定プロパティ群の複合オブジェクト編集コントロール。 */
function objectView(fields: readonly SubField[], value: unknown, change: (v: unknown) => void, assets: Record<string, string[]>) {
  const base = isObj(value) ? value : {};
  return subGridView(fields, base, (next) => change(compact(next)), assets);
}

/** リスト・辞書の行削除ボタン（×）。 */
function removeRowButton(run: () => void) {
  return (
    <button type="button" class="ghost icon-btn" title={S.game.sub.remove} aria-label={S.game.sub.remove} onClick={run}>
      <Icon name="close" />
    </button>
  );
}

/** リスト・辞書の行追加ボタン。 */
function addRowButton(label: string, run: () => void) {
  return (
    <button type="button" class="ghost game-list-add" onClick={run}>
      <Icon name="plus" />
      {label}
    </button>
  );
}

/**
 * 可変長オブジェクト配列の編集コントロール（「追加」と行別削除）。編集中の行配列はコンポーネント内に保持し、
 * 必須項目（`required`）が入力済みの行のみを設定へ書き出す（未入力の追加行は再描画されるまで画面上に残す）。
 */
function listView(fields: readonly SubField[], value: unknown, change: (v: unknown) => void, assets: Record<string, string[]>, addLabel: string, required?: string) {
  const rows: (Obj | null)[] = Array.isArray(value) ? value.map((x) => (isObj(x) ? x : {})) : [];
  // 表示中の行インデックス配列のみを Signal で管理し、他行の追加・削除で既存行の入力欄 DOM が再生成されないようにする
  const [shown, setShown] = createSignal(rows.map((_, i) => i));
  const write = () => {
    const out = rows.filter((r): r is Obj => r !== null && Object.keys(r).length > 0 && (required === undefined || (r[required] !== undefined && r[required] !== "")));
    change(out.length > 0 ? out : undefined);
  };
  return (
    <div class="game-list">
      <For each={shown()}>
        {(i) => (
          <div class="game-list-row">
            {subGridView(fields, rows[i] ?? {}, (next) => ((rows[i] = compact(next) ?? {}), write()), assets)}
            {removeRowButton(() => {
              rows[i] = null;
              setShown(shown().filter((x) => x !== i));
              write();
            })}
          </div>
        )}
      </For>
      {addRowButton(addLabel, () => {
        rows.push({});
        setShown([...shown(), rows.length - 1]);
      })}
    </div>
  );
}

/** ネストされたオブジェクトをドット区切りキーのフラットな辞書へ変換する（例: `{ text: { size: 22 } }` → `{ "text.size": 22 }`）。 */
export function flattenFields(v: Obj, prefix = ""): Obj {
  const out: Obj = {};
  for (const [k, x] of Object.entries(v)) {
    if (isObj(x)) Object.assign(out, flattenFields(x, `${prefix}${k}.`));
    else out[`${prefix}${k}`] = x;
  }
  return out;
}

/** `flattenFields` の逆変換（`undefined` 値は除外し、空の親オブジェクトも生成しない）。 */
export function nestFields(v: Obj): Obj {
  const out: Obj = {};
  for (const [k, x] of Object.entries(v)) {
    if (x === undefined || x === "") continue;
    const parts = k.split(".");
    let at = out;
    for (const p of parts.slice(0, -1)) at = (at[p] = isObj(at[p]) ? at[p] : {}) as Obj;
    at[parts.at(-1)!] = x;
  }
  return out;
}

/**
 * キー → 値の辞書マップ編集コントロール。単一値（`valueField`）または複合オブジェクト（`fields`）を値に持ち、キー未入力のドラフト行は保存対象から除外する。
 * `nested: true` の場合はドット区切りキーをネスト構造に展開して読み書きする（`ui.languages` の `text.size` など）。
 */
function recordView(o: { keyField: SubField; valueField?: SubField; fields?: readonly SubField[]; nested?: boolean }, value: unknown, change: (v: unknown) => void, assets: Record<string, string[]>, addLabel: string) {
  const pending: ([string, unknown] | null)[] = isObj(value) ? Object.entries(value).map(([k, v]): [string, unknown] => [k, o.nested && isObj(v) ? flattenFields(v) : v]) : [];
  // 表示中の行インデックス配列（pending 配列の添字）
  const [shown, setShown] = createSignal(pending.map((_, i) => i));
  const write = () => {
    const out = Object.fromEntries(pending.filter((r): r is [string, unknown] => r !== null && r[0] !== "" && r[1] !== undefined).map(([k, v]) => [k, o.nested && isObj(v) ? nestFields(v) : v]));
    change(Object.keys(out).length > 0 ? out : undefined);
  };
  const row = (i: number) => {
    const [k, v] = pending[i]!;
    const key = subView(o.keyField, k === "" ? undefined : k, (next) => ((pending[i] = [typeof next === "string" ? next : "", pending[i]![1]]), write()), assets);
    const valueField = o.valueField;
    return (
      <div class="game-list-row">
        <div class="game-sub">
          <label class="game-sub-field">
            <span class="game-sub-label">{o.keyField.label}</span>
            {key}
          </label>
          {valueField ? (
            <label class="game-sub-field">
              <span class="game-sub-label">{valueField.label}</span>
              {subView(valueField, v, (next) => ((pending[i] = [pending[i]![0], next]), write()), assets)}
            </label>
          ) : (
            <div class="game-sub-span">{subGridView(o.fields ?? [], isObj(v) ? v : {}, (next) => ((pending[i] = [pending[i]![0], compact(next) ?? {}]), write()), assets)}</div>
          )}
        </div>
        {removeRowButton(() => {
          pending[i] = null;
          setShown(shown().filter((x) => x !== i));
          write();
        })}
      </div>
    );
  };
  return (
    <div class="game-list">
      <For each={shown()}>{(i) => row(i)}</For>
      {addRowButton(addLabel, () => {
        pending.push(["", o.valueField ? undefined : {}]);
        setShown([...shown(), pending.length - 1]);
      })}
    </div>
  );
}

/** システムボイスを設定可能な対象場面一覧（`title`・`confirm`・各 `action:*`）。 */
export const VOICE_SCENES = ["title", "confirm", "action:start", "action:load", "action:extra", "action:flowchart", "action:config", "action:exit", "action:save", "action:quick-save", "action:quick-load", "action:auto", "action:skip", "action:backlog", "action:hide", "action:title"] as const;

type VoiceRow = { scene: string; file?: string; if?: string; character?: string };

/** 設定ファイル上のシステムボイス構造を、編集テーブル用のフラットな場面別候補行リストへ展開する。 */
export function voiceRows(value: unknown): { rows: VoiceRow[]; volume: number | undefined } {
  const v = isObj(value) ? value : {};
  const rows: VoiceRow[] = [];
  const add = (scene: string, list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const e of list) rows.push(typeof e === "string" ? { scene, file: e } : isObj(e) ? { scene, ...(typeof e.file === "string" ? { file: e.file } : {}), ...(typeof e.if === "string" ? { if: e.if } : {}), ...(typeof e.character === "string" ? { character: e.character } : {}) } : { scene });
  };
  add("title", v.title);
  add("confirm", v.confirm);
  if (isObj(v.actions)) for (const [a, list] of Object.entries(v.actions)) add(`action:${a}`, list);
  return { rows, volume: typeof v.volume === "number" ? v.volume : undefined };
}

/** 場面別候補行リストから保存用のシステムボイス構造を組み立てる（ファイル未指定の行は除外し、条件・キャラ指定がなければ文字列に簡約）。 */
export function voiceValue(rows: readonly VoiceRow[], volume: number | undefined): unknown {
  const out: { title?: unknown[]; confirm?: unknown[]; actions?: Record<string, unknown[]>; volume?: number } = {};
  for (const r of rows) {
    if (!r.file) continue;
    const entry = r.if || r.character ? { file: r.file, ...(r.if ? { if: r.if } : {}), ...(r.character ? { character: r.character } : {}) } : r.file;
    if (r.scene === "title" || r.scene === "confirm") (out[r.scene] ??= []).push(entry);
    else if (r.scene.startsWith("action:")) ((out.actions ??= {})[r.scene.slice(7)] ??= []).push(entry);
  }
  if (volume !== undefined) out.volume = volume;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** システムボイス編集コントロール（場面・音声ファイル・条件・キャラクターの行リストと全体音量）。 */
function voicesView(value: unknown, change: (v: unknown) => void, assets: Record<string, string[]>) {
  const G = S.game.sub;
  const { rows, volume: initial } = voiceRows(value);
  // 全体音量と候補行リストは別々のコントロールから更新されるため、双方の最新値をローカル変数で共有する
  let latest: VoiceRow[] = rows;
  let volume = initial;
  const scenes: [string, string][] = VOICE_SCENES.map((s) => [s, G.scenes[s] ?? s]);
  for (const r of rows) if (!scenes.some(([s]) => s === r.scene)) scenes.push([r.scene, r.scene]);
  const fields: SubField[] = [
    { key: "scene", label: G.scene, kind: "select", options: scenes },
    { key: "file", label: G.file, kind: "asset", folder: "voice" },
    { key: "if", label: G.if, kind: "text", mono: true, placeholder: "(system.cleared)" },
    { key: "character", label: G.character, kind: "text" },
  ];
  const vol: SubField = { key: "volume", label: G.volume, kind: "number", min: 0, max: 100, step: 5, placeholder: "100" };
  return (
    <div class="game-list">
      <div class="game-sub">
        <label class="game-sub-field">
          <span class="game-sub-label">{vol.label}</span>
          {subView(vol, volume, (v) => ((volume = v as number | undefined), change(voiceValue(latest, volume))), assets)}
        </label>
      </div>
      {listView(fields, rows, (next) => ((latest = ((next as VoiceRow[] | undefined) ?? []).map((r) => ({ ...r, scene: r.scene ?? "title" }))), change(voiceValue(latest, volume))), assets, G.addVoice, "file")}
    </div>
  );
}

/** フィールドの現在値と更新コールバック（`draft` がある場合はスライダーやカラーピッカーのドラッグ中は `draft` を呼び、確定時に `set` を呼ぶ）。 */
export interface FieldIo {
  value: unknown;
  set(v: unknown): void;
  draft?(v: unknown): void;
  assets: Record<string, string[]>;
}

/**
 * ゲーム設定の単一フィールド描画コンポーネント（ゲーム設定タブおよび画面パーツとCSS タブで共用）。空欄時は `set(undefined)` を呼ぶ。
 * 初期値で非制御描画し、`f` または `io` が差し替わったときに再構築する。
 */
export function FieldControl(props: { f: Field; io: FieldIo }) {
  return <>{fieldView(props.f, props.io)}</>;
}

function fieldView(f: Field, io: FieldIo): JSX.Element {
  const { value, set } = io;
  switch (f.type) {
    case "number": {
      const read = (input: HTMLInputElement) => {
        const v = input.value.trim();
        return v === "" || !Number.isFinite(Number(v)) ? undefined : Number(v);
      };
      return (
        <span class="game-inline">
          <input
            type="number"
            class="game-number"
            value={typeof value === "number" ? String(value) : ""}
            placeholder={f.placeholder ?? S.game.defaultValue}
            min={f.min}
            max={f.max}
            step={f.step ?? 1}
            onChange={(e) => set(read(e.currentTarget))}
            onInput={(e) => io.draft?.(read(e.currentTarget))}
          />
          {f.unit ? <span class="game-unit">{f.unit}</span> : null}
        </span>
      );
    }
    case "color": {
      const hex = /^#[0-9a-f]{6}$/i.test(String(value ?? ""));
      const [empty, setEmpty] = createSignal(value === undefined);
      let text!: HTMLInputElement;
      let swatch!: HTMLInputElement;
      return (
        <span class="game-inline">
          <input
            type="color"
            class={["game-swatch", { "is-empty": empty() }]}
            aria-label={f.label}
            ref={(el) => {
              swatch = el;
              // 初期値はマウント時に1回だけ設定する（状態クラスの付け外しで入力値を巻き戻さない）
              el.value = hex ? String(value) : "#000000";
            }}
            onInput={() => {
              text.value = swatch.value;
              setEmpty(false);
              (io.draft ?? set)(swatch.value);
            }}
            // ドラッグ中プレビュー（io.draft）を使っている場合は、カラーピッカー確定時（onChange）に本保存（set）を呼ぶ
            onChange={() => {
              if (io.draft) set(swatch.value);
            }}
          />
          <input
            type="text"
            class="game-color-text mono"
            value={typeof value === "string" ? value : ""}
            placeholder={S.game.defaultValue}
            spellcheck={false}
            ref={(el) => (text = el)}
            onChange={() => {
              const v = text.value.trim();
              if (/^#[0-9a-f]{6}$/i.test(v)) swatch.value = v;
              setEmpty(v === "");
              set(v === "" ? undefined : v);
            }}
          />
        </span>
      );
    }
    case "text":
      return <input type="text" class="game-text" value={typeof value === "string" ? value : ""} placeholder={f.placeholder ?? S.game.defaultValue} onChange={(e) => set(e.currentTarget.value === "" ? undefined : e.currentTarget.value)} />;
    case "select":
      return <select onChange={(e) => set(e.currentTarget.value === "" ? undefined : e.currentTarget.value)}>{optionList(f.options, String(value ?? ""))}</select>;
    case "bool":
      return <input type="checkbox" checked={typeof value === "boolean" ? value : f.default} onChange={(e) => set(e.currentTarget.checked === f.default ? undefined : e.currentTarget.checked)} />;
    case "font": {
      const known = FONTS.some(([v]) => v === (value ?? ""));
      return (
        <select onChange={(e) => set(e.currentTarget.value === "" ? undefined : e.currentTarget.value)}>
          {optionList(FONTS, String(value ?? ""))}
          {known ? null : (
            <option value={String(value)} selected>
              {String(value)}
            </option>
          )}
        </select>
      );
    }
    case "textarea":
      return <textarea class="game-textarea" rows={4} placeholder={S.game.defaultValue} defaultValue={typeof value === "string" ? value : ""} onChange={(e) => set(e.currentTarget.value.trim() === "" ? undefined : e.currentTarget.value)} />;
    case "slice":
      return sliceView(value, (v) => set(v), f.label, f.placeholder);
    case "shadow":
      return shadowView(value, (v) => set(v), f.label);
    case "stroke":
      return strokeView(value, (v) => set(v), f.label);
    case "em":
      return emView(value, (v) => set(v), f.label, f.placeholder);
    case "object":
      return objectView(f.fields, value, (v) => set(v), io.assets);
    case "list":
      return listView(f.fields, value, (v) => set(v), io.assets, f.add, f.required);
    case "record":
      return recordView({ keyField: f.keyField, ...(f.valueField ? { valueField: f.valueField } : {}), ...(f.fields ? { fields: f.fields } : {}), ...(f.nested ? { nested: true } : {}) }, value, (v) => set(v), io.assets, f.add);
    case "voices":
      return voicesView(value, (v) => set(v), io.assets);
    case "map": {
      const lines = value && typeof value === "object" ? Object.entries(value as Record<string, string>).map(([a, b]) => `${a} -> ${b}`) : [];
      return (
        <textarea
          class="game-textarea mono"
          rows={4}
          placeholder={f.placeholder ?? ""}
          spellcheck={false}
          data-kind="map"
          defaultValue={lines.join("\n")}
          onChange={(e) => {
            const map = Object.fromEntries(
              e.currentTarget.value.split("\n").flatMap((l) => {
                const m = /^\s*(.+?)\s*->\s*(.+?)\s*$/.exec(l);
                return m ? [[m[1]!, m[2]!]] : [];
              }),
            );
            set(Object.keys(map).length > 0 ? map : undefined);
          }}
        />
      );
    }
    case "asset":
      return withPathPicker(
        <select onChange={(e) => set(e.currentTarget.value === "" ? undefined : e.currentTarget.value)}>{assetOptions(io.assets[f.folder] ?? [], typeof value === "string" ? value : "")}</select>,
        { base: "assets", under: f.folder, paths: () => io.assets[f.folder] ?? [] },
      );
  }
}
