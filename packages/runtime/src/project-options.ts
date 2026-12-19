import { achievementGoals, autoLayoutRules, cgMatcher, chatDialogueOption, endingAchievements, uiForLanguage, type CastEntry, type ChapterInfo, type CommandDefaults, type ExtraConfig, type UiConfig, type VoiceLock } from "@liminalia/lang";
import type { CommandImpl, RuntimeOptions, Translator } from "./runtime.ts";
import type { Value } from "./value.ts";

/**
 * プロジェクト設定（liminalia.json 等）からランタイム設定（RuntimeOptions）を構築する共通ファクトリ。
 * Web プレイヤー（packages/web）とヘッドレス実行系（lim trace / test / coverage / reach / build --seed / voice-lock、Studio の現在地プレビューと全ルートテスト、VS Code のテストプレイ）のすべてでこの関数を共有し、
 * 実行形態ごとに異なる項目（RUNTIME_OPTION_OWNERS で caller 指定された項目）のみを呼び出し側で上書きする。
 * これにより実プレイとヘッドレス実行の間で自動配置・多言語分岐・台詞括弧処理・ボイス連番などの挙動が食い違うのを防ぐ。
 */

/**
 * RuntimeOptions の各プロパティの設定責務の定義。
 * - `"project"`: projectRuntimeOptions がプロジェクト設定から決定する項目
 * - `{ caller }`: 呼び出し側が実行用途に応じて指定する項目（文字列はその理由）
 * RuntimeOptions に新規プロパティを追加すると、ここへ分類を追加するまで型チェックと単体テスト（project-options.test.ts）が通らない仕組みになっている。
 */
export const RUNTIME_OPTION_OWNERS = {
  speakers: "project",
  commands: "project",
  commandDefaults: "project",
  variables: "project",
  gameVersion: "project",
  saveMigrations: "project",
  chapters: "project",
  achievementGoals: "project",
  endingAchievements: "project",
  endingKinds: "project",
  cast: "project",
  autoLayout: "project",
  voiceLock: "project",
  cg: "project",
  chatDialogue: "project",
  // 選択肢を本文の流れの中にインライン表示する設定（ui.choice.position: "inline"。NVL モード中に選択結果を本文履歴として残す）
  inlineChoices: "project",
  stripQuotes: "project",
  language: "project",
  translator: "project",
  loadData: "project",
  seed: { caller: "乱数の種。遊ぶ側は決めず、台本のテストと網羅は回ごとに決める" },
  maxSteps: { caller: "命令の数の上限。流し方ごとに、終わらない繰り返しで止める所が違う" },
  onError: { caller: "実行時のエラーで止めるか。遊ぶ側と画面なしの流しは続けて知らせる（continue）が、実行器の既定は止める" },
  returnWithoutCall: { caller: "呼ばれていない @return の扱い。網羅のファイルごとの流しだけが、@call で呼ぶだけのファイルを先頭から流すので続ける" },
  onAssign: { caller: "変数を入れたときの知らせ。制作画面が値を決めた行を控えるためのもので、流し方が使う" },
  onStep: { caller: "命令の前の知らせ。網羅と台本のテストが通った行を数えるためのもので、流し方が使う" },
  beforeStep: { caller: "命令の前で待つ。遊ぶ側の作品の画面とブレークポイントだけが使う" },
  programCache: { caller: "読んだ台本の控え。遊ぶ側が一回のプレイを作り直しても読み解き直さないためのもので、流し方が持つ" },
  fastHeadless: { caller: "画面なしの軽量流し。walk などの探索経路だけが有効にする" },
  platform: { caller: "遊んでいる機種。遊ぶ側は調べて入れ、画面なしの流しは省いてパソコンのブラウザとする" },
} as const satisfies { readonly [K in keyof Required<RuntimeOptions>]: "project" | { readonly caller: string } };

type ProjectKey = { [K in keyof typeof RUNTIME_OPTION_OWNERS]: (typeof RUNTIME_OPTION_OWNERS)[K] extends "project" ? K : never }[keyof typeof RUNTIME_OPTION_OWNERS];

/** projectRuntimeOptions がプロジェクト設定から生成する RuntimeOptions の部分型。 */
export type ProjectRuntimeOptions = Pick<RuntimeOptions, ProjectKey>;

