import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { check, defineSpec, parse, plainText, type Cast, type CommandSpec, type ExtraConfig, type Registry, type Statement } from "@liminalia/lang";
import { ignoredLines } from "./backport/lower.ts";
import { castEntry, collectCharaConfig, collectCharas, speakerName, type CharaDefs } from "./chara.ts";
import { compile } from "./compile.ts";
import { convertCompiled, normalizeStorage, type ConvertOptions, type ConvertResult, type Outcome, type TagProfile } from "./convert.ts";
import { formatSourceMap, sha256, type ImportSourceMap } from "./sourcemap.ts";
import type { BackportRule } from "./backport/inverse.ts";
import { buildMacros, collectCallKeys, findMacros, reachableMacros, UNSUPPORTED, type MacroSource } from "./macros.ts";
import type { RawCommand, ScenarioIR } from "./types.ts";
import { fileImageSize } from "@liminalia/project/asset-copy";
import { castFromTatieSettings, mergeCast } from "./tatie.ts";
import { inlineRubyPlain } from "./inline-ruby.ts";
import { lex } from "./lexer.ts";
import type { TagMapping } from "./mapping.ts";
import { resolveImportProfile } from "./profile.ts";
import { readWindowAssignments } from "./js-literal.ts";
import { realWithin } from "./safe-path.ts";

/**
 * TyranoScript プロジェクトを Liminalia の .lim 形式へインポートするモジュール。
 *
 * - `data/scenario` 配下の .ks を変換する（サブディレクトリは `"part1/chapter2.lim"` 形式。`system/` 配下、`_` 始まりの生成ファイル、
 *   `profile.skipFiles` の指定対象、および `skipFiles` からのみ参照されるサブディレクトリ内ファイルは除外。`scenarioFiles` 参照）
 * - 立ち絵定義（`[chara_new]` / `[chara_face]`）と `[chara_config]` は、変換対象外のファイル（`system/` 等）を含む全 .ks から収集し、
 *   `cast.json` の生成とシナリオ本文の変換に使用する（`_` 始まりの生成ファイルは除外）
 * - 立ち絵プラグイン `tatie` の設定（`data/others/plugin/tatie/settings.js`）が存在すれば解析して `cast.json` にマージする
 * - マクロ定義（`[macro]`）は、本文ファイル、`data/scenario/system/` 配下、`[plugin]` で読み込まれるプラグインの `init.ks` から収集して
 *   単一ファイル（`library`、既定は `macros.lim`）の `@define` に集約し、利用するシナリオの先頭に `@use` を挿入する
 * - `[plugin]` が読み込む JS ファイルは自動変換できないため、手動移行対象としてレポートに記載する
 * - インポート元からのファイル読み込みは、シンボリックリンク解決後の実体がインポート元ディレクトリ内にあるものに限定し、
 *   外部を指すパス（`[call storage=../../…]` や外部へのシンボリックリンク）は読み込まず手動対応項目として報告する
 * - 出力した .lim を再パースし、構文とコマンドパラメータの型チェックを実行する
 * - ページ単位の表示テキストと話者名が元の .ks と完全一致するか照合する
 * - 変換結果レポートを Markdown 形式で出力する
 *
 * タグ変換（標準マッピング表やプラグイン別マッピング）、`[iscript]` の置換ルール、プロジェクト固有データの出力処理は `profile` で注入する
 * （`lim import` は標準マッピング表と各プラグインの `"./import"` エクスポートを `combineImportProfiles` で合成して渡す）。
 */
export interface TyranoImportProfile {
  /** シナリオ変換から除外する .ks 一覧（`data/scenario` からの拡張子なし相対パス）。タイトル画面など、エンジンやプラグイン側で UI として実装するファイルを指定する。 */
  skipFiles?: readonly string[];
  /** .ks タグから .lim コマンドへの宣言的マッピング表。出力先コマンドの仕様は `ImportOptions.registry` から参照する。 */
  mappings?: readonly TagMapping[];
  /** 宣言的マッピング表では表現できないカスタムタグ変換関数のマップ（タグ名 → 変換関数）。`mappings` より優先される。 */
  tags?: TagProfile;
  /**
   * Liminalia ではサポートしない .ks タグとその理由のマップ（タグ名 → 理由）。
   * 汎用コマンド形式では出力せず、`TODO` コメントと理由付きのエラー診断を生成する（リファレンスにも記載される）。
   */
  unsupportedTags?: Readonly<Record<string, string>>;
  /** このプロファイル（`tags` 等）で代替実装を提供する TyranoScript プラグイン名一覧（`[plugin name=…]`）。JS を含んでいても未対応プラグインとして報告しない。 */
  plugins?: readonly string[];
  /** `[iscript]` / `[eval]` の JS コードを対応コマンド行へ変換するフック。変換後の .lim 行配列を返し、対象外なら null を返す。 */
  scriptProfile?: (code: string) => string[] | null;
  /** `scriptProfile` と同様の JS 変換ルール配列（`scriptProfile` が null を返した後に先頭から順に試行する）。 */
  scriptRules?: readonly ((code: string) => string[] | null)[];
  /** インポート完了後にプロジェクト固有データを出力するフック。返された `cast` は `cast.json` にマージされる（同名エントリは `[chara_new]` 由来より優先）。 */
  afterImport?(ctx: AfterImportContext): Promise<AfterImportResult | void> | AfterImportResult | void;
  /**
   * Studio の立ち絵位置調整画面などで `cast.json` を保存した際、インポート元の設定ファイルへも変更を書き戻すフック（再インポート時の先祖返り防止用）。
   * 更新したファイルパス一覧を返す。未指定かつインポート元に `tatie` の設定ファイルが存在する場合は `writeTatieSettings` で書き戻す。
   */
  writeCast?(ctx: WriteCastContext): Promise<string[] | void> | string[] | void;
  /**
   * 書き戻し（`lim backport`）時に .lim のコマンド行を .ks タグへ戻すカスタム逆変換ルール（コマンド名 → 変換関数）。
   * 通常のコマンドは `mappings` と既存タグのテンプレートから探索できるため不要。`tags` 関数で実装した複雑な変換など探索だけでは戻せないコマンドに指定する。
   */
  backport?: Readonly<Record<string, BackportRule>>;
}

