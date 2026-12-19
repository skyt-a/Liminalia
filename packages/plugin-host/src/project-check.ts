import {
  castModelProblems,
  castProblems,
  castWarnings,
  checkAfterLoad,
  castSideProblems,
  checkAutoLayout,
  checkChapters,
  checkCommandDefaults,
  checkDraftStarts,
  checkEndings,
  checkExtra,
  checkFormat,
  checkItems,
  checkProject,
  checkProjectRules,
  checkScreenTemplates,
  checkSeverityConfig,
  checkSound,
  checkTones,
  checkNvlStyles,
  checkTranslation,
  dataTranslatables,
  checkUnusedSpeakersConfig,
  checkUi,
  checkUiCss,
  checkVerticalFont,
  checkVoiceLock,
  configTargets,
  configValueProblems,
  encodingDiagnostic,
  missingAssets,
  parse,
  placeConfigLines,
  projectMacros,
  promisedTargets,
  readConfigJson,
  soundStarts,
  suppressDiagnostics,
  targetCandidates,
  unusedSpeakersConfig,
  VARIABLE_KEY,
  type Cast,
  type ChapterInfo,
  type Diagnostic,
  type ExtraConfig,
  type JsonSchema,
  type PluginScreens,
  type ProjectTextSource,
  type ProjectFiles,
  type ScreenTemplateRules,
  type PunctuationConfig,
  type ProjectFileCheckCache,
  type Registry,
  type Script,
  type TargetHook,
  type UiConfig,
  type VoiceLock,
} from "@liminalia/lang";
import { declaredData, pluginDataCg } from "./data.ts";
import { pluginWrittenVariables, runPluginChecks, type CommandPlugin } from "./plugin.ts";

/**
 * 拡張パック（`packs/<フォルダ>/`）のシナリオおよび翻訳ファイルの生データ（`@liminalia/project` の `listPackSources` が読み込む構造）。
 * `dir` はプロジェクトルートからの相対パス、`speakers` はパック内 `cast.json` の話者一覧、`scripts` はシナリオ名 → テキスト、`translations` は言語コード → 翻訳 JSON テキスト。
 */
export interface PackCheckSource {
  dir: string;
  /** 実行時のパック適用順を決める識別子と順序（`pack.json` の `order`, `id`）。配列自体もこの順序（`listPackSources` の順）で渡す。 */
  id?: string;
  order?: number;
  speakers: readonly string[];
  scripts: ReadonlyMap<string, string>;
  translations: ReadonlyMap<string, string>;
}

/** パース済みの拡張パックデータ（シナリオは本体の話者一覧にパック内 `cast.json` の話者を追加してパースする。実行時はパックの `cast.json` エントリが本体側を上書きする）。 */
export interface ParsedPack {
  dir: string;
  scripts: Map<string, Script>;
  translations: ReadonlyMap<string, string>;
}

/**
 * 指定言語の翻訳ファイル（`owner` 省略時は本体の `lang/`、指定時は該当パックの `lang/`）が担当するパックシナリオの範囲を計算する。
 * ランタイムは「導入済みパックのうち適用順が最も後ろで該当言語の翻訳を持つパック（なければ本体）」の翻訳ファイルを全シナリオに適用する。
 * プレイヤーは任意のパック組み合わせを導入し得るため、全組み合わせを展開せず「対象シナリオの所属パックと `owner` のみを含む最小構成」で等価判定を行う:
 * - `alsoShown`: この翻訳ファイルで実際に表示され得るパックシナリオ（未翻訳チェックの対象にも含める）。本体翻訳なら同言語の翻訳を持たない全パック、
 *   パック翻訳なら翻訳を持たない全パックおよび `owner` より適用順が前のパック（ただし `owner` 自身が同名シナリオで上書きするファイルは除く）。
 * - `alsoUsedBy`: この翻訳では直接表示されないが、他のパック組み合わせとの兼ね合いで未使用翻訳（`unused-translation`）とみなさないパックシナリオ。
 */
