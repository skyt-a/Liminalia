/**
 * コマンドリファレンスのインタラクティブデモ（「この例を再生」「この行を再生」）用データ。
 * scripts/prepare-ref-demo.mjs が生成する ref-demo.json と、public/play-ref/（デモ用ビルド済みプレイヤー）を使用する。
 * ref-demo.json が未生成の環境では再生 UI を表示しない。
 */
interface RefDemoData {
  /** サンプルコードをまとめたシナリオファイル名（各コマンド名がラベルになる）。fileEn は英語版シナリオファイル名。 */
  file: string;
  fileEn?: string;
  /**
   * 再生可能なコマンド例の一覧。played はデモ用プロジェクトの素材に合わせて書き換えた実行用コード（未変更の場合は省略）。
   * renamed は素材名やキャラクター名をデモ用に置換したかどうか、added はパラメータ変更の効果が分かるよう補った追加指定（width=880 など）。
   */
  playable: Record<string, RefPlayed>;
  playableEn?: Record<string, RefPlayed>;
  /** パラメータビルダーで値を変更して試せるコマンド定義（コマンド名 → 対象コマンド行と選択項目）。builderEn は英語版定義。 */
  builder?: Record<string, RefBuilder>;
  builderEn?: Record<string, RefBuilder>;
}

interface RefPlayed {
  played?: string;
  renamed?: boolean;
  added?: string;
}

/** ビルダーの入力欄に出すパラメータ定義。positional は名前なしパラメータの位置（名前付き専用は -1）、value はコード例での初期値。 */
export interface RefChoice {
  name: string;
  kind: string;
  values: string[];
  default?: string;
  required: boolean;
  positional: number;
  value: string | null;
}
/** ビルダーの編集対象情報。line は再生コード（played または example）の index 行目にあるコマンド行。 */
export interface RefBuilder {
  index: number;
  line: string;
  params: RefChoice[];
}

const found = Object.values(import.meta.glob<RefDemoData>("./ref-demo.json", { eager: true, import: "default" }));
const data = found[0] ?? null;

export interface RefDemo {
  /**
   * デモ用プレイヤーを待機状態で開く iframe URL（空ラベル #standby と ?standby=1 を指定し、UI 言語は ?lang= で切り替える）。
   * 読み込み完了後に実行対象のラベルやコマンド行をメッセージ送信して再生する（scripts/ref-demo-run.js）。
   */
  src: string;
  file: string;
  played?: string;
  /** 素材名をデモ用に置換したかどうか（renamed）と、追加したパラメータ名（added）。いずれも変更後の全文は played に格納される。 */
  renamed?: boolean;
  added?: string;
  /** パラメータビルダーの定義（組み立てた1行をプレイヤーに渡すと、元のコマンド行を差し替えて再生する）。 */
  builder?: RefBuilder;
}

export function refDemo(name: string, lang: "ja" | "en" = "ja"): RefDemo | null {
  if (!data) return null;
  const file = lang === "en" ? data.fileEn : data.file;
  const hit = (lang === "en" ? data.playableEn : data.playable)?.[name];
  if (!file || !hit) return null;
  const builder = (lang === "en" ? data.builderEn : data.builder)?.[name];
  return { src: `/play-ref/index.html?start=${encodeURIComponent(`${file}#standby`)}&autostart=1&standby=1&lang=${lang}`, file, played: hit.played, renamed: hit.renamed, added: hit.added, builder };
}
