import { appearanceKey, DEFAULT_APPEARANCE, DEFAULT_FRAME_SIZE, FRAME_POSITIONS, frameSize, type Cast, type CastAppearance, type CastEntry, type CastFrame, type CastVariant } from "@liminalia/lang";

/**
 * 立ち絵プラグイン Tyrano Tatie（tatie）の設定（`window.TYRANO_TATIE_SETTINGS`）を `Cast` に変換する。
 * Liminalia のキャスト定義は tatie の設定と同構造のため、`storage` → `image` としてほぼそのまま変換する。
 * `frame` の欠落値は tatie 実行時のデフォルト値で補完する（サイズ 632×843、`left` / `center` / `right` は `(0, 0)`）。
 * 別名のグローバル変数に同構造の設定を持つプラグインの変換にも利用できる。
 */
export function castFromTatieSettings(settings: unknown): Cast {
  const characters = (settings as { characters?: Record<string, unknown> } | null)?.characters ?? {};
  const cast: Cast = {};
  for (const [name, raw] of Object.entries(characters)) {
    const character = (raw ?? {}) as TatieCharacter;
    const entry: CastEntry = { appearances: {} };
    if (character.defaultAppearance) entry.defaultAppearance = character.defaultAppearance;
    for (const [key, appearance] of Object.entries(tatieAppearances(character))) {
      const out: CastAppearance = { variants: {} };
      if (appearance.label) out.label = appearance.label;
      for (const [variantKey, variant] of Object.entries(appearance.variants ?? {})) {
        if (!variant || typeof variant.storage !== "string") continue;
        const v: CastVariant = { image: variant.storage, frame: tatieFrame(variant.frame) };
        if (variant.cacheKey) v.cacheKey = String(variant.cacheKey);
        out.variants[variantKey] = v;
      }
      entry.appearances[key] = out;
    }
    cast[name] = entry;
  }
  return cast;
}

/**
 * 2つの `Cast` をマージする。同名のキャストは立ち絵セット単位・差分単位で `over` 側を優先し、
 * `over` に存在しない立ち絵セットや差分は `base` 側を残す。`defaultAppearance` も `over` に指定があれば上書きする。
 */
export function mergeCast(base: Cast, over: Cast): Cast {
  const out: Cast = structuredClone(base);
  for (const [name, entry] of Object.entries(over)) {
    const target = out[name];
    if (!target) {
      out[name] = structuredClone(entry);
      continue;
    }
    if (entry.defaultAppearance) target.defaultAppearance = entry.defaultAppearance;
    for (const [key, appearance] of Object.entries(entry.appearances)) {
      const into = (target.appearances[key] ??= { variants: {} });
      if (appearance.label) into.label = appearance.label;
      Object.assign(into.variants, structuredClone(appearance.variants));
    }
  }
  return out;
}

/**
 * キャストの画像パスと `frame` を tatie の設定オブジェクトへ書き戻す（立ち絵の位置調整画面からの保存用）。`settings` は破壊的に更新される。
 *
 * - 更新対象は各差分の `storage`（= `image`）と `frame` のみ。未登録のキャスト、立ち絵セット、差分は追加する
 * - 未知のプロパティ、`defaultCharacter`、`frameReference`、立ち絵セットの `label`、既存差分の `cacheKey` は維持する
 *   （新規追加した差分にのみキャスト側の `cacheKey` をコピーする）
 * - `frame` を持たない差分（`[chara_new]` 由来の実寸表示差分）は tatie 形式で表現できないためスキップし、`skipped` に記録する
 * - キャスト側から削除されたキャスト、立ち絵セット、差分は `settings` からは削除しない
 * - 旧形式（`appearances` を持たず `variants` 直下に差分を置く設定）のキャストは、単一の立ち絵セットのみを更新する場合は旧形式を維持し、
 *   別の立ち絵セットを追加する場合は tatie 本体の保存処理と同様に `appearances` 形式へ移行する
 */
