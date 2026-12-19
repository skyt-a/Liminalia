import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { encodingDiagnostic, notUtf8StopMessage, SCENARIO_TEST_EXTENSION, scenarioEncoding } from "@liminalia/lang";

/**
 * シナリオファイル情報。name はシナリオ名（paths.scenario からの / 区切り相対パスから拡張子 .lim を除いたもの。
 * 例: "start"、"part1/chapter2"）。@jump のジャンプ先、診断の file、ビルド出力の project/scenario/<name>.lim と共通の識別子。
 */
export interface ScenarioFile {
  name: string;
  /** ディスク上の実ファイルパス。 */
  path: string;
}

/**
 * シナリオディレクトリ配下の .lim ファイルをサブフォルダまで再帰的に収集し、名前の辞書順で返す（ドット始まりのファイル・フォルダは除外）。
 * lim check や lim build などの CLI と Studio でシナリオ名の解決規則を統一するために使用する。
 */
export function listScenarioFiles(dir: string): ScenarioFile[] {
  const out: ScenarioFile[] = [];
  const walk = (folder: string, prefix: string) => {
    for (const e of readdirSync(folder, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue;
      const path = join(folder, e.name);
      if (e.isDirectory()) walk(path, `${prefix}${e.name}/`);
      else if (e.name.endsWith(".lim")) out.push({ name: `${prefix}${e.name.slice(0, -".lim".length)}`, path });
    }
  };
  if (existsSync(dir)) walk(dir, "");
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** シナリオテスト（lim test 用の .limtest）を配置するプロジェクト直下のディレクトリ名。 */
export const SCENARIO_TESTS_FOLDER = "tests";

/**
 * 指定ディレクトリ（または単一ファイル）配下のシナリオテスト（.limtest）を自然順ソートで列挙する（ドット始まりは除外、未存在や対象外なら空配列）。
 * lim test とリネーム処理で共通利用する。
 */
export function listScenarioTestFiles(path: string): string[] {
  if (!existsSync(path)) return [];
  if (statSync(path).isFile()) return path.endsWith(SCENARIO_TEST_EXTENSION) ? [path] : [];
  const out: string[] = [];
  for (const e of readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }))) {
    if (e.name.startsWith(".")) continue;
    const p = join(path, e.name);
    if (e.isDirectory()) out.push(...listScenarioTestFiles(p));
    else if (e.name.endsWith(SCENARIO_TEST_EXTENSION)) out.push(p);
  }
  return out;
}

/** プロジェクト内の全シナリオテスト（tests/ 配下の .limtest）のパス一覧を返す。 */
export function projectTestFiles(root: string): string[] {
  return listScenarioTestFiles(join(root, SCENARIO_TESTS_FOLDER));
}

/** シナリオファイルの読み取り結果。encoding は UTF-8 として不正な場合の推定文字コード（@liminalia/lang の scenarioEncoding、UTF-8 なら null）。 */
export interface ScenarioSource {
  text: string;
  encoding: string | null;
}

/**
 * シナリオファイルを読み取る（シナリオ読み込みの共通エントリ）。UTF-8 として不正なバイト列が含まれる場合は encoding に推定文字コードを設定する。
 * 読み取り系コマンドは encoding を見てスキップまたは診断報告し、書き換え系コマンドは事前に assertScenariosUtf8 で中断させる。
 */
export function readScenarioFile(path: string): ScenarioSource {
  const bytes = readFileSync(path);
  return { text: bytes.toString("utf8"), encoding: scenarioEncoding(bytes) };
}

/**
 * シナリオファイルが非 UTF-8 の場合に推定文字コードを返す（UTF-8 または未存在なら null）。
 * UTF-8 でデコード済みの text が渡された場合、置換文字（U+FFFD）を含まなければディスクの再読み取りを省略する。
 * Studio や VS Code 拡張がメモリ上のテキストを保存・検証する前に使用する。
 */
export function scenarioFileEncoding(path: string, text?: string | null): string | null {
  if (text !== undefined && !text?.includes("\uFFFD")) return null;
  if (!existsSync(path)) return null;
  return readScenarioFile(path).encoding;
}

/**
 * シナリオ名（拡張子なし）を指定して実行用のソース文字列を読み込む（lim test、reach、trace、voice-lock の loadSource 用）。
 * ファイルが存在しない場合や UTF-8 で読み取れない場合は例外を投げる。
 */
