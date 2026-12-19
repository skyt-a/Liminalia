import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { combineImportProfiles } from "@liminalia/ks-import";
import { copyTyranoAssets, importProject, importReportPath, importTyrano, isTyranoProject, loadImportProfile, readTyranoConfig, tyranoStartScenario, type ImportReport } from "@liminalia/ks-import/node";
import { CORE_COMMANDS, createRegistry } from "@liminalia/lang";
import { CONFIG_FILE, listScenarioFiles, loadCommandPlugins, loadProject, type ProjectConfig } from "@liminalia/project";
import { assetCopyReport, assetCopySummary, type AssetCopyResult } from "@liminalia/project/asset-copy";
import { englishBuildLine } from "@liminalia/project/build-lines-en";
import { combinePlugins } from "@liminalia/plugin-host";
import { runNew, type NewOptions } from "./new.ts";

/**
 * lim import [プロジェクト] [--assets] [--lang en]
 * liminalia.json の import.tyrano.source に指定された TyranoScript プロジェクトを paths.scenario / data / cast へインポートする。
 * 組み込みの標準変換ルールに、各プラグインの "./import"（import.tyrano.profile 指定を含む）が提供するタグ変換・[iscript] 置換・カスタム出力フックを重ね、
 * コマンド仕様は組み込み＋プラグインのレジストリを参照して検証する。
 * --assets 指定時はアセット（data/bgimage 等）も対応するアセットフォルダへコピーする（既存ファイルは上書きしない）。
 * レポート冒頭（件数表と要約）を出力し、--lang en 指定時は英語表示に変換する（出力ファイル import-report.md 自体は日本語のまま。
 * ビルド進行ログと共通の英語変換テーブルを使うため、英語 UI のデスクトップ版 Studio からも英語で表示される）。
 */
export async function runImport(dir: string, language: "ja" | "en" = "ja", o: { assets?: boolean } = {}): Promise<boolean> {
  const { report, reportPath, assets } = await importProject(dir, { assets: o.assets === true });
  const lines = [...report.markdown.split("\n").slice(0, 14), `詳細: ${reportPath}`];
  console.log((language === "en" ? lines.map(englishBuildLine) : lines).join("\n"));
  if (assets) console.log(assetCopySummary(assets, language));
  return report.ok;
}

/** TyranoScript プロジェクトから新規 Liminalia プロジェクトを作成する際のオプション（lim new --from-tyrano およびデスクトップ版 Studio の新規作成画面用）。 */
export interface TyranoNewOptions extends Omit<NewOptions, "blank" | "novel"> {
  /** インポート元の TyranoScript プロジェクトディレクトリ（data/scenario を含むルート）。 */
  source: string;
}

export interface TyranoNewResult {
  root: string;
  reportPath: string;
  /** インポート結果の要約行（lim new --from-tyrano の出力用）。 */
  summary: string[];
  counts: TyranoImportCounts;
  /** インポートが完全成功したか（未対応タグ・要手動対応・エラーが 0 件かつ本文がすべて一致）。 */
  ok: boolean;
  /** ゲーム開始時のエントリシナリオ（liminalia.json の entry）。 */
  entry: string;
  assets: AssetCopyResult;
  report: ImportReport;
}

/** 新規移行時にインポート対象から除外する TyranoScript システム用 .ks ファイル（起動処理とタイトル画面は Liminalia 標準機能で代替するため）。 */
const TYRANO_SYSTEM_FILES = ["first", "title_screen"];

