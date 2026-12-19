import type { Args } from "./runtime.ts";
import type { Value } from "./value.ts";

/**
 * ステージ上に継続表示されるテキスト（`@layer-text` の文字列やチャットの吹き出し履歴など、stage.extra に保存されるテキスト）を、
 * プレイ中の言語切り替え時や別言語でのセーブデータロード時に現在の言語で再翻訳するための原文メタデータ。
 *
 * 表示テキストを持つ状態オブジェクトに `i18n: { <field>: TextOrigin }`（field は text / title / label 等のプロパティ名）を添えておくと、
 * `Runtime.retranslate` が stage.extra を走査して該当プロパティを現在言語の翻訳文字列へ書き換える。
 * - `arg`: コマンド仕様で `translate: "text"` が指定されたパラメータのリテラル文字列
 * - `line`: シナリオ本文行（チャット吹き出し等。テキストに加えてルビ・装飾付きの `parts` も再構築する）
 * - `option`: 選択肢のラベル文字列
 * - `speaker`: 話者名・表示名（対象プロパティが `label` で翻訳結果が `speaker` と一致する場合は `label` を削除する）
 */
export interface TextOrigin {
  kind: "arg" | "line" | "option" | "speaker";
  /** 記述元のシナリオファイル名（`speaker` 種別では省略）。 */
  file?: string;
  /** 原文テキスト（本文行と選択肢は `printInline` で正規化した文字列）。 */
  source: string;
  /** 直前のラベル名（翻訳辞書の contexts 照合用）。 */
  context?: string;
  /** 行末の固定行 ID（`#line:ID`、本文行と選択肢で指定されている場合は ID 優先で翻訳を引く）。 */
  id?: string;
}

export const I18N_FIELD = "i18n";

/** コマンドパラメータ評価時に抽出された翻訳対象リテラルの原文情報マップ（`resolveArgs` が登録）。 */
const origins = new WeakMap<Args, Record<string, TextOrigin>>();

/** パラメータの原文情報を記録する（ランタイムの `resolveArgs` 専用）。 */
export function noteArgOrigin(args: Args, name: string, origin: TextOrigin): void {
  let o = origins.get(args);
  if (!o) origins.set(args, (o = {}));
  o[name] = origin;
}

/**
 * コマンドのパラメータのうち、翻訳対象（`translate: "text"`）としてリテラル記述された文字列の原文情報を取得する（式評価で生成された値には付与されない）。
 * テキストを状態に保持するコマンドがこれを `i18n` フィールドに保存しておくと、言語切り替え時に自動で再翻訳される。
 */
export function argOrigin(args: Args, name: string): TextOrigin | undefined {
  return origins.get(args)?.[name];
}

/** シナリオ上に明示記述されたパラメータ名の集合（`resolveArgs` が登録。コマンド既定値等で補完された項目は含まない）。 */
const writtenArgs = new WeakMap<Args, ReadonlySet<string>>();

/** シナリオ上に明示記述されたパラメータ名集合を記録する（ランタイムの `resolveArgs` 専用）。 */
export function noteWrittenArgs(args: Args, names: ReadonlySet<string>): void {
  writtenArgs.set(args, names);
}

/** 指定パラメータがシナリオ上で明示記述されていたか判定する（既定値で補完された場合は false）。 */
export function argWritten(args: Args, name: string): boolean {
  return writtenArgs.get(args)?.has(name) ?? false;
}

/** undefined を除いた `i18n` メタデータマップを生成する（有効なエントリが 1 つも無ければ undefined を返す）。 */
export function textOrigins(fields: Record<string, TextOrigin | undefined>): Record<string, TextOrigin> | undefined {
  const out: Record<string, TextOrigin> = {};
  for (const [k, v] of Object.entries(fields)) if (v) out[k] = v;
  return Object.keys(out).length > 0 ? out : undefined;
}

const isRecord = (v: unknown): v is Record<string, Value> => !!v && typeof v === "object" && !Array.isArray(v);

/** `stage.extra` 等のネスト構造を再帰走査し、`i18n` メタデータを持つオブジェクトを順番に列挙する。 */
export function* withOrigins(value: unknown, depth = 0): Generator<{ target: Record<string, Value>; origins: Record<string, TextOrigin> }> {
  if (depth > 12) return;
  if (Array.isArray(value)) {
    for (const v of value) yield* withOrigins(v, depth + 1);
    return;
  }
  if (!isRecord(value)) return;
  const own = value[I18N_FIELD];
  if (isRecord(own)) yield { target: value, origins: own as unknown as Record<string, TextOrigin> };
  for (const [k, v] of Object.entries(value)) if (k !== I18N_FIELD && v && typeof v === "object") yield* withOrigins(v, depth + 1);
}
