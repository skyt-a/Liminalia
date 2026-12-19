import { existsSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { CORE_COMMANDS, createRegistry, englishDiagnostic, parse, type Diagnostic, type Script } from "@liminalia/lang";
import { assetHeads, assetNames, assetSvgTexts, CONFIG_FILE, ConfigError, configSchema, engineVersionDiagnostics, listPackSources, listScenarioFiles, projectDataReader, projectFileReader, readScenarioFile } from "@liminalia/project";
import { pluginScreens } from "@liminalia/project/screen-templates";
import { projectDiagnostics } from "@liminalia/plugin-host";
import { screenTemplateRules } from "@liminalia/web/screen-rules";
import { loadContext, type Context } from "../context.ts";
import { countEn } from "../english.ts";
import { applyFixesToFiles, printFixed } from "../apply-fixes.ts";

export function formatDiagnostic(d: Diagnostic): string {
  const where = `${d.file}:${d.line}${d.column ? `:${d.column}` : ""}`;
  return `${where} ${d.severity} [${d.code}] ${d.message}${d.hint ? `\n    → ${d.hint}` : ""}`;
}

function readAsset(ctx: Context, folder: string, file: string): Uint8Array | null {
  const path = join(ctx.project.paths.assets, folder, file);
  return existsSync(path) ? readFileSync(path) : null;
}

/** --lang en 指定時に診断メッセージと修正内容を英語へ変換する。 */
export function inEnglish(d: Diagnostic): Diagnostic {
  const { messageEn: _messageEn, hintEn: _hintEn, hint: _hint, ...rest } = d;
  return { ...rest, ...englishDiagnostic(d) };
}

/** GitHub Actions のアノテーション文字列をエスケープする（% と改行をエンコードし、プロパティ値では : と , もエンコードする）。 */
function escapeAnnotation(text: string, property = false): string {
  const s = text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  return property ? s.replace(/:/g, "%3A").replace(/,/g, "%2C") : s;
}

/**
 * 診断結果を GitHub Actions のアノテーション形式（::error file=...,line=...::...）に変換する。file はカレントディレクトリ（Actions 上ではリポジトリルート）からの相対パス。
 * severity に応じて error / warning / notice にマッピングする。
 */
export function githubAnnotation(d: Diagnostic, file: string, title = `lim check ${d.code}`): string {
  const level = d.severity === "error" ? "error" : d.severity === "warning" ? "warning" : "notice";
  const props = [`file=${escapeAnnotation(file, true)}`, `line=${d.line}`, ...(d.column ? [`col=${d.column}`] : []), `title=${escapeAnnotation(title, true)}`];
  return `::${level} ${props.join(",")}::${escapeAnnotation(`${d.message}${d.hint ? `\n→ ${d.hint}` : ""}`)}`;
}

/** 診断結果のソート比較関数（ファイル名、行番号、列番号の順。列番号未指定は行頭として扱う）。 */
export function compareDiagnostics(a: Diagnostic, b: Diagnostic): number {
  return a.file.localeCompare(b.file, "en", { numeric: true }) || a.line - b.line || (a.column ?? 0) - (b.column ?? 0);
}

export interface CheckOptions {
  /** GitHub Actions のアノテーション（::error 形式）も併せて出力する。 */
  github?: boolean;
  /** 警告もエラー扱いにして失敗させる（終了コードを 1 にする）。 */
  strict?: boolean;
  /**
   * ビルド前のチェックモード（lim build 用）。下書き（// lim: draft）ファイルはビルド対象外のため内部の診断を除外し、
   * 通常シナリオから下書きへの遷移（draft-target）はビルド後にジャンプ先が欠落するためエラー扱いにする。
   */
  build?: boolean;
  /**
   * 指定した診断コードの自動修正（fix）をプロジェクト全体に適用してから再チェックする（例: lim check --fix chara-solo,same-as-default）。
   * 下書きかどうかにかかわらず、UTF-8 で読み込めるすべてのシナリオファイルに適用する。
   */
  fix?: readonly string[];
  /** 適用済みの自動修正一覧（--fix 適用後の再チェック時に --json 出力へ含める）。left は競合により見送った修正件数。 */
  fixed?: { file: string; line: number; code: string }[] & { left?: number };
}

/**
 * プロジェクト全体の診断を実行して結果を返す（出力は行わない）。hide に一致するアセットは存在しないものとしてチェックする
 * （ビルドの「使用中アセットのみ同梱」で除外候補のアセットが実際には参照されていないか検証するために使用する）。
 */
export function projectCheck(ctx: Context, o: { hide?: (folder: string, path: string) => boolean } = {}): {
  scripts: Map<string, Script>;
  files: Map<string, { script: Script; text: string }>;
  encodings: Map<string, string>;
  paths: Map<string, string>;
  diagnostics: Diagnostic[];
} {
  const scripts = new Map<string, Script>();
  const files = new Map<string, { script: Script; text: string }>();
  // UTF-8 としてデコードできないシナリオ（Shift_JIS など）は bad-encoding として記録し、文字化けした内容に対する構文診断は抑止する
  const encodings = new Map<string, string>();
  const paths = new Map<string, string>();
  for (const { name, path } of listScenarioFiles(ctx.project.paths.scenario)) {
    paths.set(name, path);
    const { text, encoding } = readScenarioFile(path);
    if (encoding) encodings.set(name, encoding);
    const script = parse(text, name, { speakers: ctx.cast.speakers });
    scripts.set(name, script);
    files.set(name, { script, text });
  }
  const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : null);
  const names = assetNames(ctx.project.paths.assets);
  const hide = o.hide ?? (() => false);
  const exists = (folder: string, path: string) => !hide(folder, path) && existsSync(join(ctx.project.paths.assets, folder, path));
  const actual = (folder: string, path: string) => {
    const found = names(folder, path);
    return typeof found === "string" && hide(folder, found) ? null : found;
  };
  const castFile = relative(ctx.project.root, ctx.project.paths.cast).split(sep).join("/") || "cast.json";
  // Studio、VS Code 拡張、MCP と共通の診断処理（@liminalia/sdk の projectDiagnostics。検証項目を増やす場合は SDK 側に追加する）
  const diagnostics: Diagnostic[] = projectDiagnostics({
    root: ctx.project.root,
    files,
    config: ctx.project.config,
    configText: read(join(ctx.project.root, CONFIG_FILE)),
    cast: ctx.cast.cast,
    speakers: ctx.cast.speakers,
    castText: read(ctx.project.paths.cast),
    castFile,
    schemas: { liminalia: configSchema("liminalia"), cast: configSchema("cast"), lang: configSchema("lang") },
    registry: ctx.registry,
    baseRegistry: createRegistry(CORE_COMMANDS, ctx.combined.specs),
    plugins: ctx.plugins,
    data: projectDataReader(ctx.project),
    dataText: (name) => read(join(ctx.project.paths.data, ...name.split("/"))) ?? undefined,
    dataFolder: relative(ctx.project.root, ctx.project.paths.data).split(sep).join("/") || "data",
    translations: (ctx.project.config.languages ?? []).slice(1).map((language) => ({ language, text: read(join(ctx.project.paths.lang, `${language}.json`)) })),
    // ファイル名の大文字・小文字不一致（asset-case-mismatch）や SVG 内の外部画像参照（svg-external-image）も検証する
    assets: { exists, actual, head: assetHeads(ctx.project.paths.assets), svgText: assetSvgTexts(ctx.project.paths.assets) },
    voiceLockText: read(ctx.project.paths.voiceLock),
    // 追加パック内のシナリオと翻訳データ（パック固有の翻訳キーやボイスキーを含む）
    packs: listPackSources(ctx.project.root),
    // プロジェクトのカスタム CSS（ui.css）と内部の url() アセット参照、および画面テンプレート（ui.templates）
    projectFiles: projectFileReader(ctx.project.root),
    readFont: (file) => readAsset(ctx, "others", file),
    encodings,
    // カスタム画面テンプレート（ui.templates）の検証設定（各画面の規約は @liminalia/web の標準画面定義から取得）
    screenTemplates: { rules: screenTemplateRules(), plugins: pluginScreens(ctx.project.root, ctx.project.config.plugins) },
    // プラグインの package.json で宣言された対応エンジンバージョンの互換性診断
    more: engineVersionDiagnostics(ctx.project),
  });
  return { scripts, files, encodings, paths, diagnostics };
}