export function packTranslationScope(packs: readonly ParsedPack[], language: string, owner?: ParsedPack): { alsoShown: Map<string, Script>[]; alsoUsedBy: Map<string, Script>[] } {
  const at = owner ? packs.indexOf(owner) : -1;
  const alsoShown: Map<string, Script>[] = [];
  const alsoUsedBy: Map<string, Script>[] = [];
  packs.forEach((p, i) => {
    if (p === owner) return;
    const own = p.translations.has(language);
    if (owner && i < at) {
      // owner より適用順が前のパックのシナリオは owner と同時導入された場合にこの翻訳で表示される（ただし owner が同名シナリオを持つ場合は常に上書きされるため表示されない）
      const hidden = new Map([...p.scripts].filter(([name]) => owner.scripts.has(name)));
      const shown = new Map([...p.scripts].filter(([name]) => !owner.scripts.has(name)));
      if (shown.size > 0) alsoShown.push(shown);
      if (hidden.size > 0) alsoUsedBy.push(hidden);
    } else if (!own) alsoShown.push(p.scripts);
    else alsoUsedBy.push(p.scripts);
  });
  return { alsoShown, alsoUsedBy };
}

/** 各拡張パックのシナリオをパースする（静的チェック、`lim voice-lock` / Studio のボイス番号ロック、`lim i18n` で同一のパース規則を共有する）。 */
export function parsePacks(packs: readonly PackCheckSource[], speakers: readonly string[]): ParsedPack[] {
  return packs.map((p) => {
    const said = [...new Set([...speakers, ...p.speakers])];
    return { dir: p.dir, scripts: new Map([...p.scripts].map(([name, text]) => [name, parse(text, name, { speakers: said })])), translations: p.translations };
  });
}

/**
 * プロジェクト全体の一括静的チェック（`lim check`, Studio, VS Code 拡張, MCP の `check_text` が同一入力から同一の診断リストを生成するための共通エントリ）。
 * ファイル I/O は直接行わず、読み込み済みのシナリオ・設定テキスト・翻訳ファイルおよびアセット参照コールバックを呼び出し側から受け取る。
 * `checkProject` への入力（外部参照ジャンプ先、`commandDefaults` で使用中のマクロ、変数、プラグイン書き込み変数）や翻訳・フォーマット版チェックをここで一元構築し、ツール間の結果差異を防ぐ。
 */

/** 静的チェックで参照する `liminalia.json` の設定項目（パース済みオブジェクト。`@liminalia/project` の `ProjectConfig` をそのまま渡せる）。 */
export interface ProjectCheckConfig {
  entry?: unknown;
  afterLoad?: unknown;
  extra?: unknown;
  variables?: unknown;
  commandDefaults?: unknown;
  chapters?: unknown;
  ui?: unknown;
  items?: unknown;
  scenes?: unknown;
  languages?: unknown;
  allowScript?: unknown;
  format?: unknown;
  title?: unknown;
  endingKinds?: unknown;
  autoLayout?: unknown;
  playtest?: unknown;
  /** プロジェクトで有効化されているプラグイン指定配列（`cast.json` の `model` に対応する描画プラグインが導入されているかの判定に使用）。 */
  plugins?: unknown;
  check?: { punctuation?: unknown; severity?: unknown; variables?: unknown; rules?: unknown; sound?: unknown; unusedSpeakers?: unknown } | undefined;
}