export interface WriteCastContext {
  /** インポート元の TyranoScript プロジェクトディレクトリ。 */
  source: string;
  /** 保存されたキャスト定義（`cast.json` の `cast` フィールド）。 */
  cast: Cast;
  /** 書き戻し対象ファイルの更新前バックアップ保存先ディレクトリ（`.liminalia/backups`）。`writeTatieSettings` にそのまま渡せる。 */
  backupDir: string;
}

export interface AfterImportContext {
  /** インポート元の TyranoScript プロジェクトディレクトリ。 */
  source: string;
  scenarioOut: string;
  dataOut: string;
  speakers: ReadonlySet<string>;
  /** シナリオ内の立ち絵コマンドで参照されたキャラクター ID の集合。 */
  castNames: ReadonlySet<string>;
}

export interface AfterImportResult {
  cast?: Record<string, unknown>;
  /** インポートレポートに追記するメッセージ行。 */
  notes?: string[];
}

export interface ImportOptions {
  source: string;
  /** インポート対象の .ks ディレクトリ。省略時は `source` 配下の `data/scenario`（`lim backport` の検証用再インポートで出力先ディレクトリを指定する際などに使用）。 */
  scenarioDir?: string;
  scenarioOut: string;
  dataOut: string;
  castOut: string;
  reportOut: string;
  /** 出力後の構文・型チェックに使用するコマンドレジストリ（標準コマンド＋プラグインコマンド）。 */
  registry: Registry;
  profile?: TyranoImportProfile;
  /** マクロの `@define` を集約するライブラリファイル名（拡張子なし）。既定値は `"macros"`（同名の `macros.ks` が存在する場合は `"tyrano_macros"`）。 */
  library?: string;
  /** ソースマップ（出力された .lim 各行と元 .ks の対応表、`lim backport` 用）の出力先パス。省略時は書き出さない。 */
  sourceMapOut?: string;
  /**
   * プロジェクトのおまけ設定（`liminalia.json` の `extra`）。`extra.cg` に登録された画像を `[bg]` 等で表示した直後の `[tb_cg]` は、
   * Liminalia では表示時に自動解放されるため冗長な `@cg-unlock` を出力しない。
   */
  extra?: ExtraConfig | undefined;
}

export interface ImportReport {
  files: number;
  totals: Record<Outcome, number>;
  genericTags: Map<string, number>;
  manual: string[];
  syntaxErrors: string[];
  checkErrors: string[];
  fidelity: { file: string; pages: number; mismatch: string | null }[];
  skipped: string[];
  /** マクロを集約したファイル名（`@define` が1つもなければ null）および変換したマクロ総数。 */
  library: string | null;
  macros: number;
  /** サポート対象外タグの出現件数マップ（タグ名 → 件数）。理由は `UNSUPPORTED` および診断メッセージを参照。 */
  unsupported: Map<string, number>;
  /** 未対応タグ、手動対応項目、構文エラー、型チェックエラーがすべて 0 件で、かつ全ページの本文照合が一致したかどうか。 */
  ok: boolean;
  markdown: string;
  /** 生成されたインポートソースマップ。 */
  sourceMap: ImportSourceMap;
}

/**
 * インポートの前処理（対象 .ks の列挙、立ち絵定義・設定の収集、マクロ変換、`ConvertOptions` の構築）を行う。
 * `importTyrano` 本体のほか、`lim backport` が単一タグを同じ設定で再変換する際にも使用する。
 */
export function prepareImport(o: Pick<ImportOptions, "source" | "scenarioDir" | "registry" | "profile" | "library">) {
  return prepareSources(o, new Map());
}

