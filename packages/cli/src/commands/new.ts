import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { containedFile } from "@liminalia/project/contained-path";
import { withSchemaText } from "@liminalia/project/new-config";
import { schemaUrl } from "../schema-url.ts";
import { isPortrait, PLUGIN_API_VERSION, portraitSpriteScale, positionCenters, SCRIPT_FORMAT } from "@liminalia/lang";
import { chooseProjectId, CONFIG_FILE, type ProjectConfig, type ProjectIdGuess } from "@liminalia/project";
import { engineMismatches } from "@liminalia/plugin-host";
import { stripTemplateOwner, templateSkips } from "../template-copy.ts";
import { syncAiGuide } from "./ai-guide.ts";

/** プロジェクトテンプレートの探索先ディレクトリ（配布パッケージでは cli 内の templates/、モノレポ開発時はリポジトリ直下の templates/）。 */
const TEMPLATE_ROOTS = [resolve(import.meta.dirname, "../../templates"), resolve(import.meta.dirname, "../../../../templates")];

/** プロジェクト ID に使用できる文字パターン（セーブデータの保存先、ビルド出力フォルダ名、アプリ識別子に使用される）。 */
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
/** BCP 47 形式の言語コードパターン（"en", "zh-Hans" など。Studio の翻訳画面と共通）。 */
const LANGUAGE_PATTERN = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

/** テンプレート展開時にリネームするファイル（npm パッケージ公開時に .gitignore が除外されるのを避けるため）。 */
const RENAME: Record<string, string> = { gitignore: ".gitignore" };
/** テンプレートからコピーしないディレクトリ・ファイル（ビルド出力、Studio 用メタデータ、Git 管理情報、依存パッケージなど。詳細は ../template-copy.ts 参照）。 */
const SKIP_TEMPLATE = new Set(["dist", ".liminalia", ".git", "node_modules", ".DS_Store"]);
/** カスタムテンプレート（--template）から作成したプロジェクトの初期バージョン。 */
const FIRST_VERSION = "1.0.0";

export interface NewOptions {
  title?: string;
  id?: string;
  /** 画面解像度（既定はテンプレートの 1280×720）。サンプル立ち絵の表示枠は画面サイズに合わせて再計算する。 */
  screen?: { width: number; height: number };
  /** NVL 形式（画面全体に文章を表示するサウンドノベル形式）で開始する。開始ラベルの先頭に @nvl on を挿入する。 */
  novel?: boolean;
  /** タイトル画面を表示するか（既定は true）。 */
  titleScreen?: boolean;
  /** サンプルシナリオ、素材、キャストを含めず、空のシナリオファイル 1 つだけの構成で作成する。 */
  blank?: boolean;
  /**
   * 制作言語（"en", "zh-Hans" など。既定は日本語）。
   * - blank 指定時に日本語以外なら、初期シナリオの本文・コメントを英語（地の文の字下げなし）にし、liminalia.json の languages にその言語を設定する。
   * - サンプル付きで "en" の場合は英語版サンプル（templates/default-en、素材は templates/default と共通）を使用し、languages を ["en"] にする。その他の言語では日本語サンプルのまま languages を省略する。
   * - 日本語以外の場合は CI ワークフローも英語版テンプレート（templates/ci/en）を使用する。
   */
  language?: string;
  /**
   * GitHub Actions 用の検証ワークフロー（templates/ci/liminalia-check.yml）を .github/workflows/ に配置する。
   * シナリオテスト（tests/*.limtest）は、サンプル付きならサンプル用テスト、blank なら最初から最後まで通す最小テストを配置する。
   */
  ci?: boolean;
  /** ターミナルから Claude Code / Codex を直接使う場合の薄い AI ガイド（AGENTS.md）を作成する。 */
  ai?: boolean;
  /**
   * 組み込みテンプレートの代わりにコピー元とするカスタムテンプレートのディレクトリ（liminalia.json を含むプロジェクトフォルダ）。
   * - id と title を差し替え、version を 1.0.0 に初期化する。
   * - テンプレート作者固有の識別子や送信先設定（../template-copy.ts の TEMPLATE_OWNER_SETTINGS: バンドル ID、Steam / itch 設定、クラッシュレポート・統計・フィードバック送信先、自動更新、署名、ストア情報、作者名）は除外して通知する。
   * - .gitignore 対象ファイル、ビルド出力先（paths.out）、署名鍵ファイルはコピーしない。
   * - その他の設定やシナリオフォーマットバージョン（format）はそのまま引き継ぐ。engines.liminalia または format が現在のエンジンと非互換の場合は警告を表示して作成を続行する。blank とは併用不可。
   */
  template?: string;
  /**
   * 作成完了後の案内メッセージ内のコマンド例に付与する --lang 指定値。
   * 端末のロケールと異なる --lang が指定された場合に引き継ぎ、省略時は付与しない。
   */
  suggestLang?: string;
  /** サイトの配布用プロジェクトなど、作成後の操作案内が不要な場合。 */
  quiet?: boolean;
}