export interface ProjectCheckInput {
  /** プロジェクトルートのパス（プラグインの `check` フックへ渡される）。 */
  root: string;
  /** シナリオ一覧（拡張子なしファイル名 → パース済み AST と元テキスト。ファイル名順）。 */
  files: ReadonlyMap<string, { script: Script; text: string }>;
  /** パース済みの `liminalia.json` オブジェクトとその生テキスト（未作成・読み取り失敗時は `null`。JSON 構文エラー位置、未知プロパティ検証、行番号解決に使用）。 */
  config: ProjectCheckConfig;
  configText: string | null;
  /** `cast.json` のキャラクター定義（`cast`）、話者一覧（`speakers`）、および生テキスト（未作成時は `null`）。 */
  cast: Readonly<Record<string, unknown>>;
  speakers: readonly string[];
  castText: string | null;
  /** 診断結果に記録するキャスト定義ファイル名（プロジェクトルートからの相対パス、デフォルト `"cast.json"`）。 */
  castFile?: string;
  /**
   * 設定ファイル検証用の JSON Schema（スキーマ非対応環境では `null` とし未知キー検査を省略する）。
   * `null` を指定したファイルは JSON 構文エラーのみを報告する（VS Code 拡張では `liminalia.json` と `cast.json` のスキーマ検証をエディタ標準の JSON バリデータに委ねる）。
   */
  schemas?: { liminalia?: JsonSchema | null; cast?: JsonSchema | null; lang?: JsonSchema | null };
  /** コマンドレジストリ（プロジェクトの `commandDefaults` 適用後の `registry` と、`commandDefaults` 自体の検証に使う適用前の `baseRegistry`）。 */
  registry: Registry;
  baseRegistry?: Registry;
  /** 読み込み済みプラグイン一覧（標準コマンドを含む）。コマンドの遷移先フック、書き込み変数、データ内 CG、およびプラグイン `check` の実行に使用する。 */
  plugins: readonly CommandPlugin[];
  /** プロジェクトデータ（`paths.data` 配下の `.json`）を名前で取得するコールバックと、行番号解決用の生テキスト取得コールバック。 */
  data: (name: string) => unknown;
  dataText?: (name: string) => string | undefined;
  /** 診断結果に記録するデータディレクトリ名（プロジェクトルートからの相対パス、デフォルト `"data"`）。 */
  dataFolder?: string;
  /** 原文以外の各ターゲット言語の翻訳ファイル生テキスト（未作成時は `null`。`liminalia.json` の `languages` の 2 番目以降の順）。 */
  translations: readonly { language: string; text: string | null }[];
  /**
   * アセット存在確認インターフェース（`null` / 未指定時はアセットの実在チェックをスキップ）。
   * `actual` はファイル名の大小文字不一致の検出（`assetNameResolver`）、`head` はファイル先頭バイト列からの Git LFS 未展開ポインタ検出（`assetHeads`）に使用する。
   */
  assets?: {
    exists: (folder: string, path: string) => boolean;
    files?: (folder: string) => readonly string[] | undefined;
    actual?: (folder: string, path: string) => string | null | undefined;
    head?: (folder: string, path: string) => Uint8Array | null | undefined;
    svgText?: (folder: string, path: string) => string | null | undefined;
  } | null;
  /** `voice-lock.json` の生テキスト（存在しない場合は `null`）。 */
  voiceLockText?: string | null;
  /**
   * 拡張パック一覧（`packs/<フォルダ>/`、`listPackSources` の結果）。
   * パック内シナリオ専用の翻訳キーやボイスロック番号が未使用警告になるのを防ぎ、パック同梱の翻訳ファイル（`packs/<フォルダ>/lang/<言語>.json`）も本体＋パックの構成で検証する。
   */
  packs?: readonly PackCheckSource[];
  /**
   * プロジェクトルート配下の任意ファイルを読み取るインターフェース（カスタム CSS `ui.css` とその内部の `url()` / `@import` 検証、および画面テンプレートの検証用。`null` 時はスキップ）。
   */
  projectFiles?: ProjectFiles | null;
  /** `others` アセットフォルダ内のフォントバイナリを読み取るコールバック（縦書きフォントメトリクス検証用。未指定時はスキップ）。 */
  readFont?: (file: string) => Uint8Array | null;
  /** UTF-8 としてデコードできなかったシナリオ（ファイル名 → 推定エンコーディング名）。該当ファイルは `bad-encoding` のみを報告する。 */
  encodings?: ReadonlyMap<string, string>;
  /**
   * カスタム画面テンプレート（`liminalia.json` の `ui.templates`）の検証コンテキスト（これまたは `projectFiles` が未指定の場合はスキップ）。
   * `rules` には標準画面のテンプレート規則（`screenTemplateRules`）、`plugins` には各プラグインの `"./web"` が差し替える画面一覧（`pluginScreens`）を渡す。
   */
  screenTemplates?: { rules: ScreenTemplateRules; plugins?: readonly PluginScreens[] } | null;
  /** 呼び出し側で事前に収集した追加診断（プラグイン `package.json` のエンジン API バージョン不整合など）。 */
  more?: readonly Diagnostic[];
  /**
   * 診断の抑制（`// lim-ignore` および `check.severity`）を適用する直前に診断リストを加工するコールバック。`syntax` はシナリオパーサーが出力した構文診断の集合。
   * Studio 側でのカテゴリ付与や、読み込み失敗したプラグインの未知コマンド診断の集約に使用する。
   */
  adjust?: (diagnostics: Diagnostic[], syntax: ReadonlySet<Diagnostic>) => Diagnostic[];
}