export function applyCastToTatieSettings(settings: unknown, cast: Cast): { settings: TatieSettings; written: number; skipped: string[] } {
  const out = (settings && typeof settings === "object" ? settings : {}) as TatieSettings;
  out.characters ??= {};
  const skipped: string[] = [];
  let written = 0;
  for (const [name, entry] of Object.entries(cast)) {
    const framed = new Map<string, [string, CastVariant][]>();
    for (const [key, appearance] of Object.entries(entry.appearances ?? {})) {
      const list: [string, CastVariant][] = [];
      for (const [variantKey, variant] of Object.entries(appearance.variants ?? {})) {
        if (variant.frame) list.push([variantKey, variant]);
        else skipped.push(`${name} / ${key} / ${variantKey}`);
      }
      if (list.length > 0) framed.set(key, list);
    }
    if (framed.size === 0) continue;
    const character = (out.characters[name] ??= { defaultAppearance: appearanceKey(entry), appearances: {} });
    if (!character.appearances) {
      const legacy = character.defaultAppearance || DEFAULT_APPEARANCE;
      if ([...framed.keys()].every((key) => key === legacy)) {
        character.variants ??= {};
        for (const [variantKey, variant] of framed.get(legacy)!) writeTatieVariant(character.variants, variantKey, variant);
        written += framed.get(legacy)!.length;
        continue;
      }
      character.appearances = { [legacy]: { label: "標準", variants: character.variants ?? {} } };
      delete character.variants;
    }
    for (const [key, list] of framed) {
      const appearance = (character.appearances[key] ??= entry.appearances[key]?.label ? { label: entry.appearances[key].label, variants: {} } : { variants: {} });
      appearance.variants ??= {};
      for (const [variantKey, variant] of list) writeTatieVariant(appearance.variants, variantKey, variant);
      written += list.length;
    }
  }
  return { settings: out, written, skipped };
}

function writeTatieVariant(variants: Record<string, TatieVariant | undefined>, key: string, variant: CastVariant): void {
  const target = variants[key];
  const frame = variant.frame!;
  const size = frameSize(frame);
  const tatieFrame = { width: size.width, height: size.height, positions: structuredClone(frame.positions ?? {}) };
  if (target) {
    target.storage = variant.image;
    target.frame = { ...target.frame, ...tatieFrame };
    return;
  }
  variants[key] = { storage: variant.image, ...(variant.cacheKey ? { cacheKey: variant.cacheKey } : {}), frame: tatieFrame };
}

// ---- tatie 設定の型定義 ----

/** tatie の設定（`window.TYRANO_TATIE_SETTINGS`）。未知のプロパティもそのまま保持する。 */
export interface TatieSettings {
  defaultCharacter?: string;
  characters: Record<string, TatieCharacter>;
  [key: string]: unknown;
}

interface TatieVariant {
  storage?: string;
  cacheKey?: string | number;
  frame?: { width?: unknown; height?: unknown; positions?: Record<string, { left?: unknown; top?: unknown } | undefined>; [key: string]: unknown };
  [key: string]: unknown;
}

interface TatieAppearance {
  label?: string;
  variants?: Record<string, TatieVariant | undefined>;
  [key: string]: unknown;
}

interface TatieCharacter {
  defaultAppearance?: string;
  appearances?: Record<string, TatieAppearance>;
  /** 旧形式（立ち絵セット階層を持たない差分のみの定義）。 */
  variants?: Record<string, TatieVariant | undefined>;
  [key: string]: unknown;
}

/** 立ち絵セット一覧を正規化して返す。旧形式は `defaultAppearance`（未指定時は `"default"`）の単一セットとして扱う。 */
function tatieAppearances(character: TatieCharacter): Record<string, TatieAppearance> {
  if (character.appearances) return character.appearances;
  if (character.variants) return { [character.defaultAppearance || DEFAULT_APPEARANCE]: { label: "標準", variants: character.variants } };
  return {};
}

function numberOr(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number.parseFloat(String(value));
  return Number.isFinite(n) ? n : fallback;
}

function tatieFrame(frame: TatieVariant["frame"]): CastFrame {
  const positions: NonNullable<CastFrame["positions"]> = {};
  const source = frame?.positions ?? {};
  for (const key of new Set([...FRAME_POSITIONS, ...Object.keys(source)])) {
    const p = source[key];
    positions[key] = { left: numberOr(p?.left, 0), top: numberOr(p?.top, 0) };
  }
  return { width: numberOr(frame?.width, DEFAULT_FRAME_SIZE.width), height: numberOr(frame?.height, DEFAULT_FRAME_SIZE.height), positions };
}
