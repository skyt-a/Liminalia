import { frameFromNatural, parseArgs, positionOf, uiSpace, type Cast, type ScreenSize, type UiConfig } from "@liminalia/lang";
import type { LayoutItem, LayoutKind, LayoutRect, LayoutReport, LayoutSprite } from "../../protocol.ts";

/**
 * ゲーム設定プレビュー上の GUI レイアウト編集（`layout-overlay.tsx`）の座標・サイズ計算モデル（UI 非依存）。
 * - 座標単位は対象設定に合わせ、メッセージ枠等の UI 要素は UI 座標系（px）、立ち絵と常駐 HUD はステージ座標系（px）で扱う。
 * - 編集結果は `liminalia.json` の `ui`（`message`・`name`・`face`・`choice`・`menuBar`）、立ち絵は `cast.json` の立ち位置定義、
 *   常駐 HUD（`@hud-button`・`@hud-text`）は該当シナリオ行の `x`・`y`・`width`・`height` 引数へ反映する。
 */

/** リサイズハンドルの辺・角の方向（`n`: 上、`s`: 下、`e`: 右、`w`: 左）。 */
export type Handle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
export const HANDLES: readonly Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/** ドラッグ操作種別（`"move"`: 移動、`"resize"`: 辺または角のドラッグリサイズ）。 */
export type Grab = { kind: "move" } | { kind: "resize"; handle: Handle };

export type Values = Record<string, number>;

/** 要素種別ごとに移動可能な軸を返す（選択肢コンテナは水平中央固定のため Y 軸のみ）。 */
export function moveAxes(kind: LayoutKind): { x: boolean; y: boolean } {
  return kind === "choices" ? { x: false, y: true } : { x: true, y: true };
}

/** 要素種別ごとに有効なリサイズハンドル一覧を返す（選択肢は中央基準の左右幅変更のみ）。 */
export function resizeHandles(kind: LayoutKind): readonly Handle[] {
  if (kind === "message" || kind === "face" || kind === "hudButton") return HANDLES;
  if (kind === "choices") return ["w", "e"];
  return [];
}

/** 要素種別の座標系（UI 座標系 `"ui"` またはステージ座標系 `"stage"`）を返す。 */
export function unitOf(kind: LayoutKind): "ui" | "stage" {
  return kind === "sprite" || kind === "hudButton" || kind === "hudText" ? "stage" : "ui";
}

/** 要素種別ごとの最小幅・最小高さ制約（ゲーム設定フォームの下限値と共通）。 */
const MIN: Partial<Record<LayoutKind, { width: number; height: number }>> = {
  message: { width: 100, height: 40 },
  face: { width: 16, height: 16 },
  choices: { width: 100, height: 0 },
  hudButton: { width: 8, height: 8 },
};

/** 上部座標バーに表示する数値フィールドキー一覧を返す。 */
export function valueKeys(kind: LayoutKind): readonly string[] {
  switch (kind) {
    case "message":
    case "face":
    case "hudButton":
      return ["x", "y", "width", "height"];
    case "choices":
      return ["y", "width"];
    default:
      return ["x", "y"];
  }
}

/** ページの表示 px から設定値の論理単位への変換倍率を算出する。 */
export function unitScale(report: Pick<LayoutReport, "stage" | "screen">, kind: LayoutKind): number {
  const w = report.stage.width || 1;
  return unitOf(kind) === "stage" ? report.screen.width / w : uiSpace(report.screen).width / w;
}

/**
 * 開始値 `start` と論理単位のドラッグ量 `(dx, dy)` から新しい座標・サイズを計算する。
 * 移動可能軸と最小サイズ下限でクランプし（左辺・上辺縮小時は下限到達分だけ座標移動も止める）、中央揃えの選択肢幅はドラッグ量の2倍変化させる。
 */