/** プラグインコマンドが宣言している動的ジャンプ先抽出フック（`targets`）のマップを返す（Studio のフローチャート生成とも共通）。 */
export function pluginTargetHooks(plugins: readonly CommandPlugin[]): Map<string, TargetHook> {
  const hooks = new Map<string, TargetHook>();
  for (const p of plugins) for (const c of p.commands ?? []) if (typeof c.targets === "function") hooks.set(c.name, c.targets.bind(c));
  return hooks;
}

/** `liminalia.json` の `variables` から有効な変数パス形式のエントリのみを抽出する（不正キーは `configValueProblems` 側で報告済みのため除外。`loadProject` と同じ扱い）。 */
function usableVariables(raw: unknown): Record<string, unknown> | undefined {
  if (raw === undefined || !raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  return Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter(([key]) => VARIABLE_KEY.test(key)));
}

/**
 * `cast.json` の `model.type` を描画できるプラグインが導入されているか判定する関数を返す。
 * 読み込み済みプラグイン名が `type` と一致するか、`liminalia.json` の `plugins` に該当タイプの公式プラグイン（`plugins/live2d`, `liminalia-live2d` 等、Studio のキャラクター画面と同じ判定規則）が記載されていれば有効とみなす。
 */
function modelAvailable(plugins: readonly CommandPlugin[], configured: unknown): (type: string) => boolean {
  const names = new Set(plugins.map((p) => p.name));
  const specs = Array.isArray(configured) ? configured.filter((s): s is string => typeof s === "string").map((s) => s.replace(/\/+$/, "")) : [];
  return (type) => names.has(type) || specs.some((s) => s === type || s.endsWith(`/${type}`) || s === `liminalia-${type}` || s.endsWith(`/liminalia-${type}`));
}

/**
 * 多言語翻訳ファイル（原文以外の言語）を検証する（ファイル欠落時はその言語で原文が表示される旨を警告する）。
 * - 本体の翻訳ファイルは独自翻訳を持たないパックのシナリオにも適用されるため、パック側で使用されるキーも使用済みに含める（`packTranslationScope`）。
 * - パック同梱の翻訳ファイル（`packs/<フォルダ>/lang/<言語>.json`）は導入時に本体の翻訳全体を置き換えて本体シナリオにも適用されるため、本体＋該当パックを重ねた構成で検証する。
 */
function checkLanguages(input: ProjectCheckInput, scripts: ReadonlyMap<string, Script>, packs: readonly ParsedPack[]): Diagnostic[] {
  const out: Diagnostic[] = [];
  const sources = { registry: input.registry, project: input.config as ProjectTextSource, data: dataTranslatables(declaredData(input.plugins, (n) => input.data(n))) };
  const check = (text: string, name: string, own: ReadonlyMap<string, Script>, scope: ReturnType<typeof packTranslationScope>) => {
    // JSON 構文エラーは行・列番号付きで、スキーマ外の未知プロパティは類似キー候補付きで報告する
    const read = readConfigJson(text, name, input.schemas?.lang ?? null, "bad-translation");
    out.push(...read.diagnostics);
    if (read.value !== undefined) out.push(...checkTranslation(read.value, name, own, { ...sources, ...(scope.alsoShown.length > 0 ? { alsoShown: scope.alsoShown } : {}), ...(scope.alsoUsedBy.length > 0 ? { alsoUsedBy: scope.alsoUsedBy } : {}) }));
  };
  for (const { language, text } of input.translations) {
    const name = `lang/${language}.json`;
    if (text === null) {
      out.push({ severity: "warning", code: "missing-translation", message: `${language} の翻訳ファイルがありません（その言語では原文を表示します）`, file: name, line: 1, hint: `lim i18n ${language} で作成できます` });
      continue;
    }
    check(text, name, scripts, packTranslationScope(packs, language));
  }
  for (const pack of packs) {
    for (const { language } of input.translations) {
      const text = pack.translations.get(language);
      if (text === undefined) continue;
      check(text, `${pack.dir}/lang/${language}.json`, new Map([...scripts, ...pack.scripts]), packTranslationScope(packs, language, pack));
    }
  }
  return out;
}