function prepareSources(o: Parameters<typeof prepareImport>[0], parsed: Map<string, ScenarioIR>) {
  const scenarioDir = o.scenarioDir ?? join(o.source, "data/scenario");
  if (!existsSync(scenarioDir)) throw new Error(`${scenarioDir} がありません（TyranoScript のプロジェクトではありません）`);
  // 読み込みを許可するのはインポート元ディレクトリ（および検証用再インポートで指定された scenarioDir）配下の実体ファイルのみ
  const guard = sourceGuard([o.source, ...(o.scenarioDir ? [o.scenarioDir] : [])], o.source);
  // 入力の読み取りと字句解析は 1 ファイル 1 回。立ち絵・参照・マクロ・本文の
  // 収集に同じ列を使い、複数のパスで異なる時点の原稿を混ぜない。
  const texts = new Map<string, string>();
  for (const file of listKs(scenarioDir)) {
    const path = join(scenarioDir, file);
    if (!guard.ok(path)) continue;
    const source = readFileSync(path, "utf8");
    texts.set(file, source);
    parsed.set(file, compile(source, file));
  }
  const { files, skipped } = classifyFiles([...texts.keys()].filter((f) => !f.startsWith("system/")), new Set(o.profile?.skipFiles ?? []), (f) => parsed.get(f)!.commands);
  const sources = new Map(files.map((f) => [f, texts.get(f)!]));

  // 立ち絵定義と [chara_config] は全 .ks から収集する。[chara_config] は本文変換対象外の初期化ファイル（first.ks を最優先）の設定を全ファイルの初期値とする
  // （本文変換対象ファイル内の [chara_config] は、そのファイル内の出現位置から順次反映される）
  const everyKs = [...texts].map(([file, source]) => ({ file, source, commands: parsed.get(file)!.commands }));
  const { defs: charas, notes: charaNotes } = collectCharas(everyKs);
  const setup = everyKs.filter(({ file }) => file === "first.ks" || !sources.has(file)).sort((a, b) => Number(b.file === "first.ks") - Number(a.file === "first.ks"));
  const { config: charaConfig, notes: configNotes } = collectCharaConfig(setup);
  const tatie = readTatieSettings(o.source);
  const naturalSize = (image: string) => {
    const file = join(o.source, "data/fgimage", image);
    return existsSync(file) && guard.ok(file) ? fileImageSize(file) : null;
  };
  /** `[chara_new]` 由来のキャスト定義に `tatie` の設定をマージする（同名キャラクターは `tatie` 側の立ち絵セット・差分を優先）。 */
  const buildCast = (extra: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map(), notes?: string[]): Cast => {
    const fromCharas: Cast = {};
    for (const [name, def] of charas.charas) fromCharas[name] = castEntry(def, extra.get(name), naturalSize, (n) => notes?.push(n));
    return mergeCast(fromCharas, tatie.cast);
  };
  const knownCast = buildCast();

  // マクロ定義を含む補助ファイル（system/ 配下、および [plugin] / [call] で参照されるプラグインの .ks）を収集する
  const discovered = discoverMacroFiles(scenarioDir, join(o.source, "data/scenario"), [...files, ...skipped], guard.ok, parsed, texts);
  const skipCalls = new Set([...discovered.files.keys()]);

  // パス 1: 全話者名を収集する（地の文の行頭が話者名と衝突する際のエスケープ判定に使用）
  const speakers = new Set<string>();
  for (const f of [...files, ...discovered.files.keys()]) {
    for (const c of parsed.get(f)!.commands) {
      const name = c.name === "chara_ptext" ? speakerName(c.pm.name?.trim() ?? "", charas) : "";
      if (name !== "") speakers.add(name);
    }
  }

  // 全マクロを @define に変換して1ファイルへ集約する。TyranoScript の実行順に合わせ、先に読み込まれる system/ やプラグイン定義を優先する
  const library = o.library ?? (files.includes("macros.ks") ? "tyrano_macros" : "macros");
  const baseOptions: ConvertOptions = { speakers, charas, charaConfig, cast: knownCast, skipCalls, registry: o.registry };
  if (o.profile) {
    const resolved = resolveImportProfile(o.profile, o.registry);
    baseOptions.profile = resolved.tags;
    baseOptions.scriptProfile = resolved.scriptProfile;
  }
  const irs = new Map([...discovered.files.keys(), ...skipped, ...files].map((f) => [f, parsed.get(f)!]));
  const allMacros: MacroSource[] = [...irs].flatMap(([f, ir]) => findMacros(ir, f));
  const { used: macroSources, unused: unusedMacros } = reachableMacros(allMacros, files.map((f) => irs.get(f)!));
  const callKeys = new Map<string, Set<string>>();
  const macroNames = new Set(macroSources.map((m) => m.name));
  for (const ir of irs.values()) collectCallKeys(ir, macroNames, callKeys);
  const macros = buildMacros(macroSources, baseOptions, callKeys, { file: library, target: (f) => (sources.has(f) ? limName(f) : null) });
  /** 各シナリオ本文ファイルを変換する際の共通オプション。 */
  const convertOptions: ConvertOptions = { ...baseOptions, macros: macros.signatures };
  return { scenarioDir, files, skipped, sources, charas, charaNotes, configNotes, tatie, buildCast, discovered, speakers, library, macros, unusedMacros, convertOptions, outside: guard.outside };
}