export function dragValues(kind: LayoutKind, start: Values, grab: Grab, dx: number, dy: number): Values {
  const next: Values = { ...start };
  if (grab.kind === "move") {
    const axes = moveAxes(kind);
    if (axes.x && "x" in start) next.x = Math.round(start.x! + dx);
    if (axes.y && "y" in start) next.y = Math.round(start.y! + dy);
    return next;
  }
  const min = MIN[kind] ?? { width: 1, height: 1 };
  const h = grab.handle;
  if (kind === "choices") {
    if (h.includes("e")) next.width = Math.max(min.width, Math.round(start.width! + dx * 2));
    if (h.includes("w")) next.width = Math.max(min.width, Math.round(start.width! - dx * 2));
    return next;
  }
  if (h.includes("e")) next.width = Math.max(min.width, Math.round(start.width! + dx));
  if (h.includes("s")) next.height = Math.max(min.height, Math.round(start.height! + dy));
  if (h.includes("w")) {
    const width = Math.max(min.width, Math.round(start.width! - dx));
    next.x = Math.round(start.x! + (start.width! - width));
    next.width = width;
  }
  if (h.includes("n")) {
    const height = Math.max(min.height, Math.round(start.height! - dy));
    next.y = Math.round(start.y! + (start.height! - height));
    next.height = height;
  }
  return next;
}

/** ステージ領域内へのクランプ対象か判定する（立ち絵は画面端から見切れて配置する演出があるためクランプしない）。 */
const keptOnStage = (kind: LayoutKind) => kind !== "sprite";

/**
 * 要素矩形 `rect` がステージ領域 `stage` の外へはみ出さないようドラッグ量 `(dx, dy)` をクランプする。
 * すでにはみ出している辺については内側へ戻す方向の移動のみ許可し、両側対称に広がる選択肢幅は近い方のステージ端に合わせる。
 */
export function keepOnStage(kind: LayoutKind, grab: Grab, rect: LayoutRect, stage: LayoutRect, dx: number, dy: number): { dx: number; dy: number } {
  if (!keptOnStage(kind)) return { dx, dy };
  // 左・上・右・下の各方向へステージ端まで移動できる残り余白（すでにはみ出している場合は 0）
  const left = Math.max(0, rect.x - stage.x);
  const top = Math.max(0, rect.y - stage.y);
  const right = Math.max(0, stage.x + stage.width - (rect.x + rect.width));
  const bottom = Math.max(0, stage.y + stage.height - (rect.y + rect.height));
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  if (grab.kind === "move") return { dx: clamp(dx, -left, right), dy: clamp(dy, -top, bottom) };
  const h = grab.handle;
  if (kind === "choices") {
    const room = Math.min(left, right);
    return { dx: h.includes("e") ? Math.min(dx, room) : h.includes("w") ? Math.max(dx, -room) : dx, dy };
  }
  return {
    dx: h.includes("e") ? Math.min(dx, right) : h.includes("w") ? Math.max(dx, -left) : dx,
    dy: h.includes("s") ? Math.min(dy, bottom) : h.includes("n") ? Math.max(dy, -top) : dy,
  };
}

/** 要素矩形がステージ領域外へはみ出しているか判定する（立ち絵は除外し、0.5px 以内の丸め誤差は許容）。 */
export function outsideStage(kind: LayoutKind, rect: LayoutRect, stage: LayoutRect): boolean {
  if (!keptOnStage(kind)) return false;
  const e = 0.5;
  return rect.x < stage.x - e || rect.y < stage.y - e || rect.x + rect.width > stage.x + stage.width + e || rect.y + rect.height > stage.y + stage.height + e;
}

/**
 * キーボード操作（矢印: 1px、Shift+矢印: 10px 移動、Alt/Option+矢印: リサイズ）をドラッグ操作量に変換する
 * （対象要素で移動・変更できない方向の場合は `null`）。
 */