/**
 * lim check [プロジェクト] [--json] [--lang en] [--github] [--strict] [--fix code,...] — プロジェクト全体のシナリオと設定をチェックする。
 * エラーがあれば false を返す（strict 指定時は警告でも false）。
 * --fix 指定時は、該当コードの自動修正を全ファイルに適用したうえで再チェックする（単独表示を solo=true にまとめる chara-solo など）。
 * デフォルトの出力言語は日本語。
 */
export async function runCheck(dir: string, json: boolean, language: "ja" | "en" = "ja", o: CheckOptions = {}): Promise<boolean> {
  let ctx: Context;
  try {
    ctx = await loadContext(dir);
  } catch (e) {
    // liminalia.json や cast.json の読み込みに失敗した場合は、設定ファイルのエラー箇所のみを出力して終了する
    if (!(e instanceof ConfigError)) throw e;
    const d: Diagnostic = { severity: "error", code: "bad-config", message: e.reason, file: e.file, line: e.line, ...(e.column !== undefined ? { column: e.column } : {}) };
    const shown = language === "en" ? inEnglish(d) : d;
    if (json) console.log(JSON.stringify({ files: 0, errors: 1, warnings: 0, infos: 0, diagnostics: [shown] }, null, 2));
    else console.log(formatDiagnostic(shown));
    if (o.github) console.log(githubAnnotation(shown, relative(process.cwd(), join(dir, e.file)).split(sep).join("/")));
    return false;
  }
  const { scripts, files, encodings, paths, diagnostics } = projectCheck(ctx);
  if (o.build) {
    const drafts = new Set([...scripts].filter(([, s]) => s.draft).map(([f]) => f));
    if (drafts.size > 0) console.log(`  下書きの ${drafts.size} ファイル（${[...drafts].map((f) => `${f}.lim`).join("、")}）は書き出さないので、チェックの結果に数えません`);
    const kept = diagnostics.filter((d) => !drafts.has(d.file)).map((d): Diagnostic => (d.code === "draft-target" ? { ...d, severity: "error" } : d));
    diagnostics.splice(0, diagnostics.length, ...kept);
  }
  // ファイル名、行番号、列番号の順にソートする（--json 出力も同様）。同一位置の診断は収集順を維持する
  diagnostics.sort(compareDiagnostics);
  if (o.fix) {
    // 指定された診断コードの自動修正を適用してファイルへ書き込み、修正後のプロジェクトを再チェックする
    const fixed = applyFixesToFiles(files, paths, encodings, diagnostics, new Set(o.fix));
    if (!json) printFixed(fixed, o.fix, language);
    const { fix: _fix, ...rest } = o;
    return runCheck(dir, json, language, { ...rest, fixed });
  }
  const errors = diagnostics.filter((d) => d.severity === "error").length;
  const warnings = diagnostics.filter((d) => d.severity === "warning").length;
  // info レベルの診断（不要な @cg-unlock など）は警告数に含めず、1 件以上ある場合のみ集計行に表示する
  const infos = diagnostics.length - errors - warnings;
  const shown = language === "en" ? diagnostics.map(inEnglish) : diagnostics;
  if (json) {
    // fixed 配列に付与された left プロパティは JSON.stringify でシリアライズされないため、fixedLeft フィールドとして別出しする
    console.log(JSON.stringify({ files: scripts.size, errors, warnings, infos, ...(o.fixed ? { fixed: o.fixed } : {}), ...(o.fixed?.left ? { fixedLeft: o.fixed.left } : {}), diagnostics: shown }, null, 2));
  } else {
    for (const d of shown) console.log(formatDiagnostic(d));
    const byCode = new Map<string, number>();
    for (const d of diagnostics) byCode.set(d.code, (byCode.get(d.code) ?? 0) + 1);
    console.log(
      language === "en"
        ? `\n${countEn(scripts.size, "file")}, ${countEn(errors, "error")}, ${countEn(warnings, "warning")}${infos > 0 ? `, ${countEn(infos, "note")}` : ""}`
        : `\n${scripts.size} ファイル、エラー ${errors} 件、警告 ${warnings} 件${infos > 0 ? `、情報 ${infos} 件` : ""}`,
    );
    for (const [code, n] of [...byCode].sort((a, b) => b[1] - a[1])) console.log(`  ${code}: ${n}`);
  }
  if (o.github) {
    // 診断の file はシナリオなら拡張子なしの名前、それ以外はプロジェクトルートからの相対パス。アノテーションにはカレントディレクトリからの相対パスを渡す
    const pathOf = (file: string) => relative(process.cwd(), scripts.has(file) ? join(ctx.project.paths.scenario, `${file}.lim`) : join(ctx.project.root, file)).split(sep).join("/");
    for (const d of shown) console.log(githubAnnotation(d, pathOf(d.file)));
    if (o.strict && errors === 0 && warnings > 0) console.log(`::error title=lim check::${escapeAnnotation(language === "en" ? `${countEn(warnings, "warning")} (--strict treats warnings as failures)` : `警告が ${warnings} 件あります（--strict は警告も失敗にします）`)}`);
  } else if (o.strict && !json && errors === 0 && warnings > 0) {
    console.log(language === "en" ? "--strict: warnings count as failures" : "--strict のため、警告があるので失敗にします");
  }
  return errors === 0 && (!o.strict || warnings === 0);
}
