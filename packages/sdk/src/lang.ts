import type { CommandSpec, ParamSpec } from "@liminalia/lang";

/**
 * プラグイン API 定数と共通パラメータ仕様の定義元（@liminalia/lang からも再エクスポートされる）。
 * プラグイン API バージョン、ルールトランジション用パラメータ、演出スキップ用パラメータ、英語ドキュメント付与ヘルパーを含む。
 */

/**
 * コマンド・Web 描画プラグインの API バージョン（CommandPlugin / WebPlugin の apiVersion、および package.json の liminalia.api / engines.liminalia で使用）。
 * 各バージョンの変更履歴は @liminalia/lang の registry.ts を参照。
 */
export const PLUGIN_API_VERSION = 8;

/**
 * 組み込みのトランジションルール名一覧（ルール画像ファイルを用意せずに使えるトランジションパターン）。
 * wipe-* は指定方向へのワイプ、circle-in / circle-out は円形開閉、blinds / blinds-vertical は縦横ブラインド、
 * diamond はひし形展開、noise はランダムなタイル切り替え。
 */
export const RULE_PATTERNS = ["wipe-left", "wipe-right", "wipe-up", "wipe-down", "circle-in", "circle-out", "blinds", "blinds-vertical", "diamond", "noise"] as const;

/** ルール画像トランジション（ユニバーサルトランジション）の共通パラメータ仕様。指定時は method より優先され、カスタムコマンドでもそのまま利用できる。 */
export const RULE_PARAMS: Readonly<Record<string, ParamSpec>> = {
  rule: { type: { kind: "asset", folder: "images" }, doc: "ルール画像（白黒）。暗いところから先に切り替わる。method より優先する", docEn: "Rule image (grayscale; darker areas change first; overrides method)" },
  pattern: { type: { kind: "enum", values: [...RULE_PATTERNS] }, doc: "組み込みのルール（rule を書かないとき。wipe-left、circle-out、blinds、noise など）", docEn: "Built-in rule, used when rule isn't given (wipe-left, circle-out, blinds, noise and so on)" },
  vague: { type: { kind: "int", min: 0, max: 255 }, default: "64", doc: "ルールの境目のぼかし（0〜255。大きいほど柔らかい）", docEn: "Softness of the rule's edge (0 to 255; higher is softer)" },
};

/**
 * 時間のかかる演出をクリック（決定キー・タップ）で末尾までスキップ可能にする共通パラメータ仕様。
 * プロジェクト全体で演出スキップを無効化する場合は liminalia.json の ui.input.skipEffects を false に設定する。
 */
export const SKIP_PARAM: ParamSpec = {
  type: { kind: "bool" },
  default: "true",
  doc: "クリック、決定キー、タップで演出を終わりまで飛ばせる。false なら飛ばせない（スキップ中は書かなくてもすぐ終わる）",
  docEn: "Lets a click, the Enter key or a tap finish the effect at once. false prevents it (while skipping, it ends at once anyway)",
};

/**
 * 単一コマンドの英語ドキュメント定義。params はパラメータ名ごとの説明、keywords はパーツ挿入パネル用の英語検索語、
 * example は英語の使用例（日本語の使用例にキャラクター名や表示テキストが含まれる場合のみ指定）。
 */
export interface CommandEnglish {
  summary: string;
  params?: Readonly<Record<string, string>>;
  keywords?: readonly string[];
  example?: string;
}

/** withEnglish の対象となるコマンド定義の共通インターフェース（CommandSpec と CommandDefinition の両方に対応）。 */
export interface EnglishTarget {
  name: string;
  summaryEn?: string;
  keywordsEn?: readonly string[];
  exampleEn?: string;
  params: Readonly<Record<string, { docEn?: string }>>;
}

/**
 * コマンド定義配列に英語ドキュメントを一括付与する（テーブル側の英語定義を優先し、テーブルに無い項目は元の英語定義を維持する）。
 * table は コマンド名 → { summary, params, keywords, example } のマップ。
 */
export function withEnglish<T extends EnglishTarget>(commands: readonly T[], table: Readonly<Record<string, CommandEnglish>>): T[] {
  return commands.map((c) => withCommandEnglish(c, table[c.name]));
}

/** 単一のコマンド定義に英語ドキュメントを付与する（同名の @choice 行と選択肢ブロック行の両方に適用する用途など）。 */
export function withCommandEnglish<T extends EnglishTarget>(c: T, en: CommandEnglish | undefined): T {
  if (!en) return c;
  const params: Record<string, { docEn?: string }> = {};
  for (const [name, p] of Object.entries(c.params)) {
    const docEn = en.params?.[name] ?? p.docEn;
    params[name] = docEn === undefined ? p : { ...p, docEn };
  }
  const keywordsEn = en.keywords ?? c.keywordsEn;
  const exampleEn = en.example ?? c.exampleEn;
  return { ...c, summaryEn: en.summary, params, ...(keywordsEn ? { keywordsEn } : {}), ...(exampleEn ? { exampleEn } : {}) } as T;
}

/** CommandSpec も withEnglish に渡せることを保証するための型再エクスポート。 */
export type { CommandSpec };