export function keyStep(kind: LayoutKind, key: string, shift: boolean, alt: boolean): { grab: Grab; dx: number; dy: number } | null {
  const step = shift ? 10 : 1;
  const dir: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const d = dir[key];
  if (!d) return null;
  const [sx, sy] = d;
  if (alt) {
    const handles = resizeHandles(kind);
    // 選択肢幅はドラッグ量の2倍で変化するため係数を 0.5 にし、キー1回あたり正確に 1px / 10px 変化させる
    const k = kind === "choices" ? 0.5 : 1;
    if (sx !== 0 && handles.includes("e")) return { grab: { kind: "resize", handle: "e" }, dx: sx * step * k, dy: 0 };
    if (sy !== 0 && handles.includes("s")) return { grab: { kind: "resize", handle: "s" }, dx: 0, dy: sy * step };
    return null;
  }
  const axes = moveAxes(kind);
  if ((sx !== 0 && !axes.x) || (sy !== 0 && !axes.y)) return null;
  return { grab: { kind: "move" }, dx: sx * step, dy: sy * step };
}

/** 設定値変更 `next` を反映したオーバーレイ上の表示矩形を、実測矩形 `rect` と実測時の値 `measured` からの差分で算出する。 */
export function shownRect(kind: LayoutKind, rect: LayoutRect, measured: Values, next: Values, k: number): LayoutRect {
  const d = (key: string) => ((next[key] ?? 0) - (measured[key] ?? 0)) / k;
  if (kind === "choices") {
    const dw = d("width");
    return { x: rect.x - dw / 2, y: rect.y + d("y"), width: rect.width + dw, height: rect.height };
  }
  return { x: rect.x + d("x"), y: rect.y + d("y"), width: rect.width + ("width" in next ? d("width") : 0), height: rect.height + ("height" in next ? d("height") : 0) };
}

type Obj = Record<string, unknown>;
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** 対応する `liminalia.json` の `ui` サブオブジェクト名を返す（立ち絵と常駐 HUD は `ui` 外のため `null`）。 */
export function uiGroup(kind: LayoutKind): "message" | "name" | "face" | "choice" | "menuBar" | null {
  return kind === "choices" ? "choice" : kind === "sprite" || kind === "hudButton" || kind === "hudText" ? null : kind;
}

/**
 * 要素の現在値を解決する。`ui` に明示記述されているプロパティはその値を優先し、未設定プロパティはプレビュー実測値を使う
 * （保存直後はプレビュー側の再計測レポートが遅れて届くため、書き込み済みの設定値を優先する）。
 */
export function currentValues(item: Pick<LayoutItem, "kind" | "values">, ui: UiConfig | null): Values {
  const group = uiGroup(item.kind);
  const written = group ? ((ui as Obj | null)?.[group] as Obj | undefined) : undefined;
  const out: Values = {};
  for (const key of valueKeys(item.kind)) {
    const v = num(written?.[key]) ?? item.values[key];
    if (v !== undefined) out[key] = v;
  }
  return out;
}

/**
 * 変更後の値 `next` を `ui` 設定オブジェクトへ書き込む（未変更の他設定は保持）。
 * メッセージ枠は1項目だけ書くと残りが暗黙規定値に変わって見た目がずれる場合があるため `x, y, width, height` の4項目を揃えて書き込む。
 */
export function writeUi(ui: UiConfig, kind: LayoutKind, start: Values, next: Values): UiConfig {
  const group = uiGroup(kind);
  if (!group) return ui;
  const before = ((ui as Obj)[group] as Obj | undefined) ?? {};
  const patch: Obj = { ...before };
  const has = (k: string) => num(before[k]) !== undefined;
  const changed = (k: string) => next[k] !== undefined && next[k] !== start[k];
  const put = (keys: readonly string[]) => {
    for (const k of keys) if (next[k] !== undefined) patch[k] = Math.round(next[k]!);
  };
  switch (kind) {
    case "message":
      put(["x", "y", "width", "height"]);
      break;
    // 名前欄とメニューバーは x, y の2座標をペアで書き込み、片方だけ既定配置と混ざるのを防ぐ
    case "name":
    case "menuBar":
      put(["x", "y"]);
      break;
    // 顔ウィンドウを移動した場合は side 配置より優先される x, y の両方を揃えて書き込む
    case "face":
      if (changed("x") || changed("y") || has("x") || has("y")) put(["x", "y"]);
      put(["width", "height"].filter((k) => changed(k) || has(k)));
      break;
    case "choices":
      put(["y", "width"].filter((k) => changed(k) || has(k)));
      break;
  }
  return { ...ui, [group]: patch } as UiConfig;
}

