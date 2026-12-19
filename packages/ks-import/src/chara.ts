import { DEFAULT_APPEARANCE, type CastEntry, type CastVariant } from "@liminalia/lang";
import { lex } from "./lexer.ts";
import type { Params, RawCommand } from "./types.ts";

/**
 * TyranoScript 標準の立ち絵定義（`[chara_new]` / `[chara_face]` / `[chara_config]`）を収集するモジュール。
 * これらの定義は本文シナリオとして変換しないファイル（`system/` 配下や `first.ks`）に置かれることが多いため、
 * インポート時に `data/scenario` 配下の全 .ks から事前収集し、シナリオ変換および `cast.json` の生成に使用する。
 */

/** `[chara_new]` と `[chara_face]` から収集したキャラクター定義。 */
export interface CharaDef {
  name: string;
  /** 名前欄に表示する話者名（`[chara_new]` の `jname` 属性）。 */
  jname: string;
  /** 表情名から画像パス（`characters` ディレクトリからの相対パス）へのマップ。`"default"` は `[chara_new]` の `storage`。 */
  faces: Record<string, string>;
  width?: number;
  height?: number;
  /** `[chara_new]` の `reflect` 属性（既定の左右反転フラグ）。 */
  reflect: boolean;
}

export interface CharaDefs {
  charas: Map<string, CharaDef>;
  /** `jname` から `name` への逆引きマップ。`[chara_ptext]` は `jname` でもキャラクターを指定できる。 */
  jnames: Map<string, string>;
}

/** `[chara_config]` の設定値のうち、シナリオ変換結果に影響する項目。 */
export interface CharaConfig {
  /** `pos_mode` 属性。true なら `left` 未指定の `[chara_show]` を自動配置する。 */
  posMode: boolean;
  /** `time` 属性。`[chara_mod]` のフェード時間の既定値（ミリ秒文字列）。 */
  time: string;
  /** `memory` 属性。false なら立ち絵を非表示にした際に表情を `"default"` に戻す。 */
  memory: boolean;
  /** `talk_anim` 属性。`"none"` 以外なら `#名前:表情` による表情変更が待機なしで即時反映される。 */
  talkAnim: string;
}

/** TyranoScript における `[chara_config]` の標準既定値。 */
export const DEFAULT_CHARA_CONFIG: Readonly<CharaConfig> = { posMode: true, time: "600", memory: false, talkAnim: "none" };

/**
 * 変換時に解釈・反映できる `[chara_config]` の属性名集合（`ptext` は名前欄要素の指定であり変換結果には影響しない）。
 * 話者の強調表示（`talk_focus`、`brightness_value`）、発言時の動き（`talk_anim`）、自動配置の再整列（`pos_change_time`、`effect`）は `@chara-config` に変換する。
 */
const APPLIED_CONFIG = new Set(["pos_mode", "time", "memory", "ptext", "cond", "talk_focus", "talk_anim", "brightness_value", "pos_change_time", "effect"]);

/**
 * `[chara_config]` の話者強調、発言アニメーション、再整列設定に対応する `@chara-config` のパラメータ配列を返す（該当なしなら空配列）。
 * `talk_focus=brightness` は `dim`（`brightness_value` はパーセンテージ）、`blur` は `blur` に変換し、`talk_anim` は `none` 以外を `jump` にする。
 * `effect`（jQuery イージング名）は `In` / `Out` の方向のみ CSS イージング名にマッピングする。
 */