/** プロジェクト設定（liminalia.json）のうちランタイム挙動に影響する項目。パース直後の未検証 JSON をそのまま渡せる（型不正値は無視され、静的検証は lim check が担う）。 */
export interface ProjectRuntimeConfig {
  version?: unknown;
  variables?: unknown;
  saves?: { migrations?: unknown };
  commandDefaults?: unknown;
  chapters?: unknown;
  extra?: unknown;
  endingKinds?: unknown;
  autoLayout?: unknown;
  ui?: unknown;
  languages?: unknown;
}

/** projectRuntimeOptions の入力データ一式（ブラウザ・Node.js 双方で使えるようファイル I/O は呼び出し側で行う）。 */
export interface ProjectRuntimeSource {
  config: ProjectRuntimeConfig;
  /** 登録済み話者名の一覧（cast.json の speakers）。 */
  speakers: Iterable<string>;
  /** コア組み込み以外の追加コマンド実装（@liminalia/std の標準コマンドおよびプロジェクト導入プラグインのコマンド）。 */
  commands: readonly CommandImpl[];
  /** キャラクター定義マップ（cast.json の cast）。 */
  cast: Readonly<Record<string, CastEntry>> | Readonly<Record<string, unknown>>;
  /** 自動ボイス連番の固定マッピング（voice-lock.json、未作成または読み込み失敗時は null）。 */
  voiceLock?: VoiceLock | null;
  /** プロジェクトデータ（paths.data 配下の JSON）の同期読み込み関数（ヘッドレス実行時のみ使用。Web プレイヤーでは Host 側が非同期読み込みするため省略）。 */
  loadData?(name: string): unknown;
  /** 実行言語コード。省略時は原文言語（languages の先頭、未設定なら `""`）になる。 */
  language?: string;
  /** 実行言語に対応する翻訳辞書（原文言語で実行する場合は null または省略）。 */
  translator?: Translator | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** プロジェクト設定一式からランタイム設定（RUNTIME_OPTION_OWNERS の `"project"` 項目）を構築する。 */
export function projectRuntimeOptions(src: ProjectRuntimeSource): ProjectRuntimeOptions {
  const c = src.config;
  const extra = isRecord(c.extra) ? (c.extra as ExtraConfig) : undefined;
  const ui = isRecord(c.ui) ? (c.ui as UiConfig) : undefined;
  const languages = Array.isArray(c.languages) ? c.languages : [];
  const language = src.language ?? (typeof languages[0] === "string" ? languages[0] : "");
  const autoLayout = autoLayoutRules(c.autoLayout);
  const cg = cgMatcher(extra);
  const chatDialogue = chatDialogueOption(ui);
  const strip = uiForLanguage(ui, language)?.text?.quotes === "strip";
  return {
    speakers: [...src.speakers],
    commands: [...src.commands],
    cast: src.cast as Readonly<Record<string, CastEntry>>,
    ...(isRecord(c.variables) ? { variables: c.variables as Record<string, Value> } : {}),
    // プロジェクトのバージョン文字列（セーブデータに記録され式の `save.version` から参照可能。ビルド済みゲームでは project/build.json の値が渡る）
    ...(c.saves?.migrations === undefined ? {} : { saveMigrations: c.saves.migrations }),
    ...(typeof c.version === "string" && c.version !== "" ? { gameVersion: c.version } : {}),
    ...(isRecord(c.commandDefaults) ? { commandDefaults: c.commandDefaults as CommandDefaults } : {}),
    ...(Array.isArray(c.chapters) ? { chapters: c.chapters as ChapterInfo[] } : {}),
    achievementGoals: achievementGoals(extra),
    endingAchievements: endingAchievements(extra),
    ...(isRecord(c.endingKinds) ? { endingKinds: c.endingKinds } : {}),
    ...(autoLayout ? { autoLayout } : {}),
    voiceLock: src.voiceLock ?? null,
    ...(cg ? { cg } : {}),
    ...(chatDialogue ? { chatDialogue } : {}),
    // インライン選択肢設定（ui.choice.position: "inline"、実行言語別の ui.languages オーバーライドを適用した値で判定）
    ...(uiForLanguage(ui, language)?.choice?.position === "inline" ? { inlineChoices: true } : {}),
    // 台詞外側の括弧除去設定（ui.text.quotes、実行言語別の ui.languages オーバーライドを適用）
    stripQuotes: () => strip,
    language,
    translator: src.translator ?? null,
    ...(src.loadData ? { loadData: src.loadData } : {}),
  };
}