/** 2つの座標・サイズオブジェクトが同値か判定する（変化がない場合の不要な保存を防ぐ）。 */
export function sameValues(a: Values, b: Values): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((k) => Math.round(a[k] ?? NaN) === Math.round(b[k] ?? NaN) || (a[k] === undefined && b[k] === undefined));
}

/** 左ペインフォームのハイライト対象となる `data-field` パス一覧（`"message.x"` 等）を返す。 */
export function fieldPaths(kind: LayoutKind): string[] {
  const group = uiGroup(kind);
  return group ? valueKeys(kind).map((k) => `${group}.${k}`) : [];
}

/**
 * `cast.json` から立ち絵の現在の立ち位置座標を読み取る（指定位置が未定義なら `center`、それもなければプレビュー実測値）。
 */
export function spriteValues(cast: Cast | null, s: LayoutSprite, measured: Values): Values {
  const frame = cast?.[s.who]?.appearances?.[s.appearance]?.variants[s.variant]?.frame;
  if (!frame || (!frame.positions?.[s.at] && !frame.positions?.center)) return { x: measured.x ?? 0, y: measured.y ?? 0 };
  const p = positionOf(frame, s.at);
  return { x: p.left, y: p.top };
}

/**
 * 立ち絵の立ち位置移動を `cast` データへ反映する。表情切り替え時に位置が跳ねないよう同一立ち絵セット内の全差分の該当立ち位置を同じ移動量だけシフトする
 * （枠未設定の差分には現在の表示相当の初期枠を生成してから適用）。更新があれば `true` を返す。
 */
export function moveSprite(cast: Cast, s: LayoutSprite, from: Values, to: Values, screen: ScreenSize): boolean {
  const set = cast[s.who]?.appearances?.[s.appearance];
  const target = set?.variants[s.variant];
  if (!set || !target) return false;
  const dx = Math.round((to.x ?? 0) - (from.x ?? 0));
  const dy = Math.round((to.y ?? 0) - (from.y ?? 0));
  if (dx === 0 && dy === 0) return false;
  if (!target.frame) target.frame = frameFromNatural(s.natural, screen);
  for (const [name, v] of Object.entries(set.variants)) {
    if (!v.frame) continue;
    const positions = (v.frame.positions ??= {});
    if (name === s.variant) {
      positions[s.at] = { left: Math.round(to.x ?? 0), top: Math.round(to.y ?? 0) };
      continue;
    }
    // 同一立ち絵セット内の他差分も同じ移動量だけずらす（その立ち位置が未定義なら操作した差分と同位置に設定）
    const has = positions[s.at] ?? positions.center;
    const p = has ? positionOf(v.frame, s.at) : null;
    positions[s.at] = p ? { left: p.left + dx, top: p.top + dy } : { left: Math.round(to.x ?? 0), top: Math.round(to.y ?? 0) };
  }
  return true;
}

// ---- 常駐 HUD（`@hud-button`・`@hud-text` コマンド行の座標・サイズ引数） ----