/**
 * インポート元ファイルのパス安全性を検証するガードを生成する。`ok(path)` はシンボリックリンク解決後の実体が
 * `roots` のいずれかの配下に存在する場合のみ true を返し（存在しないファイルは false）、範囲外を指すパスは `outside` に（`base` からの相対パスで）記録する。
 */
function sourceGuard(roots: readonly string[], base: string) {
  const outside: string[] = [];
  const ok = (path: string): boolean => {
    if (realWithin(roots, path)) return true;
    if (!existsSync(path)) return false;
    const rel = relative(base, path).split(sep).join("/");
    if (!outside.includes(rel)) outside.push(rel);
    return false;
  };
  return { ok, outside };
}

export async function importTyrano(o: ImportOptions): Promise<ImportReport> {
  const parsed = new Map<string, ScenarioIR>();
  const { files, skipped, sources, charas, charaNotes, configNotes, tatie, buildCast, discovered, speakers, library, macros, unusedMacros, convertOptions, outside } = prepareSources(o, parsed);
  const sizeNotes: string[] = [];

  mkdirSync(o.scenarioOut, { recursive: true });
  mkdirSync(o.dataOut, { recursive: true });
  // 前回のインポートで出力されたファイルのうち、今回スキップ対象となった .lim が残っていれば削除する
  for (const f of skipped) rmSync(join(o.scenarioOut, `${limName(f)}.lim`), { force: true });

  const totals: Record<Outcome, number> = { mapped: 0, dropped: 0, generic: 0, manual: 0 };
  const genericTags = new Map<string, number>();
  const unsupported = new Map<string, number>();
  const diagnosticsByCode = new Map<string, number>();
  const manual: string[] = [];
  const fidelity: ImportReport["fidelity"] = [];
  const syntaxErrors: string[] = [];
  const checkErrors: string[] = [];
  const castNames = new Set<string>();
  /** `storage` 属性で直接画像パスが指定された立ち絵差分（キャラクター ID → 差分名 → 画像パス）。 */
  const castVariants = new Map<string, Map<string, string>>();
  const variantNotes: string[] = [];

  const tally = (stats: ConvertResult["stats"]) => {
    for (const [tag, outcomes] of Object.entries(stats.byTag)) {
      for (const [k, n] of Object.entries(outcomes) as [Outcome, number][]) {
        totals[k] += n;
        if (k === "generic") genericTags.set(tag, (genericTags.get(tag) ?? 0) + n);
        if (tag in UNSUPPORTED && (k === "dropped" || k === "manual")) unsupported.set(tag, (unsupported.get(tag) ?? 0) + n);
      }
    }
  };
  const record = (diagnostics: ConvertResult["diagnostics"]) => {
    for (const d of diagnostics) {
      diagnosticsByCode.set(d.code, (diagnosticsByCode.get(d.code) ?? 0) + 1);
      if (d.severity === "error") manual.push(`${d.file}:${d.line} [${d.code}] ${d.message}`);
    }
  };
  const compare = (file: string, expected: string[], actual: string[]) => {
    let mismatch: string | null = null;
    for (let i = 0; i < Math.max(expected.length, actual.length); i++) {
      if (expected[i] !== actual[i]) {
        mismatch = `${i + 1} ページ目\n    ks : ${JSON.stringify(expected[i])}\n    lim: ${JSON.stringify(actual[i])}`;
        break;
      }
    }
    fidelity.push({ file, pages: expected.length, mismatch });
  };
  /** 生成した .lim を再パースし、構文とコマンドパラメータの型をチェックする。 */
  const recheck = (name: string, text: string, defines: ReadonlyMap<string, CommandSpec>) => {
    const script = parse(text, name, { speakers });
    for (const d of script.diagnostics) syntaxErrors.push(`${name}.lim:${d.line} [${d.code}] ${d.message}`);
    for (const d of check(script, { registry: o.registry, defines })) {
      if (d.code === "unknown-command") continue; // 汎用形式で出力した未対応タグ（generic として集計済み）は unknown-command エラーから除外する
      if (d.severity === "error") checkErrors.push(`${name}.lim:${d.line} [${d.code}] ${d.message}`);
    }
    return script;
  };
  const mergeVariants = (variants: ConvertResult["variants"]) => {
    for (const [who, map] of variants) {
      const merged = castVariants.get(who) ?? new Map<string, string>();
      castVariants.set(who, merged);
      for (const [variant, image] of map) {
        const known = merged.get(variant);
        if (known !== undefined && known !== image) variantNotes.push(`${who} の表情 ${variant} に ${known} と ${image} の二つの画像が当たっています（${known} を使います）`);
        else merged.set(variant, image);
      }
    }
  };

  // マクロ集約ファイルの集計と書き出し
  tally(macros.stats);
  record(macros.diagnostics);
  for (const c of macros.cast) castNames.add(c);
  mergeVariants(macros.variants);
  const libraryPath = join(o.scenarioOut, `${library}.lim`);
  let librarySpecs = new Map<string, CommandSpec>();
  if (macros.defines.length > 0) {
    const text = [`// TyranoScript のマクロを取り込んだもの（lim import が書き出す）`, "", ...macros.defines.flatMap((d) => [...d.lines, ""])].join("\n");
    writeFileSync(libraryPath, text);
    const script = recheck(library, text, new Map());
    librarySpecs = new Map(script.body.flatMap((st) => (st.kind === "define" ? [[st.name, defineSpec(st)!] as const] : [])));
    compare(`${library}.lim（マクロ）`, macros.defines.flatMap((d) => pagesOf(d.source.ir.commands.slice(d.source.start + 1, d.source.end), charas)), limPages(script.body));
  } else {
    rmSync(libraryPath, { force: true });
  }

  // JS を伴うプラグインは自動変換できないため手動移行対象として報告する（プロファイル等で対応済みのプラグインは除く）
  const handled = new Set([...Object.keys(HANDLED_PLUGINS), ...(o.profile?.plugins ?? [])]);
  const pluginsWithJs = discovered.plugins.filter((p) => p.js.length > 0 && !handled.has(p.name));
  for (const p of pluginsWithJs) {
    const message = `プラグイン ${p.name} の JS（${p.js.join(", ")}）は取り込めません。同じ働きを Liminalia のプラグイン（@liminalia/sdk の命令の表と @liminalia/web の描画）で作ってください`;
    manual.push(`${p.file}:${p.line} [plugin-js] ${message}`);
    diagnosticsByCode.set("plugin-js", (diagnosticsByCode.get("plugin-js") ?? 0) + 1);
  }

  const sourceMap: ImportSourceMap = { version: 1, files: {} };
  // インポート元ディレクトリ外を指すため読み込まなかったファイルを報告する（立ち絵画像のサイズ取得は cast 構築時に走るため最後に集計）
  const reportOutside = () => {
    for (const rel of outside) {
      manual.push(`${rel} [outside-project] インポート元のプロジェクトの外を指すため、読み込みません（シンボリックリンクか ../ を含むパスです）`);
      diagnosticsByCode.set("outside-project", (diagnosticsByCode.get("outside-project") ?? 0) + 1);
    }
  };
  if (macros.defines.length > 0) sourceMap.files[`${library}.lim`] = { source: null, sourceHash: null, limHash: sha256(readFileSync(libraryPath, "utf8")), lines: [] };
  let droppedUnlocks = 0;
  for (const [f, src] of sources) {
    const name = limName(f);
    const ir = parsed.get(f)!;
    parsed.delete(f);
    const pages = pagesOf(ir.commands, charas);
    const result = convertCompiled(ir, src, f, convertOptions);
    // 画像表示時に自動解放される冗長な @cg-unlock 行を除外する（元の [tb_cg] はどの .lim 行にも対応しない .ks 行となる）
    const drop = ignoredLines(result.text, name, { registry: o.registry, speakers, extra: o.extra });
    if (drop.size > 0) {
      droppedUnlocks += drop.size;
      result.text = result.text.split("\n").filter((_, i) => !drop.has(i + 1)).join("\n");
      result.map = result.map.filter((_, i) => !drop.has(i + 1));
    }
    mkdirSync(dirname(join(o.scenarioOut, `${name}.lim`)), { recursive: true });
    writeFileSync(join(o.scenarioOut, `${name}.lim`), result.text);
    sourceMap.files[`${name}.lim`] = { source: f, sourceHash: sha256(src), limHash: sha256(result.text), lines: result.map };
    for (const c of result.cast) castNames.add(c);
    mergeVariants(result.variants);
    tally(result.stats);
    record(result.diagnostics);
    const script = recheck(name, result.text, result.uses.has(library) ? librarySpecs : new Map());
    // ページ単位の本文テキスト照合
    compare(f, pages, limPages(script.body));
  }

  const extra = (await o.profile?.afterImport?.({ source: o.source, scenarioOut: o.scenarioOut, dataOut: o.dataOut, speakers, castNames })) ?? {};
  const built = buildCast(castVariants, sizeNotes);
  const cast: Record<string, unknown> = {};
  for (const name of [...new Set([...Object.keys(built), ...castNames, ...Object.keys(extra.cast ?? {})])].sort()) {
    cast[name] = extra.cast?.[name] ?? built[name] ?? {};
  }
  mkdirSync(dirname(o.castOut), { recursive: true });
  writeFileSync(o.castOut, JSON.stringify({ speakers: [...speakers].sort(), cast }, null, 2) + "\n");
  reportOutside();

  // ---- レポート生成 ----
  const all = Object.values(totals).reduce((a, b) => a + b, 0) || 1;
  const pct = (n: number) => `${((n / all) * 100).toFixed(2)}%`;
  const okFiles = fidelity.filter((x) => x.mismatch === null);
  const lines: string[] = [];
  lines.push(`# インポートの報告（${files.length} ファイル）`, "");
  lines.push(`| 結果 | 件数 | 割合 |`, `|---|---:|---:|`);
  for (const k of ["mapped", "dropped", "generic", "manual"] as Outcome[]) lines.push(`| ${k} | ${totals[k]} | ${pct(totals[k])} |`);
  lines.push("", `- 構文エラー（再読み込み）: ${syntaxErrors.length} 件`, `- コマンドのチェックエラー: ${checkErrors.length} 件`);
  lines.push(`- 本文の一致: ${okFiles.length} / ${fidelity.length} ファイル（${fidelity.reduce((a, x) => a + x.pages, 0)} ページ）`);
  lines.push(`- 変換しないファイル: ${skipped.join(" / ") || "なし"}`);
  lines.push(macros.defines.length > 0 ? `- マクロ: ${macros.defines.length} 個を ${library}.lim の @define にしました（使うファイルには @use ${library} を書いています）` : "- マクロ: @define にしたものはありません");
  if (unusedMacros.length > 0) {
    const names = [...new Set(unusedMacros.map((m) => m.name))];
    lines.push(`- 本文から呼ばれないマクロ ${names.length} 個は変換していません（${names.slice(0, 12).join("、")}${names.length > 12 ? " ほか" : ""}）`);
  }
  if (droppedUnlocks > 0) lines.push(`- 表示したときに解放される CG の [tb_cg] ${droppedUnlocks} 個は、@cg-unlock を書き出していません（@bg で出したときに解放されます）`);
  for (const note of extra.notes ?? []) lines.push(`- ${note}`);
  const charaReport = [...tatie.notes, ...charaNotes, ...configNotes, ...variantNotes, ...sizeNotes];
  if (charaReport.length > 0) {
    lines.push("", "## 立ち絵の定義と設定", "");
    for (const note of charaReport) lines.push(`- ${note}`);
  }
  lines.push("", "## 未対応のタグ（汎用の形で書き出したもの）", "");
  for (const [t, n] of [...genericTags].sort((a, b) => b[1] - a[1])) lines.push(`- ${t}: ${n}`);
  if (unsupported.size > 0) {
    lines.push("", "## このエンジンでは扱わないタグ", "");
    for (const [t, n] of [...unsupported].sort((a, b) => b[1] - a[1])) lines.push(`- ${t}: ${n}（${UNSUPPORTED[t]!.manual ? "手作業" : "書き出さない"}）${UNSUPPORTED[t]!.reason}`);
  }
  lines.push("", "## 診断の内訳", "");
  for (const [c, n] of [...diagnosticsByCode].sort((a, b) => b[1] - a[1])) lines.push(`- ${c}: ${n}`);
  lines.push("", "## 手作業が必要な箇所", "");
  for (const m of manual) lines.push(`- ${m}`);
  for (const [title, list] of [["構文エラー", syntaxErrors], ["コマンドのチェックエラー", checkErrors]] as const) {
    if (list.length === 0) continue;
    lines.push("", `## ${title}`, "");
    for (const e of list) lines.push(`- ${e}`);
  }
  const mismatches = fidelity.filter((x) => x.mismatch !== null);
  if (mismatches.length > 0) {
    lines.push("", "## 本文の不一致（各ファイル最初の一件）", "");
    for (const m of mismatches) lines.push(`- ${m.file}: ${m.mismatch}`);
  }
  const markdown = lines.join("\n") + "\n";
  mkdirSync(dirname(o.reportOut), { recursive: true });
  writeFileSync(o.reportOut, markdown);
  if (o.sourceMapOut) {
    mkdirSync(dirname(o.sourceMapOut), { recursive: true });
    writeFileSync(o.sourceMapOut, formatSourceMap(sourceMap));
  }

  return {
    files: files.length,
    totals,
    genericTags,
    manual,
    syntaxErrors,
    checkErrors,
    fidelity,
    skipped,
    library: macros.defines.length > 0 ? library : null,
    macros: macros.defines.length,
    unsupported,
    ok:
      totals.generic === 0 &&
      totals.manual === 0 &&
      syntaxErrors.length === 0 &&
      checkErrors.length === 0 &&
      mismatches.length === 0 &&
      pluginsWithJs.length === 0 &&
      outside.length === 0,
    markdown,
    sourceMap,
  };
}