export function spriteConfigArgs(pm: Params): string[] {
  const out: string[] = [];
  const focus = pm.talk_focus;
  if (focus) out.push(`focus=${focus === "brightness" ? "dim" : focus === "blur" ? "blur" : "none"}`);
  if (pm.brightness_value && Number.isFinite(Number(pm.brightness_value))) out.push(`dim=${Math.max(0, Math.min(1, Number(pm.brightness_value) / 100))}`);
  if (pm.talk_anim) out.push(`jump=${pm.talk_anim !== "none"}`);
  if (pm.pos_change_time && /^\d+$/.test(pm.pos_change_time)) out.push(`move-time=${pm.pos_change_time}ms`);
  if (pm.effect) {
    const e = pm.effect;
    out.push(`easing=${/linear/i.test(e) ? "linear" : /InOut/.test(e) ? "ease-in-out" : /Out/.test(e) ? "ease-out" : /In/.test(e) ? "ease-in" : "ease"}`);
  }
  return out;
}

/** `[chara_config]` の属性を現在の設定へ適用し、更新後の設定と未対応属性一覧を返す。 */
export function applyCharaConfig(config: CharaConfig, pm: Params): { config: CharaConfig; lossy: string[] } {
  const next = { ...config };
  if (pm.pos_mode) next.posMode = pm.pos_mode === "true";
  if (pm.time) next.time = pm.time;
  if (pm.memory) next.memory = pm.memory === "true";
  if (pm.talk_anim) next.talkAnim = pm.talk_anim;
  const lossy = Object.entries(pm)
    .filter(([k, v]) => v !== "" && !APPLIED_CONFIG.has(k) && !((k === "talk_focus" || k === "talk_anim") && v === "none"))
    .map(([k, v]) => `${k}=${v}`);
  return { config: next, lossy };
}

export interface KsSource {
  /** `data/scenario` からの相対パス。 */
  file: string;
  source: string;
  /** 同じ入力からすでに得たコマンド列があれば再利用する。 */
  commands?: readonly RawCommand[];
}

/**
 * 全 .ks ファイルから `[chara_new]` と `[chara_face]` を収集する。ファイル順からは実行順を一意に決められないため、
 * 先に `[chara_new]` をすべて収集してから `[chara_face]` を登録する。同名定義に矛盾がある場合は `notes` に記録する。
 */
export function collectCharas(sources: readonly KsSource[]): { defs: CharaDefs; notes: string[] } {
  const defs: CharaDefs = { charas: new Map(), jnames: new Map() };
  const notes: string[] = [];
  const tags: { file: string; c: RawCommand }[] = [];
  for (const { file, source, commands } of sources) {
    for (const c of commands ?? lex(source, file).commands) {
      if (c.name === "chara_new" || c.name === "chara_face") tags.push({ file, c });
    }
  }
  const dynamic = (pm: Params) => Object.values(pm).some((v) => /^[&%]/.test(v));

  for (const { file, c } of tags) {
    if (c.name !== "chara_new") continue;
    const pm = c.pm;
    const where = `${file}:${c.line}`;
    if (!pm.name || !pm.storage || dynamic(pm)) {
      notes.push(`${where} [chara_new] は name と storage を文字で書いたものだけ取り込みます`);
      continue;
    }
    const known = defs.charas.get(pm.name);
    if (known && known.faces.default !== pm.storage) notes.push(`${where} [chara_new name=${pm.name}] が別の画像で定義し直されています（後のものを使います）`);
    const def: CharaDef = { name: pm.name, jname: pm.jname ?? "", faces: { ...known?.faces, default: pm.storage }, reflect: pm.reflect === "true" };
    const size = (v: string | undefined) => (v && Number.isFinite(Number(v)) ? Number(v) : undefined);
    const width = size(pm.width);
    const height = size(pm.height);
    if (width !== undefined) def.width = width;
    if (height !== undefined) def.height = height;
    if (pm.color) notes.push(`${where} [chara_new name=${pm.name}] の color（名前の色）は取り込んでいません`);
    defs.charas.set(pm.name, def);
    if (def.jname !== "") defs.jnames.set(def.jname, pm.name);
  }

  for (const { file, c } of tags) {
    if (c.name !== "chara_face") continue;
    const pm = c.pm;
    const where = `${file}:${c.line}`;
    const def = pm.name ? defs.charas.get(pm.name) : undefined;
    if (!def || !pm.face || !pm.storage || dynamic(pm)) {
      notes.push(`${where} [chara_face name=${pm.name ?? ""} face=${pm.face ?? ""}] を取り込めません（キャラクターが未定義か、引数が足りません）`);
      continue;
    }
    if (def.faces[pm.face] !== undefined && def.faces[pm.face] !== pm.storage) notes.push(`${where} [chara_face name=${pm.name} face=${pm.face}] が別の画像で定義し直されています（後のものを使います）`);
    def.faces[pm.face] = pm.storage;
  }
  return { defs, notes };
}