/** シナリオ内の常駐 HUD コマンド行情報（数値リテラル指定の `x, y, width, height` のみ保持し、式や `%` 指定はドラッグ対象外とする）。 */
export interface HudLine {
  file: string;
  line: number;
  text: string;
  kind: "button" | "text";
  name: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

/** シナリオの1行を解析し、`@hud-button` または `@hud-text` であれば `HudLine` を返す（それ以外は `null`）。 */
export function readHudLine(file: string, line: number, text: string): HudLine | null {
  const m = /^\s*@hud-(button|text)(?:\s+(.*))?$/.exec(text);
  if (!m) return null;
  const out: HudLine = { file, line, text, kind: m[1] as "button" | "text", name: "" };
  for (const a of parseArgs(m[2] ?? "", 1).args) {
    const key = a.key ?? (out.name === "" ? "name" : null);
    if (key === "name" && a.value.kind === "string") out.name = a.value.value;
    else if (key === "name" && a.value.kind === "number") out.name = String(a.value.value);
    else if ((key === "x" || key === "y" || key === "width" || key === "height") && a.value.kind === "number") out[key] = a.value.value;
  }
  return out.name ? out : null;
}

/** 指定名の常駐 HUD の現在値を返す（最初の定義行の数値指定を使い、未指定のサイズはプレビュー実測値で補う）。 */
export function hudValues(lines: readonly HudLine[], kind: LayoutKind, name: string, measured: Values): Values {
  const first = lines.find((l) => (l.kind === "button" ? "hudButton" : "hudText") === kind && l.name === name);
  if (!first) return { ...measured };
  const out: Values = { x: first.x ?? 0, y: first.y ?? 0 };
  if (kind === "hudButton") {
    out.width = first.width ?? measured.width ?? 0;
    out.height = first.height ?? measured.height ?? 0;
  }
  return out;
}

/**
 * 移動・リサイズされた常駐 HUD のシナリオ行編集リストを生成する。同一名かつ同一座標（`start` の `x, y`）に配置されている全コマンド行を更新し、
 * 別座標へ意図的に再配置している行は変更しない。幅・高さは変更された場合または元から記述されていた場合のみ書き出す。
 */
export function hudEdits(lines: readonly HudLine[], kind: LayoutKind, name: string, start: Values, next: Values): { line: HudLine; args: Record<string, string> }[] {
  const out: { line: HudLine; args: Record<string, string> }[] = [];
  for (const l of lines) {
    if ((l.kind === "button" ? "hudButton" : "hudText") !== kind || l.name !== name) continue;
    if (Math.round(l.x ?? 0) !== Math.round(start.x ?? 0) || Math.round(l.y ?? 0) !== Math.round(start.y ?? 0)) continue;
    const args: Record<string, string> = { x: String(Math.round(next.x ?? 0)), y: String(Math.round(next.y ?? 0)) };
    for (const k of ["width", "height"] as const) {
      const v = next[k];
      if (v !== undefined && (l[k] !== undefined || Math.round(v) !== Math.round(start[k] ?? NaN))) args[k] = String(Math.round(v));
    }
    out.push({ line: l, args });
  }
  return out;
}

/** レイアウト編集プレビュー注入用の HUD コマンド行リストを生成する（各名前につき先頭1行を採用し、`show-if=` 条件を除去して常時表示させる）。 */
export function hudPreviewLines(lines: readonly HudLine[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const l of lines) {
    const key = `${l.kind}:${l.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(withoutArg(l.text.trim(), "show-if"));
  }
  return out;
}

/** コマンド行テキストから指定キー `key=値` の引数を除去する（括弧ネストを含む式引数もパーサのトークン境界に従って安全に除去）。 */
function withoutArg(text: string, key: string): string {
  const m = /^(@[a-z][a-z0-9-]*\s+)(.*)$/.exec(text);
  if (!m) return text;
  const rest = m[2]!;
  const args = parseArgs(rest, 1).args;
  const i = args.findIndex((a) => a.key === key);
  if (i < 0) return text;
  const from = args[i]!.column - 1;
  const to = i + 1 < args.length ? args[i + 1]!.column - 1 : rest.length;
  return `${m[1]}${rest.slice(0, from)}${rest.slice(to)}`.trimEnd();
}