/** CI ワークフローのテンプレートファイル名（lim new --ci で .github/workflows/ にコピーする）。 */
export const CI_WORKFLOW = "liminalia-check.yml";

/** CI ワークフローテンプレートのパスを解決する（日本語以外は英語版 templates/ci/en を優先）。 */
export function ciTemplate(file: string, language?: string): string {
  const folders = language !== undefined && language !== "ja" ? [join("ci", "en"), "ci"] : ["ci"];
  for (const folder of folders) {
    for (const root of TEMPLATE_ROOTS) {
      const path = join(root, folder, file);
      if (existsSync(path)) return path;
    }
  }
  throw new Error(`CI のひな形 ${file} が見つかりません`);
}

/**
 * 英語版サンプル（Waiting for Stars）のテンプレート名。
 * シナリオ、テスト、キャスト（キャラクター ID は Akari と Sou）、liminalia.json、素材案内のみを持ち、素材とアイコンは日本語版（templates/default）をコピーした上に上書きする。
 */
export const ENGLISH_SAMPLE = "default-en";

/** テンプレートの基準画面解像度（サンプル立ち絵の表示枠はこの解像度を基準に定義されている）。 */
const TEMPLATE_SCREEN = { width: 1280, height: 720 };
/** 縦長画面のプロジェクトにおけるサンプル背景画像のフォーカス位置（liminalia.json の ui.backgroundFocus）。 */
const TEMPLATE_PORTRAIT_FOCUS = { "*": "62% 50%" };
/** 空プロジェクトの初期シナリオ名（entry）と、空ディレクトリとして作成しておく標準素材フォルダ一覧。 */
const ENTRY = "start";
const ASSET_FOLDERS = ["backgrounds", "characters", "images", "bgm", "se", "voice", "video"];

export function templateDir(name: string): string {
  for (const root of TEMPLATE_ROOTS) {
    const dir = join(root, name);
    if (existsSync(join(dir, CONFIG_FILE))) return dir;
  }
  throw new Error(`ひな形 ${name} が見つかりません`);
}

/** --template で指定されたテンプレートディレクトリを検証して絶対パスを返す（liminalia.json が無ければエラーにする）。 */
function givenTemplate(dir: string): string {
  const src = resolve(dir);
  if (!existsSync(join(src, CONFIG_FILE))) throw new Error(`${dir} に ${CONFIG_FILE} がありません（ひな形には作品のフォルダを渡します）`);
  return src;
}

/**
 * カスタムテンプレートの engines.liminalia と format が現在のエンジンと互換性があるか検証し、非互換時の警告メッセージ配列を返す。
 * プロジェクト作成自体は中断しない（作成後のプロジェクトでも lim check が engine-version / newer-format を継続して警告する）。
 */
export function templateWarnings(src: string, english = false): string[] {
  let config: { format?: unknown; engines?: unknown };
  try {
    config = JSON.parse(readFileSync(join(src, CONFIG_FILE), "utf8")) as typeof config;
  } catch (e) {
    throw new Error(`ひな形の ${CONFIG_FILE} を読めません: ${e instanceof Error ? e.message : String(e)}`);
  }
  const out = engineMismatches(config).map((need) =>
    english
      ? `Warning: the template needs engine API version ${need}, but this engine provides version ${PLUGIN_API_VERSION}; the project may not work (update Liminalia)`
      : `注意: このテンプレートはエンジン API バージョン ${need} 向けのため、このエンジン（バージョン ${PLUGIN_API_VERSION}）では動かないことがあります（Liminalia を新しいバージョンに更新してください）`,
  );
  if (typeof config.format === "number" && config.format > SCRIPT_FORMAT) {
    out.push(
      english
        ? `Warning: the template's script format (format: ${config.format}) is newer than this engine's (${SCRIPT_FORMAT}) (update Liminalia)`
        : `注意: このテンプレートのシナリオフォーマットバージョン（format: ${config.format}）が、このエンジンの対応バージョン（${SCRIPT_FORMAT}）より新しくなっています（Liminalia を新しいバージョンに更新してください）`,
    );
  }
  return out;
}