/** `[chara_config]` を順番に適用して初期設定を求める（シナリオ本文として変換しない初期化ファイルの設定を全ファイルの初期値とするため）。 */
export function collectCharaConfig(sources: readonly KsSource[]): { config: CharaConfig; notes: string[] } {
  let config: CharaConfig = { ...DEFAULT_CHARA_CONFIG };
  const notes: string[] = [];
  for (const { file, source, commands } of sources) {
    for (const c of commands ?? lex(source, file).commands) {
      if (c.name !== "chara_config") continue;
      const applied = applyCharaConfig(config, c.pm);
      config = applied.config;
      if (applied.lossy.length > 0) notes.push(`${file}:${c.line} [chara_config] の ${applied.lossy.join(" ")} は変換していません`);
    }
  }
  return { config, notes };
}

/**
 * `[chara_ptext name=X]`（または `#X` 行）で名前欄に表示される話者名を解決する。
 * `X` が `jname` または `[chara_new]` の `name` に一致すればそのキャラクターの `jname` を返し（`jname` が空文字なら名前欄も空）、未登録なら `X` をそのまま返す。
 */
export function speakerName(name: string, defs: CharaDefs): string {
  const chara = defs.charas.get(defs.jnames.get(name) ?? name);
  return chara ? chara.jname : name;
}

/**
 * `[chara_new]` / `[chara_face]` の定義から `cast.json` のエントリを生成する。立ち絵セットは `"default"` 1つで、表情ごとに差分を持つ。
 * `width` / `height` が指定されているキャラクターのみ表示サイズを設定する（位置は自動配置または座標指定で決まるため `positions` は持たない）。
 * 片方の辺のみ指定されている場合は `naturalSize` で元画像の実寸を取得し、アスペクト比からもう片方を算出する（取得できなければサイズ指定を省き `onNote` で通知）。
 */
export function castEntry(
  def: CharaDef,
  extra: ReadonlyMap<string, string> = new Map(),
  naturalSize?: (image: string) => { width: number; height: number } | null,
  onNote?: (note: string) => void,
): CastEntry {
  const variants: Record<string, CastVariant> = {};
  for (const [face, image] of [...Object.entries(def.faces), ...extra]) {
    if (variants[face]) continue;
    const variant: CastVariant = { image };
    const size = frameFor(def, image, naturalSize);
    if (size) variant.frame = size;
    else if (def.width !== undefined || def.height !== undefined) onNote?.(`${def.name} の ${face}（${image}）は画像の大きさが分からないため、[chara_new] の width / height を使わず実寸で出します`);
    variants[face] = variant;
  }
  return { appearances: { [DEFAULT_APPEARANCE]: { variants } } };
}

function frameFor(def: CharaDef, image: string, naturalSize?: (image: string) => { width: number; height: number } | null): { width: number; height: number } | null {
  const { width, height } = def;
  if (width !== undefined && height !== undefined) return { width, height };
  if (width === undefined && height === undefined) return null;
  const natural = naturalSize?.(image);
  if (!natural || natural.width === 0 || natural.height === 0) return null;
  // TyranoScript は指定された辺のみ CSS に設定するため、未指定の辺は元画像のアスペクト比に従って決まる
  if (width !== undefined) return { width, height: Math.round((natural.height * width) / natural.width) };
  return { width: Math.round((natural.width * height!) / natural.height), height: height! };
}
