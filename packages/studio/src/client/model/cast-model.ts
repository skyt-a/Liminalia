import type { CastModel, CastVariant } from "@liminalia/lang";

/** 公式プラグインが対応している立ち絵モデル種別一覧（`cast.json` の `model.type` およびプラグイン ID と一致）。 */
export const MODEL_PLUGINS = ["live2d", "spine"] as const;
export type ModelPlugin = (typeof MODEL_PLUGINS)[number];

/**
 * キャラクター画面の「立ち絵モデル」種別変更時に、`cast.json` へ書き込む内容または前提不足の通知理由を判定する（UI 非依存）。
 * - `write`: 保存する `model` オブジェクト（`"remove"` は削除、`null` は保存中止）
 * - `notice`: 保存中止時の案内種別（`"no-plugin"`: プラグイン未導入、`"no-model"`: `characters/` にモデルファイルなし）
 * プラグインとモデルファイルが揃わない状態で書き込むとランタイムが静止画へ黙ってフォールバックしてしまうため、事前に書き込みを止めて案内する。
 */
export function modelChoice(next: string, o: { installed: ReadonlySet<string>; files: Readonly<Record<ModelPlugin, readonly string[]>> }): { write: CastModel | "remove" | null; notice: "no-plugin" | "no-model" | null } {
  if (!next) return { write: "remove", notice: null };
  if (next === "sway") return { write: { type: "sway" }, notice: null };
  if (next !== "live2d" && next !== "spine") return { write: null, notice: null };
  if (!o.installed.has(next)) return { write: null, notice: "no-plugin" };
  const src = o.files[next][0];
  if (!src) return { write: null, notice: "no-model" };
  return { write: { type: next, src }, notice: null };
}

// ---- 差分ごとの表情・モーション・アニメーション・スキン候補抽出 ----

const record = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/**
 * Live2D モデル定義（`.model3.json`）から差分で指定可能な表情名とモーション名を抽出する（`plugins/live2d` と同じスキーマ解釈）。
 * - `expressions`: `FileReferences.Expressions` の各 `Name`
 * - `motions`: `FileReferences.Motions` のグループ名（2件以上要素があるグループは個別指定用の `グループ:インデックス` も列挙）
 */
export function live2dNames(model3: unknown): { expressions: string[]; motions: string[] } {
  const refs = record(record(model3)?.FileReferences);
  const expressions = Array.isArray(refs?.Expressions) ? refs.Expressions.flatMap((e) => (typeof record(e)?.Name === "string" ? [record(e)!.Name as string] : [])) : [];
  const motions: string[] = [];
  for (const [group, list] of Object.entries(record(refs?.Motions) ?? {})) {
    motions.push(group);
    if (Array.isArray(list) && list.length > 1) list.forEach((_, i) => motions.push(`${group}:${i}`));
  }
  return { expressions: [...new Set(expressions)], motions };
}

/**
 * Spine スケルトン `.json` から差分で指定可能なアニメーション名とスキン名を抽出する（Spine 4.x の `{ name }[]` 配列と 3.7 以前の辞書形式の両方に対応）。
 * バイナリの `.skel` は対象外とし、呼び出し側で自由テキスト入力にフォールバックさせる。
 */
export function spineNames(skeleton: unknown): { animations: string[]; skins: string[] } {
  const root = record(skeleton);
  const animations = Object.keys(record(root?.animations) ?? {});
  const raw = root?.skins;
  const skins = Array.isArray(raw) ? raw.flatMap((s) => (typeof s === "string" ? [s] : typeof record(s)?.name === "string" ? [record(s)!.name as string] : [])) : Object.keys(record(raw) ?? {});
  return { animations, skins };
}

/**
 * 差分表示で実際に適用される Live2D / Spine モデル設定を解決する（キャラクター既定の `model` に同種別の差分 `model` をマージ、ランタイムの `attachPart` と同一規則）。
 */
export function variantModel(own: CastModel | undefined, v: CastVariant): CastModel | null {
  const mine = v.model;
  const isModel = (m: CastModel | undefined): m is CastModel => !!m && (MODEL_PLUGINS as readonly string[]).includes(m.type);
  if (isModel(mine)) return own?.type === mine.type ? { ...own, ...mine } : mine;
  if (mine) return null;
  return isModel(own) ? own : null;
}

/**
 * 差分の `model` オブジェクト内の単一プロパティを更新する（`undefined` で削除し、`type` のみになったら差分 `model` 自体を削除してキャラクター既定値に委ねる）。
 */
export function setVariantModel(v: CastVariant, type: string, key: string, value: string | boolean | undefined): void {
  const next: CastModel = v.model?.type === type ? { ...v.model } : { type };
  if (value === undefined) delete next[key];
  else next[key] = value;
  if (Object.keys(next).length === 1) delete v.model;
  else v.model = next;
}