/** インポート処理側で代替対応済みの TyranoScript プラグイン一覧（JS を含んでいても手動対応エラーにしない）。 */
const HANDLED_PLUGINS: Record<string, string> = {
  tatie: "立ち絵の設定（settings.js）は cast.json に取り込む",
  auto_ruby: "本文の ｜対象《ルビ》 はルビに変換する",
  tb_filter: "TyranoBuilder のフィルタのタグ（tb_filter_* / tb_free_filter）は標準の @filter / @filter-off に変換する",
};

/**
 * 本文としては変換しないがマクロ収集のために読み込む .ks ファイル（`data/scenario` からのパス → 内容）を探索する。
 * `data/scenario/system/` 配下の .ks と、そこや本文から `[plugin]` / `[call]` で参照されるファイル（プラグインの `init.ks` 等）を対象とし、
 * あわせて `[plugin]` で読み込まれるプラグイン内の JS ファイル有無も調査する。
 */
function discoverMacroFiles(scenarioDir: string, sourceScenarioDir: string, converted: readonly string[], readable: (path: string) => boolean, parsed: Map<string, ScenarioIR>, texts: ReadonlyMap<string, string>) {
  const included = new Set(converted);
  const files = new Map<string, string>();
  const plugins: { name: string; file: string; line: number; js: string[] }[] = [];
  const queue: string[] = [];
  const add = (rel: string) => {
    if (included.has(rel) || files.has(rel)) return;
    // ../ で data/scenario の外（プラグインの init.ks など）を参照する場合はインポート元の data/scenario を基準に解決する
    const path = join(rel.startsWith("../") ? sourceScenarioDir : scenarioDir, rel);
    if (!existsSync(path) || !statSync(path).isFile() || !readable(path)) return;
    const source = texts.get(rel) ?? readFileSync(path, "utf8");
    files.set(rel, source);
    if (!parsed.has(rel)) parsed.set(rel, compile(source, rel));
    queue.push(rel);
  };
  const systemDir = join(scenarioDir, "system");
  if (existsSync(systemDir)) for (const f of readdirSync(systemDir).sort()) if (f.endsWith(".ks") && !f.startsWith("_")) add(`system/${f}`);
  const scan = (rel: string) => {
    for (const c of parsed.get(rel)!.commands) {
      if (c.name === "plugin" && c.pm.name) {
        const dir = join(sourceScenarioDir, "../others/plugin", c.pm.name);
        const js = existsSync(dir) && readable(dir) ? readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".js")).map((f) => f.split(sep).join("/")).sort() : [];
        if (!plugins.some((p) => p.name === c.pm.name)) plugins.push({ name: c.pm.name, file: rel, line: c.line, js });
        add(normalizeStorage(`../others/plugin/${c.pm.name}/${c.pm.storage || "init.ks"}`));
      }
      if (c.name === "call" && c.pm.storage) add(normalizeStorage(c.pm.storage));
    }
  };
  for (const f of converted) scan(f);
  for (const rel of queue) scan(rel);
  return { files, plugins };
}