/**
 * フォルダ名とタイトルからプロジェクト ID を生成する（@liminalia/project の chooseProjectId を使用し、Studio の新規作成と同様にかなをローマ字変換し漢字は除外する）。
 * いずれからも ID を生成できない場合は、他プロジェクトとセーブデータやビルド出力先が衝突するのを防ぐためエラーにして --id の明示を求める。
 */
export function projectIdFor(dir: string, title?: string, english = false): ProjectIdGuess {
  const folder = basename(resolve(dir));
  const guess = chooseProjectId([folder, title]);
  if (guess) return guess;
  const names = title !== undefined && title !== folder ? (english ? `the folder name "${folder}" or the title "${title}"` : `フォルダ名「${folder}」とタイトル「${title}」`) : english ? `the folder name "${folder}"` : `フォルダ名「${folder}」`;
  throw new Error(
    english
      ? `Can't make a project ID from ${names} (kanji can't be romanized). Give one with --id, using letters, digits, _ and - (it names the export folder and the save data)`
      : `${names}からはプロジェクト ID を作れません（漢字はローマ字にできません）。--id で英数字、_、- の ID を指定します（書き出したフォルダとセーブデータの名前になります）`,
  );
}

/**
 * lim new <フォルダ> [--title "…"] [--id …] [--size 幅x高さ] [--novel] [--no-title-screen] [--blank] [--lang en]
 * テンプレートを展開し、liminalia.json の id、title、画面サイズ、タイトル画面の有無、初期言語（blank 時）を設定する。
 * title の既定値はフォルダ名、id の既定値は projectIdFor でフォルダ名またはタイトルから自動生成する。
 * 出力先フォルダが既に存在し空でない場合はエラーにする。
 */