/** 条件指定（cond）のない title_screen.ks / first.ks への [jump] を @title-screen コマンドへ変換する（それ以外のジャンプは null を返して標準変換に委ねる）。 */
function titleJump(pm: Readonly<Record<string, string | undefined>>): { name: string; positional: string[]; named: [string, string, string | null][] } | null {
  const storage = (pm.storage ?? "").replace(/\\/g, "/").replace(/^\.?\//, "").replace(/\.ks$/, "");
  if (pm.cond || !TYRANO_SYSTEM_FILES.includes(storage)) return null;
  return { name: "title-screen", positional: [], named: [] };
}

/**
 * TyranoScript / TyranoBuilder プロジェクトから新規 Liminalia プロジェクトを作成する（lim new --from-tyrano およびデスクトップ版 Studio 用）。
 * 空のプロジェクトを作成し、data/scenario 内の .ks（first.ks と title_screen.ks を除く）の変換とアセットのコピーを行い、
 * エントリ位置（entry）をタイトル画面 *start のジャンプ先（無ければ first.ks のジャンプ先）に設定してインポートレポートを出力する。
 * 1 回限りの移行インポートとして扱うため liminalia.json に import.tyrano は設定しない（以後は .lim 側を直接編集する想定。
 * TyranoScript 側での編集を続けて再インポートしたい場合はプロジェクト設定でインポート元を設定する）。
 */
export async function createFromTyrano(dir: string, o: TyranoNewOptions): Promise<TyranoNewResult> {
  const source = resolve(o.source);
  if (!isTyranoProject(source)) throw new Error(`${o.source} は TyranoScript のプロジェクトフォルダではありません（data/scenario に .ks ファイルがありません）`);
  const info = readTyranoConfig(source);
  const size = { width: Math.round(info.width), height: Math.round(info.height) };
  const usable = Number.isInteger(size.width) && Number.isInteger(size.height) && size.width >= 320 && size.height >= 320 && size.width <= 7680 && size.height <= 7680;
  const { source: _source, ...rest } = o;
  runNew(dir, {
    ...rest,
    title: o.title ?? info.title,
    // ID 省略時はフォルダ名またはタイトルから自動生成する（生成できない場合は --id の指定を求めて中断する）
    ...(o.id ? { id: o.id } : {}),
    ...(o.screen ? { screen: o.screen } : usable ? { screen: size } : {}),
    blank: true,
  });
  const project = loadProject(dir);
  // 初期テンプレートの空 start.lim を削除する（同名の start.ks がある場合はインポート結果で置き換わる）
  rmSync(join(project.paths.scenario, "start.lim"), { force: true });
  const reportPath = importReportPath(project);
  const registry = createRegistry(CORE_COMMANDS, combinePlugins(await loadCommandPlugins(project)).specs);
  const report = await importTyrano({
    source,
    scenarioOut: project.paths.scenario,
    dataOut: project.paths.data,
    castOut: project.paths.cast,
    reportOut: reportPath,
    registry,
    // インポート対象外のタイトル画面・起動用 .ks への [jump] は、Liminalia のタイトル画面へ戻る @title-screen に変換する
    profile: combineImportProfiles([{ skipFiles: TYRANO_SYSTEM_FILES, tags: { jump: titleJump } }, await loadImportProfile(project)]),
    extra: project.config.extra,
  });
  const scenarios = listScenarioFiles(project.paths.scenario).map((f) => f.name).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const start = tyranoStartScenario(source);
  const entry = start && scenarios.includes(start) ? start : (scenarios.find((n) => !n.startsWith("macros")) ?? scenarios[0] ?? "start");
  if (scenarios.length === 0) writeFileSync(join(project.paths.scenario, "start.lim"), "# start\n");
  const configFile = join(project.root, CONFIG_FILE);
  const config = JSON.parse(readFileSync(configFile, "utf8")) as ProjectConfig;
  writeFileSync(configFile, `${JSON.stringify({ ...config, entry }, null, 2)}\n`);
  const assets = copyTyranoAssets(source, project.paths.assets);
  appendFileSync(
    reportPath,
    [
      "",
      "## 新しいプロジェクト",
      "",
      `- インポート元: ${source}`,
      `- 「はじめから」: ${entry}.lim${start ? `（title_screen.ks または first.ks のジャンプ先）` : "（ジャンプ先が分からないため、最初のシナリオ）"}`,
      `- first.ks と title_screen.ks はインポートしていません（起動とタイトル画面は Liminalia のものを使います）`,
      "- 一度だけのインポートです。TyranoScript 側で書き続けて再インポートする場合は、プロジェクト設定の「インポート元」に TyranoScript のプロジェクトを指定してください",
      "",
    ].join("\n") + assetCopyReport(assets),
  );
  const counts: TyranoImportCounts = {
    files: report.files,
    matched: report.fidelity.filter((f) => f.mismatch === null).length,
    checked: report.fidelity.length,
    issues: report.manual.length + report.syntaxErrors.length + report.checkErrors.length,
    copied: assets.copied.length,
    bytes: assets.bytes,
    kept: assets.kept.length,
  };
  return { root: project.root, reportPath, summary: tyranoSummary(counts), counts, ok: report.ok, entry, assets, report };
}

/** インポート結果の件数サマリ（デスクトップ版 Studio が完了通知で表示するために使用）。 */
export interface TyranoImportCounts {
  /** インポートした .ks ファイル数。 */
  files: number;
  /** 本文が元の .ks と完全一致したファイル数（matched）と照合対象ファイル数（checked）。 */
  matched: number;
  checked: number;
  /** 手動対応が必要な箇所と構文・コマンド診断エラーの合計件数。 */
  issues: number;
  /** コピーしたアセットの件数（copied）・合計バイト数（bytes）・既存のため上書きせず保持した件数（kept）。 */
  copied: number;
  bytes: number;
  kept: number;
}

/** インポート結果の要約行を生成する（lim new --from-tyrano のコンソール出力用。en 指定時は英語）。 */
export function tyranoSummary(c: TyranoImportCounts, language: "ja" | "en" = "ja"): string[] {
  const mb = (c.bytes / 1024 / 1024).toFixed(1);
  if (language === "en") {
    const n = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
    return [
      `Imported ${n(c.files, "script file")} (text matches in ${c.matched} of ${n(c.checked, "file")})`,
      c.issues > 0 ? `${n(c.issues, "place")} need manual work or have errors` : "Nothing needs manual work",
      `Copied ${n(c.copied, "asset")} (${mb} MB)`,
    ];
  }
  return [
    `シナリオ ${c.files} ファイルをインポートしました（本文の一致 ${c.matched} / ${c.checked} ファイル）`,
    c.issues > 0 ? `手作業が必要な箇所とエラーが ${c.issues} 件あります` : "手作業が必要な箇所はありません",
    `素材 ${c.copied} 件をコピーしました（${mb} MB）`,
  ];
}

/** lim new --from-tyrano の CLI 実行エントリ。プロジェクトを作成し、要約とレポート出力先を表示する。 */
export async function runNewFromTyrano(dir: string, o: TyranoNewOptions): Promise<boolean> {
  const r = await createFromTyrano(dir, o);
  const en = o.language === "en";
  console.log([...tyranoSummary(r.counts, en ? "en" : "ja"), en ? `New Game starts at ${r.entry}.lim` : `「はじめから」: ${r.entry}.lim`, en ? `Full report (in Japanese): ${r.reportPath}` : `詳細: ${r.reportPath}`].join("\n"));
  return r.ok;
}