/** 連番ボイスの番号ロック（`voice-lock.json` が存在する場合のみ）を検証する。パック内台詞も本体のロックファイルを参照するためパックシナリオも対象に含める。 */
function voiceLockDiagnostics(input: ProjectCheckInput, scripts: ReadonlyMap<string, Script>, packs: readonly ParsedPack[]): Diagnostic[] {
  if (input.voiceLockText === null || input.voiceLockText === undefined) return [];
  const read = readConfigJson(input.voiceLockText, "voice-lock.json", null, "bad-voice-lock");
  if (read.diagnostics.length > 0) return read.diagnostics.slice(0, 1);
  const assets = input.assets;
  // ファイル名の大小文字が実ファイルと一致しない音声も欠落扱いとする（大文字小文字を区別する Web サーバーやモバイル実機では再生できないため）
  const exists = (folder: string, path: string) => {
    if (!assets) return true;
    const real = assets.actual?.(folder, path);
    return real === undefined ? assets.exists(folder, path) : real === path;
  };
  const entry = typeof input.config.entry === "string" ? input.config.entry : undefined;
  return checkVoiceLock(read.value as VoiceLock, scripts, exists, { entry, packs: packs.map((p) => p.scripts) });
}

/**
 * プロジェクト全体の診断一覧を生成する（`lim check` が出力するもの。ソートは呼び出し側で行う）。
 * シナリオ内の `// lim-ignore` と `liminalia.json` の `check.severity` による抑制・重大度変更を適用し、設定ファイルの診断は該当プロパティの行番号へ解決する。
 */