export function loadScenarioSource(scenarioDir: string, name: string): string {
  const path = join(scenarioDir, `${name}.lim`);
  if (!existsSync(path)) throw new Error(`ファイル ${name}.lim が見つかりません`);
  const { text, encoding } = readScenarioFile(path);
  if (encoding) throw new Error(`${name}.lim: ${encodingDiagnostic(name, encoding).message}`);
  return text;
}

/** シナリオディレクトリ内で UTF-8 として読み取れないファイルの一覧を返す（名前順）。 */
export function notUtf8Scenarios(scenarioDir: string): { name: string; encoding: string }[] {
  const out: { name: string; encoding: string }[] = [];
  for (const { name, path } of listScenarioFiles(scenarioDir)) {
    const encoding = scenarioEncoding(readFileSync(path));
    if (encoding) out.push({ name, encoding });
  }
  return out;
}

/** 非 UTF-8 のシナリオファイルが存在するため、ファイルを一切変更せずに書き換えコマンドを中断したことを表す例外。 */
export class ScenarioEncodingError extends Error {
  constructor(
    readonly files: readonly { name: string; encoding: string }[],
    language: "ja" | "en" = "ja",
  ) {
    super(notUtf8StopMessage(files.map((f) => f.name), language));
  }
}

/**
 * プロジェクトを書き換えるコマンド（リネーム、整形、lim migrate、lim i18n、lim prose など）の実行前に呼び出すガード。
 * 非 UTF-8（Shift_JIS など）のシナリオがあれば何も書き込まずに ScenarioEncodingError を投げる。
 * 文字化け（U+FFFD）のまま上書きして元データを破損させたり、該当ファイルだけスキップして古い参照が残ったりするのを防ぐ。
 */
export function assertScenariosUtf8(scenarioDir: string, language: "ja" | "en" = "ja"): void {
  const bad = notUtf8Scenarios(scenarioDir);
  if (bad.length > 0) throw new ScenarioEncodingError(bad, language);
}

/** 追加コンテンツ（パック）を配置するプロジェクト直下のディレクトリ名（packs/<フォルダ>/pack.json を持つフォルダ）。 */
export const PACKS_FOLDER = "packs";

/**
 * パック（packs/<フォルダ>/）内のシナリオと翻訳データ。ランタイムではパック内の同名シナリオで本体シナリオを上書きし、
 * パックに翻訳が無ければ本体の翻訳へフォールバックし、ボイス番号は常に本体の voice-lock.json を参照する。
 * 構文チェック（翻訳・ボイスキーの使用状況やパック翻訳の検証）、lim voice-lock、lim i18n で使用する。
 */
export interface PackSource {
  /** プロジェクトルートからの / 区切り相対パス（packs/<フォルダ>）。パック翻訳の診断ファイル名などに使用する。 */
  dir: string;
  /** pack.json の id（読み取れなければフォルダ名）。order（省略時 0）と合わせてランタイムと同じ適用順のソートに使う（後ろのパックが優先）。 */
  id: string;
  order: number;
  /** パック内 cast.json の話者一覧（未存在・読み取り失敗時は空配列。ランタイムではパックの cast.json が本体を上書きする）。 */
  speakers: string[];
  /** シナリオ一覧（シナリオ名 → ソース文字列。scenario/ 配下の UTF-8 で読み取れる .lim のみ）。 */
  scripts: Map<string, string>;
  /** 翻訳ファイル一覧（言語コード → JSON 文字列。lang/ 直下の <言語>.json で、lim pack のコピー対象と同じ）。 */
  translations: Map<string, string>;
}

/** パックディレクトリのメタ情報（packs/ 配下で pack.json を持つフォルダ、ランタイム適用順）。 */
interface PackFolder {
  /** プロジェクトルートからの相対パス（packs/<フォルダ>）。 */
  dir: string;
  /** ディスク上の実ディレクトリパス。 */
  path: string;
  id: string;
  order: number;
  /** パック内 cast.json の話者一覧。 */
  speakers: string[];
}

