import type { Diagnostic, Script, Statement } from "./ast.ts";
import type { UiTone } from "./ui.ts";

/**
 * 立ち絵の色調補正（@tone）。色調は「彩度 → カラー乗算 → コントラスト → 明るさ」の順に合成した 4×5 カラー行列（SVG `feColorMatrix` 形式）に変換する。
 * 組み込みプリセットは `liminalia.json` の `ui.tones` に同名で定義することで上書きできる。
 *
 * 背景にも連動色調を設定でき（`@bg` の `tone=` または `liminalia.json` の `ui.backgroundTones`）、該当背景の表示中は `@tone` 未指定の立ち絵に自動適用される。
 * 立ち絵への適用優先順位は「`@tone` のキャラクター個別指定 → `@tone` の全体指定 → 背景の色調」の順となり、`@tone none` は `@tone` 指定を解除して背景色調に戻し、`@tone plain` は背景色調も含めて無補正にする。
 */

export const BUILTIN_TONES: Readonly<Record<string, UiTone>> = {
  sepia: { saturation: 0, color: "#f2d4a6" },
  mono: { saturation: 0 },
  morning: { color: "#fff6e8", amount: 0.22, saturation: 0.96, brightness: 1.03 },
  dusk: { color: "#ffbe8f", amount: 0.36, saturation: 0.95, brightness: 0.95 },
  night: { color: "#8090d0", saturation: 0.7, brightness: 0.8 },
  evening: { color: "#ffb88a", amount: 0.85, saturation: 0.9 },
  indoor: { color: "#ffe5c4", amount: 0.2, saturation: 0.98, brightness: 0.98 },
  rain: { color: "#b9cce6", amount: 0.28, saturation: 0.82, brightness: 0.92 },
  dark: { brightness: 0.55 },
  // 無補正（背景に連動色調が設定されていても適用しない）
  plain: {},
};

/** `@bg` の `tone=` パラメータで指定された一時的な背景色調（image は対象背景パス。別コマンドで背景が切り替わると無効になる）。 */
export interface GivenBackgroundTone {
  image: string;
  tone: string;
}

/** 現在の背景が立ち絵に適用する色調名を返す（`@bg` の `tone=` → `ui.backgroundTones` の順で解決し、該当なしは null）。 */
export function backgroundToneName(background: string | null | undefined, given: GivenBackgroundTone | undefined, map: Readonly<Record<string, string>> | undefined): string | null {
  if (!background) return null;
  const name = given && given.image === background ? given.tone : map?.[background];
  return typeof name === "string" && name !== "" && name !== "none" ? name : null;
}

/** キャラクター who に適用する色調名を返す（`@tone` 個別指定 → `@tone` 全体指定 → 背景色調 → `"none"` の順）。 */
export function spriteToneName(tones: Readonly<Record<string, string>> | undefined, who: string, background: string | null): string {
  return tones?.[who] ?? tones?.[""] ?? background ?? "none";
}

/** 無変換を表す 4×5 単位カラー行列。 */
export const IDENTITY_MATRIX: readonly number[] = [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0];

/** 色調名から定義を解決する（`ui.tones` → 組み込みプリセットの順。`"none"` は null、未定義名は undefined）。 */
export function findTone(name: string, tones?: Readonly<Record<string, UiTone>>): UiTone | null | undefined {
  if (name === "none") return null;
  return tones?.[name] ?? BUILTIN_TONES[name];
}

/** 色調定義から SVG `feColorMatrix` の `values` 用 20 要素配列（行: R, G, B, A / 列: R, G, B, A, オフセット）を計算する。 */
export function toneMatrix(tone: UiTone | null | undefined): number[] {
  if (!tone) return [...IDENTITY_MATRIX];
  // 彩度（Rec.709 輝度係数を維持）
  const s = tone.saturation ?? 1;
  const lr = 0.2126;
  const lg = 0.7152;
  const lb = 0.0722;
  const sat = [
    [lr * (1 - s) + s, lg * (1 - s), lb * (1 - s)],
    [lr * (1 - s), lg * (1 - s) + s, lb * (1 - s)],
    [lr * (1 - s), lg * (1 - s), lb * (1 - s) + s],
  ];
  // カラー乗算（amount の比率で線形補間）
  const hex = /^#([0-9a-f]{6})$/i.exec(tone.color ?? "")?.[1];
  const n = hex ? parseInt(hex, 16) : 0xffffff;
  const amount = hex ? (tone.amount ?? 1) : 0;
  const mul = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => 1 - amount + (amount * c) / 255);
  const c = tone.contrast ?? 1;
  const b = tone.brightness ?? 1;
  const out: number[] = [];
  for (let row = 0; row < 3; row++) {
    const k = mul[row]! * c * b;
    out.push(sat[row]![0]! * k, sat[row]![1]! * k, sat[row]![2]! * k, 0, 0.5 * (1 - c) * b);
  }
  out.push(0, 0, 0, 1, 0);
  return out;
}

/** 2 つのカラー行列を比率 t（0〜1）で線形補間する。 */
export function mixMatrix(from: readonly number[], to: readonly number[], t: number): number[] {
  return to.map((v, i) => from[i]! + (v - from[i]!) * t);
}

/** 色調名パラメータ `tone` を持つコマンドと、第 1 位置指定パラメータとして記述可能か（@tone のみ true）のマップ。 */
const TONE_ARGS = new Map([
  ["tone", true],
  ["bg", false],
  ["scene-change", false],
]);

/** シナリオ内の `@tone`、`@bg` / `@scene-change` の `tone=`、および `ui.backgroundTones` で参照されている色調名が組み込みまたは `ui.tones` に存在するかを検証する。 */
export function checkTones(scripts: ReadonlyMap<string, Script>, ui: unknown): Diagnostic[] {
  const out: Diagnostic[] = [];
  const u = ui && typeof ui === "object" ? (ui as { tones?: unknown; backgroundTones?: unknown }) : undefined;
  const raw = u?.tones;
  const tones = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, UiTone>) : undefined;
  const known = [...new Set([...Object.keys(BUILTIN_TONES), ...Object.keys(tones ?? {}), "none"])];
  const visit = (file: string, body: Statement[]) => {
    for (const s of body) {
      if (s.kind === "command" && TONE_ARGS.has(s.name)) {
        const a = s.args.find((x) => x.key === "tone") ?? (TONE_ARGS.get(s.name) ? s.args.find((x) => x.key === null) : undefined);
        if (a?.value.kind === "string" && findTone(a.value.value, tones) === undefined) {
          out.push({ severity: "error", code: "unknown-tone", message: `色調 ${a.value.value} はありません`, file, line: s.line, column: a.column, hint: known.join(" / ") });
        }
      }
      if (s.kind === "if") for (const b of s.branches) visit(file, b.body);
      if (s.kind === "define") visit(file, s.body);
    }
  };
  for (const [file, script] of scripts) visit(file, script.body);
  const map = u?.backgroundTones;
  if (map && typeof map === "object" && !Array.isArray(map)) {
    for (const [image, name] of Object.entries(map as Record<string, unknown>)) {
      if (typeof name === "string" && findTone(name, tones) === undefined) {
        out.push({ severity: "error", code: "unknown-tone", message: `ui.backgroundTones の ${image} の色調 ${name} はありません`, file: "liminalia.json", line: 1, hint: known.join(" / ") });
      }
    }
  }
  return out;
}