export function projectDiagnostics(input: ProjectCheckInput, cache?: ProjectFileCheckCache): Diagnostic[] {
  const { config, registry, plugins } = input;
  const scripts = new Map<string, Script>();
  const syntax = new Set<Diagnostic>();
  for (const [file, { script }] of input.files) {
    scripts.set(file, script);
    for (const d of script.diagnostics) syntax.add(d);
  }
  const castFile = input.castFile ?? "cast.json";
  const castNames = new Set(Object.keys(input.cast));
  // cast.json の構造自体が不正なキャラクターは ID の存在のみ登録し、立ち絵セット・差分・立ち位置の詳細検証からは除外する
  const problems = castProblems(input.cast);
  const broken = new Set(problems.map((p) => p.who));
  const castEntries = Object.fromEntries(Object.entries(input.cast as Cast).filter(([who]) => !broken.has(who)));
  const variables = usableVariables(config.variables);
  const check = config.check ?? {};
  const ui = config.ui as UiConfig | undefined;
  const extra = config.extra as ExtraConfig | undefined;
  // プラグインコマンドが返すジャンプ先一覧（未使用ラベル検査およびサウンドチェックのフロー解析で使用）
  const promised = promisedTargets({ scripts: input.files, registry, hooks: pluginTargetHooks(plugins), data: input.data });
  const out: Diagnostic[] = [];
  // 設定 JSON の構文検証、スキーマ外の未知キー検出（ui 配下は checkUi 側で詳細検証するため除外）、および廃止・不正な設定値の検証
  if (input.configText !== null) {
    const read = readConfigJson(input.configText, "liminalia.json", input.schemas?.liminalia ?? null, "bad-config", ["ui"]);
    out.push(...read.diagnostics);
    if (read.value !== undefined) out.push(...configValueProblems(read.value, input.configText));
  }
  if (input.castText !== null) out.push(...readConfigJson(input.castText, castFile, input.schemas?.cast ?? null).diagnostics);
  // シナリオのフォーマットバージョン（format）がこのエンジンの対応上限を超えていないか検証する
  out.push(...checkFormat(config.format));
  out.push(
    ...problems.map((p): Diagnostic => ({ severity: "error", code: "bad-cast", message: p.message, file: castFile, line: 1, ...(p.hint ? { hint: p.hint } : {}), cast: { who: p.who } })),
    // 自動配置の定位置（side）設定の検証（castProblems と異なり、エラーがあっても該当キャラクターの立ち絵差分検証は継続する）
    ...castSideProblems(input.cast).map((p): Diagnostic => ({ severity: "error", code: "bad-cast", message: p.message, file: castFile, line: 1, hint: p.hint, cast: { who: p.who } })),
    ...castWarnings(castEntries).map(
      (w): Diagnostic => ({ severity: "warning", code: "cast-ambiguous", message: w.message, file: castFile, line: 1, hint: w.hint, cast: { who: w.who, ...(w.appearance ? { appearance: w.appearance } : {}), ...(w.kind ? { kind: w.kind } : {}) } }),
    ),
    // model（Live2D, Spine など）を描画するプラグインの導入確認（プラグイン自体のロード失敗は別途 plugin-load で報告される）
    ...castModelProblems(castEntries, modelAvailable(plugins, config.plugins)).map(
      (p): Diagnostic => ({ severity: "warning", code: "model-plugin-missing", message: p.message, file: castFile, line: 1, hint: p.hint, cast: { who: p.who } }),
    ),
  );
  out.push(
    ...checkProject(scripts, {
      registry,
      cast: castNames,
      castEntries,
      speakers: input.speakers,
      allowScript: config.allowScript === true,
      punctuation: check.punctuation as PunctuationConfig | undefined,
      sourceLanguage: Array.isArray(config.languages) && typeof config.languages[0] === "string" ? config.languages[0] : undefined,
      ...(variables ? { variables } : {}),
      // プラグインが書き込む変数およびデータファイルの set フラグ（変数名タイポ検査の書き込み済み変数集合に含める）
      writtenVariables: pluginWrittenVariables(plugins, input.data),
      // シナリオ外から参照されるジャンプ先（entry, 回想, プラグインデータの遷移先）および commandDefaults で参照されるマクロ名
      references: [...configTargets(config), ...[...promised.values()].flat()],
      usedMacros: config.commandDefaults && typeof config.commandDefaults === "object" ? Object.keys(config.commandDefaults) : [],
      ...(check.variables === "declared" ? { variableCheck: "declared" as const } : {}),
      // 章タイトル画面の引数不足および章未登録シナリオの検証用
      chapters: config.chapters,
      // 未使用でも警告しない話者リスト（後続エピソード登場予定のキャラクターなど）
      unusedSpeakers: unusedSpeakersConfig(check.unusedSpeakers),
    }, cache),
  );
  // 設定ファイルの開始シナリオ（entry 等）が本番ビルドから除外されるドラフトファイルを指していないか検証する
  out.push(...checkDraftStarts(config, scripts));
  out.push(...checkCommandDefaults(config.commandDefaults, input.baseRegistry ?? registry, castNames, projectMacros(scripts)));
  out.push(...checkExtra(config.extra, scripts, registry, config.chapters as ChapterInfo[] | undefined, pluginDataCg(plugins, input.data)));
  out.push(...checkChapters(config.chapters, scripts.keys()));
  // 立ち絵自動配置（autoLayout）のスキーマおよび未定義立ち位置名の検証
  out.push(...checkAutoLayout(config.autoLayout, input.cast));
  // エンディング設定・コマンド指定（ending= 種別、旧記法、endingKinds、回避指定、実績の endings、式の endings()）の検証
  out.push(...checkEndings({ scripts, registry, endingKinds: config.endingKinds, format: config.format, playtest: config.playtest, extra: config.extra }));
  out.push(...checkAfterLoad(config.afterLoad));
  // UI 設定（ui）のスキーマ、色調プリセット、NVL スタイル、アイテム定義の検証
  out.push(...checkUi(ui), ...checkTones(scripts, ui), ...checkNvlStyles(scripts, ui), ...checkItems(config.items, scripts));
  // プロジェクト CSS（ui.css: ファイル欠落、構文エラー、url() のリンク切れおよびプロジェクト外参照）の検証
  if (input.projectFiles) out.push(...checkUiCss(ui, input.projectFiles));
  // カスタム画面テンプレート（ファイル欠落、未知の画面・パーツ・属性値、必須 data-role 欠落、危険構文、旧版構造、プラグイン screens.* による上書き）の検証
  const files = input.projectFiles;
  if (input.screenTemplates && files && ui && typeof ui === "object") {
    const preset = (ui as { system?: { preset?: unknown } }).system?.preset;
    out.push(
      ...checkScreenTemplates({
        templates: (ui as { templates?: unknown }).templates,
        rules: input.screenTemplates.rules,
        read: (file) => files.text(file),
        ...(input.screenTemplates.plugins ? { plugins: input.screenTemplates.plugins } : {}),
        ...(typeof preset === "string" ? { preset } : {}),
      }),
    );
  }
  // プロジェクト固有の演出ルール（check.rules）とシーンメタデータ（scenes）の検証
  out.push(...checkProjectRules({ rules: check.rules, scenes: config.scenes, scripts, registry, cast: castEntries, ...(extra ? { extra } : {}) }));
  out.push(...checkSeverityConfig(check.severity), ...checkUnusedSpeakersConfig(check.unusedSpeakers, input.speakers));
  // サウンド演出チェック（長時間の無音区間、空振りの停止コマンド、ファイルまたぎのループ音。check.sound）
  out.push(...checkSound({ scripts, registry, config: check.sound, ...soundStarts(config), promised, candidates: targetCandidates(scripts, { registry, ...(variables ? { variables } : {}) }) }));
  // 拡張パックを含む多言語翻訳およびボイス番号ロックの検証
  const packs = parsePacks(input.packs ?? [], input.speakers);
  out.push(...checkLanguages(input, scripts, packs));
  out.push(...voiceLockDiagnostics(input, scripts, packs));
  if (input.readFont) out.push(...checkVerticalFont(ui, [...input.files.values()].map((f) => f.text), input.readFont));
  const assets = input.assets;
  if (assets) {
    out.push(
      ...missingAssets({
        scripts,
        registry,
        cast: input.cast,
        castFile,
        extra,
        items: config.items,
        ui,
        exists: assets.exists,
        ...(assets.files ? { files: assets.files } : {}),
        ...(assets.actual ? { actual: assets.actual } : {}),
        ...(assets.head ? { head: assets.head } : {}),
        ...(assets.svgText ? { svgText: assets.svgText } : {}),
      }),
    );
  }
  // 各プラグインの check フックを実行する（例外発生時も中断せずプラグイン診断に変換し、呼び出し側のキャッシュ汚染を防ぐため config はクローンして渡す）
  out.push(
    ...runPluginChecks(plugins, {
      root: input.root,
      config: structuredClone(config) as Record<string, unknown>,
      scripts,
      text: (file) => input.files.get(file)?.text ?? "",
      cast: input.cast as Cast,
      speakers: input.speakers,
      registry,
      data: input.data,
      ...(input.dataText ? { dataText: input.dataText } : {}),
      dataFolder: input.dataFolder ?? "data",
      assetExists: assets ? assets.exists : () => true,
    }),
  );
  out.push(...(input.more ?? []));
  // UTF-8 でデコードできないシナリオ（Shift_JIS など）は bad-encoding のみに置き換え、文字化けしたテキスト由来の誤診断を抑制する
  let list: Diagnostic[] = out;
  if (input.encodings && input.encodings.size > 0) {
    list = [...out.filter((d) => !input.encodings!.has(d.file)), ...[...input.encodings].map(([file, encoding]) => encodingDiagnostic(file, encoding))];
  }
  if (input.adjust) list = input.adjust(list, syntax);
  // シナリオの // lim-ignore および check.severity を適用する（warning と info のみ抑制可能。対象のない不要な lim-ignore は info で通知する）
  let kept: Diagnostic[] = suppressDiagnostics(list, { scripts, severity: check.severity, reportUnused: true, externalCodes: new Set(["text-overflow"]) });
  // 設定ファイルに対する診断を 1 行目ではなく該当キーの実際の行番号へ解決する
  if (input.configText !== null) kept = placeConfigLines(kept, input.configText, "liminalia.json");
  if (input.castText !== null) kept = placeConfigLines(kept, input.castText, castFile);
  return kept;
}