export function runNew(dir: string, o: NewOptions = {}): void {
  const dest = resolve(dir);
  const guess = o.id === undefined ? projectIdFor(dest, o.title, o.language === "en") : null;
  const id = o.id ?? guess!.id;
  if (!ID_PATTERN.test(id)) throw new Error(`id ${JSON.stringify(id)} は使えません（英数字、_、- を使い、英数字で始めます）。--id で指定してください`);
  const title = o.title ?? basename(dest);
  if (title.trim() === "") throw new Error("title が空です");
  const size = o.screen;
  if (size && !(Number.isInteger(size.width) && Number.isInteger(size.height) && size.width >= 320 && size.height >= 320 && size.width <= 7680 && size.height <= 7680)) {
    throw new Error(`画面サイズに指定できません: ${size.width}×${size.height}（320〜7680 の整数で指定してください）`);
  }
  if (o.language !== undefined && !LANGUAGE_PATTERN.test(o.language)) throw new Error(`言語コードとして使えません: ${o.language}（"en"、"zh-Hans" など）`);
  if (lstatSync(dest, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`作成先にシンボリックリンクは使えません: ${dir}`);
  if (existsSync(dest)) {
    if (!statSync(dest).isDirectory()) throw new Error(`${dir} はフォルダではありません`);
    if (readdirSync(dest).some((f) => f !== ".DS_Store")) throw new Error(`${dir} は空ではありません。新しいフォルダか空のフォルダを指定してください`);
  }

  if (o.template !== undefined && o.blank) throw new Error("--template と --blank は一緒に使えません");
  const src = o.template !== undefined ? givenTemplate(o.template) : templateDir("default");
  const own = o.template !== undefined;
  // 英語版サンプルは、日本語版サンプルの素材をコピーした上に英語のシナリオ、テスト、キャスト、設定ファイルを上書きする
  const englishSample = !own && !o.blank && o.language === "en";
  if (own) for (const line of templateWarnings(src, o.language === "en")) console.warn(line);
  // テンプレート内のビルド成果物（dist/）、.gitignore 対象ファイル、出力先（paths.out）、署名鍵ファイルはコピー対象から除外する
  const sourceConfig = join(src, CONFIG_FILE);
  if (!lstatSync(sourceConfig).isFile()) throw new Error(`ひな形の ${CONFIG_FILE} は通常のファイルである必要があります`);
  const initial = JSON.parse(readFileSync(sourceConfig, "utf8")) as ProjectConfig;
  if (o.novel && !o.blank) {
    if (typeof initial.entry !== "string" || !initial.entry) throw new Error(`${CONFIG_FILE} の entry が正しくありません`);
    containedFile(join(src, "scenario"), `${initial.entry}.lim`);
  }
  const skips = templateSkips(src, initial);
  const include = (f: string) => !relative(src, f).split(/[\\/]/).some((part) => SKIP_TEMPLATE.has(part)) && !skips.skip(f);
  const checkTree = (path: string): void => {
    if (!include(path)) return;
    const item = lstatSync(path);
    if (item.isDirectory()) {
      for (const name of readdirSync(path)) checkTree(join(path, name));
    } else if (!item.isFile()) {
      throw new Error(`ひな形に通常のファイルではない項目があります: ${path}`);
    }
  };
  checkTree(src);
  mkdirSync(dest, { recursive: true });
  cpSync(src, dest, { recursive: true, filter: include });
  if (englishSample) {
    for (const f of ["scenario", "tests", SAMPLE_ASSETS_NOTE]) rmSync(join(dest, f), { recursive: true, force: true });
    const en = templateDir(ENGLISH_SAMPLE);
    cpSync(en, dest, { recursive: true, filter: (f) => !relative(en, f).split(/[\\/]/).some((part) => SKIP_TEMPLATE.has(part)) });
  }
  // 除外されたファイルのみを含んでいたディレクトリ（署名鍵用の keys/ など）が空になった場合は削除する
  for (const skipped of skips.skipped) {
    for (let d = dirname(join(dest, skipped)); d.startsWith(dest + sep) && existsSync(d) && readdirSync(d).length === 0; d = dirname(d)) rmSync(d, { recursive: true });
  }
  for (const [from, to] of Object.entries(RENAME)) {
    if (existsSync(join(dest, from))) renameSync(join(dest, from), join(dest, to));
  }

  const configFile = join(dest, CONFIG_FILE);
  const config = JSON.parse(readFileSync(configFile, "utf8")) as ProjectConfig;
  const screen = o.screen ?? config.screen ?? TEMPLATE_SCREEN;
  // 日本語以外の空プロジェクトでは初期シナリオの本文とコメントを英語にする（翻訳テンプレートは英語のみ用意）
  if (o.blank) makeBlank(dest, title, o.novel === true, o.language !== undefined && o.language !== "ja", o.ci === true);
  else {
    if (o.novel) addNvl(containedFile(join(dest, "scenario"), `${config.entry}.lim`), config.entry);
    // 立ち絵の表示枠の基準解像度（カスタムテンプレートの場合はその liminalia.json の screen）
    const drawnFor = own ? (config.screen ?? TEMPLATE_SCREEN) : TEMPLATE_SCREEN;
    if (screen.width !== drawnFor.width || screen.height !== drawnFor.height) rescaleCast(join(dest, "cast.json"), screen, drawnFor);
  }
  // 組み込みサンプルの横長背景は中央トリミングだと構図の主対象が見切れるため、縦長画面では backgroundFocus を設定する
  const ui = !o.blank && !own && isPortrait(screen) ? { ui: { ...config.ui, backgroundFocus: TEMPLATE_PORTRAIT_FOCUS } } : {};
  // 原文の言語設定（日本語は省略時の既定値のため出力しない）
  const languages = o.blank && o.language && o.language !== "ja" ? { languages: [o.language] } : {};
  // 空プロジェクトにはサンプル用の既定パラメータ（commandDefaults）を引き継がない
  const base = o.blank ? { ...config, commandDefaults: undefined } : config;
  // カスタムテンプレートに含まれる作者固有の識別子や送信先設定（バンドル ID、ストア設定、各種エンドポイント、署名設定など）を除去する
  const removed = own ? stripTemplateOwner(base as Record<string, unknown>) : [];
  // カスタムテンプレートの場合は元の format 指定を維持する（未指定なら出力せず、後から lim migrate で現行フォーマットへ移行可能）
  const format = own ? (base.format !== undefined ? { format: base.format } : {}) : { format: SCRIPT_FORMAT };
  // カスタムテンプレートから作成する場合はバージョンを 1.0.0 にリセットする
  const version = own ? FIRST_VERSION : base.version;
  // 先頭に公式サイト上の JSON Schema URL（$schema）を配置し、エディタや AI アシスタントの補完を有効にする
  const head = { $schema: schemaUrl("liminalia"), id, title, ...(version !== undefined ? { version } : {}), ...format };
  writeFileSync(
    configFile,
    // format（シナリオフォーマットバージョン）を id、title、version の直後に配置するようキー順を整えて出力する
    `${JSON.stringify({ ...head, ...base, ...head, ...(o.blank ? { entry: ENTRY } : {}), titleScreen: o.titleScreen ?? config.titleScreen ?? true, screen, ...languages, ...ui }, null, 2)}\n`,
  );

  withSchema(join(dest, "cast.json"), schemaUrl("cast"));

  // GitHub Actions ワークフロー（構文チェック、フォーマット確認、到達チェック、シナリオテスト）を配置する
  if (o.ci) {
    mkdirSync(join(dest, ".github", "workflows"), { recursive: true });
    cpSync(ciTemplate(CI_WORKFLOW, o.language), join(dest, ".github", "workflows", CI_WORKFLOW));
  }
  if (o.ai) {
    syncAiGuide(dest, { ...(o.language !== undefined ? { language: o.language === "ja" || o.language.startsWith("ja-") ? "ja" : "en" } : {}) });
  }

  if (o.quiet) return;
  const where = relative(process.cwd(), dest) || ".";
  // 空白やシェルメタ文字を含むパスはコマンドラインにそのまま貼り付けられるようクォートする
  const shown = /[\s"'`$&|;<>()*?!#~{}[\]]/.test(where) ? JSON.stringify(where) : where;
  // 英語出力時は CLI メッセージ辞書（messages-en.ts）側で翻訳される
  const listSep = "、";
  console.log(`${shown} に「${title}」（id: ${id}）を作成しました`);
  if (guess && !guess.complete) console.log(`ID の ${id} は、名前のうちローマ字にできた部分だけから作りました（漢字は読めません）。書き出したフォルダとセーブデータの名前になります。変えるなら liminalia.json の id を書き換えます`);
  if (removed.length > 0) console.log(`ひな形の作者のものなので写さなかった設定: ${removed.join(listSep)}（書き出しや公開の前に、自分のものを liminalia.json に書きます）`);
  if (own && skips.skipped.length > 0) console.log(`テンプレートからコピーしなかったファイル（テンプレートの .gitignore、書き出し先、署名鍵）: ${skips.skipped.join(listSep)}`);
  if (own && config.version !== undefined && config.version !== FIRST_VERSION) console.log(`バージョンは ${FIRST_VERSION} から始めます（ひな形は ${config.version}）`);
  // 次に実行できるコマンドの案内（テストプレイ、Studio、構文チェック、ビルド）
  const at = o.suggestLang ? `${shown} --lang ${o.suggestLang}` : shown;
  console.log("");
  console.log(`  テストプレイ: lim dev ${at}`);
  console.log(`  Studio:       Liminalia Studio で「プロジェクトを開く」から ${shown} を開きます`);
  console.log(`  チェック:     lim check ${at}`);
  console.log(`  書き出し:     lim build ${shown} browser${o.suggestLang ? ` --lang ${o.suggestLang}` : ""}`);
  if (o.ci) console.log(`  CI:           .github/workflows/${CI_WORKFLOW} と tests/`);
  if (o.ai) console.log("  AI ガイド:    AGENTS.md（更新は lim ai-guide）");
}

/** JSON ファイルに "$schema" が未設定の場合、既存のキー順やインデントを保ったまま先頭の { の直後の行に挿入する。 */
export function withSchema(path: string, url: string): void {
  if (!existsSync(path)) return;
  const raw = readFileSync(path, "utf8");
  const next = withSchemaText(raw, url);
  if (next !== raw) writeFileSync(path, next);
}

/**
 * サンプル素材のライセンス・注意事項ファイル名（CC0 1.0 表記、AI 生成画像である旨、ストア申請時の注意など）。
 * プロジェクト直下に配置されるためビルド成果物には含まれない。空プロジェクト（blank）では配置しない。
 */
export const SAMPLE_ASSETS_NOTE = "素材について.txt";
/** 英語版サンプル（templates/default-en）におけるサンプル素材の注意事項ファイル名。 */
export const SAMPLE_ASSETS_NOTE_EN = "SAMPLE-ASSETS.txt";

/**
 * サンプルのシナリオ、素材、キャストを削除し、最小構成の初期シナリオファイル 1 つを作成する。
 * english 指定時はシナリオ本文とコメントを英語にし（地の文の字下げなし）、ci 指定時は最初から最後まで通す最小のシナリオテストを配置する。
 */
function makeBlank(dest: string, title: string, novel: boolean, english: boolean, ci: boolean): void {
  rmSync(join(dest, "scenario"), { recursive: true, force: true });
  rmSync(join(dest, "tests"), { recursive: true, force: true });
  if (ci) {
    mkdirSync(join(dest, "tests"), { recursive: true });
    const test = english
      ? ["// Script tests (lim test). See \"Script tests\" in https://liminalia.skyta.dev/en/docs/design/format/", "", "# Runs from New Game to the end", "expect end", "expect no-errors", ""]
      : ["// 台本のテスト（lim test が流す）。書き方は https://liminalia.skyta.dev/docs/design/format/ の「台本のテスト」。", "", "# はじめから終わりまで流れる", "expect end", "expect no-errors", ""];
    writeFileSync(join(dest, "tests", `${ENTRY}.limtest`), test.join("\n"));
  }
  rmSync(join(dest, "assets"), { recursive: true, force: true });
  rmSync(join(dest, SAMPLE_ASSETS_NOTE), { force: true });
  for (const f of ASSET_FOLDERS) mkdirSync(join(dest, "assets", f), { recursive: true });
  mkdirSync(join(dest, "scenario"), { recursive: true });
  const lines = [
    `// ${title}`,
    english ? "// New Game starts at the top of this file (entry in liminalia.json)." : "// 「はじめから」はこのファイルの先頭から始まる（liminalia.json の entry）。",
    "",
    `# ${ENTRY}`,
    ...(novel ? ["@nvl on"] : []),
    english ? "Your story starts here." : "　ここから物語を書きます。",
    "",
  ];
  writeFileSync(join(dest, "scenario", `${ENTRY}.lim`), lines.join("\n"));
  writeFileSync(join(dest, "cast.json"), `${JSON.stringify({ speakers: [], cast: {} }, null, 2)}\n`);
}

/** 開始ラベルの直後の行（ラベルが無い場合は先頭コメントブロックの直後）に @nvl on を挿入する。 */
function addNvl(file: string, entry: string): void {
  if (!existsSync(file)) return;
  const lines = readFileSync(file, "utf8").split("\n");
  const label = lines.findIndex((l) => l.trim() === `# ${entry}`);
  const at = label >= 0 ? label + 1 : lines.findIndex((l) => !l.startsWith("//") && l.trim() !== "");
  lines.splice(Math.max(0, at), 0, "@nvl on");
  writeFileSync(file, lines.join("\n"));
}

/**
 * cast.json 内の立ち絵表示枠（frame）を指定解像度に合わせて再スケールする（from は元解像度、既定は 1280×720）。
 * - 横長・標準画面では、画面からはみ出さないよう幅・高さの縮小率の小さい方を適用し、下端からの距離比率と水平方向の中心位置比率を維持する。
 * - 縦長画面では、幅基準で縮小するとメッセージウィンドウの背後に隠れてしまうため、画面高の約 70% のサイズ（screen.ts 参照）にして下端揃え・中央寄せに再配置する。
 */
export function rescaleCast(file: string, screen: { width: number; height: number }, from: { width: number; height: number } = TEMPLATE_SCREEN): void {
  if (!existsSync(file)) return;
  const json = JSON.parse(readFileSync(file, "utf8")) as { cast?: Record<string, { appearances?: Record<string, { variants?: Record<string, { frame?: { width?: number; height?: number; positions?: Record<string, { left: number; top: number }> } }> }> }> };
  const scale = Math.min(screen.width / from.width, screen.height / from.height);
  const sx = screen.width / from.width;
  for (const c of Object.values(json.cast ?? {})) {
    for (const a of Object.values(c.appearances ?? {})) {
      for (const v of Object.values(a.variants ?? {})) {
        const f = v.frame;
        if (!f?.width || !f.height) continue;
        if (isPortrait(screen)) {
          const fit = portraitSpriteScale({ width: f.width, height: f.height }, screen);
          f.width = Math.round(f.width * fit);
          f.height = Math.round(f.height * fit);
          const centers = positionCenters(screen);
          for (const [name, p] of Object.entries(f.positions ?? {})) {
            p.left = Math.round(screen.width * (centers[name as keyof typeof centers] ?? centers.center) - f.width / 2);
            p.top = screen.height - f.height;
          }
          continue;
        }
        const width = Math.round(f.width * scale);
        const height = Math.round(f.height * scale);
        for (const p of Object.values(f.positions ?? {})) {
          const center = (p.left + f.width / 2) * sx;
          const fromBottom = (from.height - p.top) * scale;
          p.left = Math.round(center - width / 2);
          p.top = Math.round(screen.height - fromBottom);
        }
        f.width = width;
        f.height = height;
      }
    }
  }
  writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
}