/** TyranoScript の `Config.tjs` からプロジェクト基本情報（タイトル、ID、画面解像度）を読み取る。 */
export function readTyranoConfig(source: string): { title: string; id: string; width: number; height: number } {
  const config = new Map<string, string>();
  const file = join(source, "data/system/Config.tjs");
  if (existsSync(file) && realWithin([source], file)) {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const m = /^;\s*([\w.]+)\s*=\s*(.*?)\s*(?:\/\/.*)?$/.exec(line.trim());
      if (m) config.set(m[1]!, m[2]!.replace(/"/g, ""));
    }
  }
  const id = config.get("projectID") || basename(source);
  return { title: config.get("System.title") || id, id, width: Number(config.get("scWidth") || 1280), height: Number(config.get("scHeight") || 720) };
}

// ---- 補助設定の読み込み・対象ファイル列挙・ページ抽出 ----

/**
 * 立ち絵プラグイン `tatie` の設定ファイル（`data/others/plugin/tatie/settings.js`）を読み取る。
 * `settings.js` は `window.TYRANO_TATIE_SETTINGS = {…}` の代入ファイルであるため、コードを実行せず右辺のオブジェクトリテラルを静的に解析する
 * （`readWindowAssignments` を使用。関数呼び出しなど非リテラル表現が含まれる場合は解析失敗として報告）。ファイルがなければ空の `cast` を返す。
 */
export function readTatieSettings(source: string): { cast: Cast; notes: string[] } {
  const file = join(source, "data/others/plugin/tatie/settings.js");
  if (!existsSync(file)) return { cast: {}, notes: [] };
  if (!realWithin([source], file)) return { cast: {}, notes: ["tatie の設定（settings.js）はインポート元のプロジェクトの外を指すため、読み込みません"] };
  let assigned: Map<string, unknown>;
  try {
    assigned = readWindowAssignments(readFileSync(file, "utf8"));
  } catch (e) {
    return { cast: {}, notes: [`tatie の設定を読めません（${(e as Error).message}）`] };
  }
  const cast = castFromTatieSettings(assigned.get("TYRANO_TATIE_SETTINGS"));
  return { cast, notes: [`tatie の設定から ${Object.keys(cast).length} 人のキャラクターを読み込みました`] };
}

/** `data/scenario` からの .ks 相対パスを、拡張子を除いた .lim シナリオ名（例: `"part1/chapter2"`）に変換する。 */
export function limName(ks: string): string {
  return ks.replace(/\.ks$/, "");
}

/**
 * シナリオ本文としてインポートする .ks（`files`）と除外する .ks（`skipped`）を分類する（いずれも `data/scenario` からのソート済み相対パス）。
 * サブディレクトリ内の .ks（`"part1/chapter2.ks"` 等）も対象に含めるが、以下は除外する:
 * - `system/` 配下（エンジン設定やマクロ定義。マクロは別途収集）および `_` で始まる自動生成ファイル
 * - `skip` に指定されたファイル（拡張子なし相対パス）は `skipped` に分類
 * - サブディレクトリ内の .ks のうち、`skipped` 内のファイルからのみ `[call]` / `[jump]` されるファイル（システム UI 専用サブルーチン等）も連鎖的に `skipped` に分類
 */
export function scenarioFiles(scenarioDir: string, skip: ReadonlySet<string>, readable: (file: string) => boolean): { files: string[]; skipped: string[] } {
  const all = listKs(scenarioDir).filter((f) => !f.startsWith("system/") && readable(f));
  return classifyFiles(all, skip, (f) => lex(readFileSync(join(scenarioDir, f), "utf8"), f).commands);
}

function classifyFiles(all: string[], skip: ReadonlySet<string>, commands: (file: string) => readonly RawCommand[]) {
  const skipped = new Set(all.filter((f) => skip.has(limName(f))));
  // サブディレクトリ内の各ファイルについて呼び出し元ファイルを収集する
  const sub = all.filter((f) => f.includes("/") && !skipped.has(f));
  if (sub.length > 0) {
    const callers = new Map<string, Set<string>>();
    for (const f of all) {
      for (const c of commands(f)) {
        if ((c.name !== "call" && c.name !== "jump") || !c.pm.storage) continue;
        const to = normalizeStorage(c.pm.storage);
        if (to === f) continue;
        if (!callers.has(to)) callers.set(to, new Set());
        callers.get(to)!.add(f);
      }
    }
    // skipped ファイルからのみ呼ばれ、通常の本文ファイルからは呼ばれないファイルを不動点に達するまで skipped に追加する
    for (let changed = true; changed; ) {
      changed = false;
      for (const f of sub) {
        const from = callers.get(f);
        if (skipped.has(f) || !from || from.size === 0) continue;
        if ([...from].every((c) => skipped.has(c))) {
          skipped.add(f);
          changed = true;
        }
      }
    }
  }
  return { files: all.filter((f) => !skipped.has(f)), skipped: all.filter((f) => skipped.has(f)) };
}

/** `data/scenario` 配下の .ks ファイル一覧をソート済み相対パスで返す（`_` 始まりの自動生成ファイルは除外）。 */
function listKs(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ks") && !basename(f).startsWith("_"))
    .map((f) => f.split(sep).join("/"))
    .sort();
}

/**
 * コマンド列から `[p]` 区切りのページ表示テキスト一覧を抽出する（ルビは親文字のみ、`[r]` は改行に変換）。
 * `[iscript]` / `[macro]` / `[html]` ブロック内および選択肢となる `[link]`〜`[endlink]` のテキストは除外する。
 * 話者名は名前欄の実際の表示名（`[chara_new]` 登録名なら `jname`）に解決して付与する。
 */
function pagesOf(commands: readonly RawCommand[], charas: CharaDefs): string[] {
  const pages: string[] = [];
  let buf = "";
  let speaker = "";
  let skipUntil: string | null = null;
  let inLink = false;
  const push = () => {
    const p = page(speaker, buf);
    if (p !== "") pages.push(p);
    buf = "";
  };
  for (const c of commands) {
    if (skipUntil !== null) {
      if (c.name === skipUntil) skipUntil = null;
      continue;
    }
    if (c.name === "iscript") skipUntil = "endscript";
    else if (c.name === "macro") skipUntil = "endmacro";
    else if (c.name === "html") skipUntil = "endhtml";
    else if (c.name === "link") inLink = true;
    else if (c.name === "endlink") inLink = false;
    else if (c.name === "chara_ptext") speaker = speakerName(c.pm.name?.trim() ?? "", charas);
    else if (c.name === "text") buf += inLink ? "" : inlineRubyPlain(c.val);
    else if (c.name === "r" || c.name === "lr") buf += "\n";
    else if (c.name === "p" || ((c.name === "tb_start_text" || c.name === "_tb_end_text" || c.name === "s") && buf !== "")) push();
  }
  if (buf !== "") push();
  return pages;
}

/** 行末の空白と改行を除去して比較用ページ文字列に整形する（選択肢直前の改行など .lim に残らない末尾空白を吸収するため）。 */
function page(speaker: string, text: string): string {
  const t = text.replace(/[ \t\n]+$/, "");
  return t === "" ? "" : (speaker && /^[「『（("“]/.test(t) ? `${speaker}:` : "") + t;
}

function limPages(body: Statement[]): string[] {
  const pages: string[] = [];
  const add = (prefix: string, text: string) => {
    const t = text.replace(/[ \t\n]+$/, "");
    if (t !== "") pages.push(prefix + t);
  };
  const visit = (statements: Statement[]) => {
    for (const s of statements) {
      if (s.kind === "say") add(`${s.speaker}:`, plainText(s.content));
      else if (s.kind === "prose") add("", plainText(s.content));
      else if (s.kind === "if") for (const b of s.branches) visit(b.body);
      else if (s.kind === "define") visit(s.body);
    }
  };
  visit(body);
  return pages;
}