function packFolders(root: string, read: (path: string) => string | null): PackFolder[] {
  const base = join(root, PACKS_FOLDER);
  if (!existsSync(base)) return [];
  const out: PackFolder[] = [];
  for (const e of readdirSync(base, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (!e.isDirectory() || e.name.startsWith(".")) continue;
    const path = join(base, e.name);
    if (!existsSync(join(path, "pack.json"))) continue;
    let speakers: string[] = [];
    const cast = read(join(path, "cast.json"));
    if (cast !== null) {
      try {
        const list = (JSON.parse(cast) as { speakers?: unknown }).speakers;
        if (Array.isArray(list)) speakers = list.filter((s): s is string => typeof s === "string");
      } catch {
        // パックの cast.json が読み取れない場合は本体の話者一覧のみでパースする
      }
    }
    let id = e.name;
    let order = 0;
    try {
      const manifest = JSON.parse(read(join(path, "pack.json")) ?? "{}") as { id?: unknown; order?: unknown };
      if (typeof manifest.id === "string" && manifest.id !== "") id = manifest.id;
      if (typeof manifest.order === "number" && Number.isFinite(manifest.order)) order = manifest.order;
    } catch {
      // pack.json が読み取れない場合はフォルダ名を ID としてソートする（エラー自体は lim pack が報告する）
    }
    out.push({ dir: `${PACKS_FOLDER}/${e.name}`, path, id, order, speakers });
  }
  return out.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

const diskText = (path: string): string | null => (existsSync(path) ? readFileSync(path, "utf8") : null);

/**
 * プロジェクト内の全パックからシナリオと翻訳を読み込む（packs/ 配下で pack.json を持つフォルダ、@liminalia/lang の sortPacks 順）。
 * text コールバックを渡すと、エディタで開いている未保存バッファの内容を優先して読み取れる（省略時はディスクから読み取る）。
 */
export function listPackSources(root: string, text?: (path: string) => string | null): PackSource[] {
  const read = (path: string): string | null => {
    const given = text?.(path);
    if (given !== undefined && given !== null) return given;
    return diskText(path);
  };
  return packFolders(root, read).map((f) => {
    const scripts = new Map<string, string>();
    for (const { name, path } of listScenarioFiles(join(f.path, "scenario"))) {
      const body = read(path);
      if (body !== null && scenarioFileEncoding(path, body) === null) scripts.set(name, body);
    }
    const translations = new Map<string, string>();
    const lang = join(f.path, "lang");
    if (existsSync(lang)) {
      for (const e of readdirSync(lang, { withFileTypes: true })) {
        if (!e.isFile() || !e.name.endsWith(".json") || e.name.startsWith(".")) continue;
        const body = read(join(lang, e.name));
        if (body !== null) translations.set(e.name.slice(0, -".json".length), body);
      }
    }
    return { dir: f.dir, id: f.id, order: f.order, speakers: f.speakers, scripts, translations };
  });
}

/** パック内シナリオの表示用パス（packs/<フォルダ>/scenario/<シナリオ名>、拡張子なし）を返す。本体シナリオと区別するため全ツールでこの形式を使う。 */
export function packScenarioPlace(pack: string, name: string): string {
  return `${pack}/scenario/${name}`;
}

/** パック内のシナリオファイル情報。name はパックの scenario/ からの相対シナリオ名（ランタイムでの上書き対象名および翻訳・ボイスキー生成名）。 */
export interface PackScenarioFile extends ScenarioFile {
  /** パックのディレクトリパス（packs/<フォルダ>）。 */
  pack: string;
  /** 表示・出力用の位置文字列（packScenarioPlace）。 */
  place: string;
  /** パック内 cast.json の話者一覧（パース時は本体の話者一覧に追加し、ランタイムでは本体の cast.json を上書きする）。 */
  speakers: string[];
}

/**
 * 全パック（packs/<フォルダ>/scenario）のシナリオファイルをランタイム適用順・名前順で列挙する。
 * 整形、集計、エクスポート、検索などのツールが本体シナリオ（listScenarioFiles）に続けて処理するために使う。非 UTF-8 ファイルも含まれる（書き換え前は assertProjectScenariosUtf8 で検証）。
 */
export function listPackScenarioFiles(root: string): PackScenarioFile[] {
  return packFolders(root, diskText).flatMap((f) => listScenarioFiles(join(f.path, "scenario")).map((x) => ({ ...x, pack: f.dir, place: packScenarioPlace(f.dir, x.name), speakers: f.speakers })));
}

/** 本体（scenarioDir）および全パックのシナリオに非 UTF-8 ファイルが含まれていれば、何も書き込まず ScenarioEncodingError で中断する。 */
export function assertProjectScenariosUtf8(root: string, scenarioDir: string, language: "ja" | "en" = "ja"): void {
  const bad = [...notUtf8Scenarios(scenarioDir)];
  for (const f of listPackScenarioFiles(root)) {
    const encoding = scenarioEncoding(readFileSync(f.path));
    if (encoding) bad.push({ name: f.place, encoding });
  }
  if (bad.length > 0) throw new ScenarioEncodingError(bad, language);
}
