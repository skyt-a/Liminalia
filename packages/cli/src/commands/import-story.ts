import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { importStoryProject, renpyGame, STORY_LABELS, storySource, type EndMode, type RenpyResult, type StoryKind } from "@liminalia/story-import/node";
import { CONFIG_FILE, listScenarioFiles, loadProject, type ProjectConfig } from "@liminalia/project";
import { assetCopySummary } from "@liminalia/project/asset-copy";
import { loadContext } from "../context.ts";
import { runNew, type NewOptions } from "./new.ts";

/**
 * lim import-ink   [プロジェクト] <ファイル.ink> [--name 名前] [--end title|stop|return] [--force]
 * lim import-yarn  [プロジェクト] <ファイル.yarn またはフォルダ...> [--name 名前] [--end title|stop|return] [--force]
 * lim import-renpy [プロジェクト] <ファイル.rpy またはフォルダ...> [--name 名前] [--end title|stop|return] [--force]
 * lim import-twine [プロジェクト] <ファイル.twee またはフォルダ...> [--name 名前] [--end title|stop|return] [--force]
 *
 * Ink、Yarn Spinner、Ren'Py、Twine（Twee 3）のシナリオを .lim 形式に変換してシナリオディレクトリへ出力し、話者を cast.json に、変数の初期値を liminalia.json に追加する。
 * タグやコマンドは組み込みの変換テーブルと liminalia.json の import.ink.commands / import.yarn.commands に従って .lim コマンドへ変換し（Ink / Yarn）、
 * 未対応の指定や自動変換対象外の構文はコメント化してレポート（<ink|yarn|renpy|twine>-import-report.md）に出力する。
 */
export async function runImportStory(dir: string, kind: StoryKind, inputs: string[], o: { name?: string; end?: string; force: boolean; assets?: boolean }): Promise<boolean> {
  if (o.end !== undefined && !["title", "stop", "return"].includes(o.end)) throw new Error("--end には title、stop、return のどれかを指定してください");
  if (inputs.length === 0) throw new Error(MISSING_INPUT[kind]);
  const ctx = await loadContext(dir);
  const r = importStoryProject(dir, kind, inputs, {
    registry: ctx.registry,
    force: o.force,
    ...(o.assets === false ? { assets: false } : {}),
    ...(o.name ? { name: o.name } : {}),
    ...(o.end ? { end: o.end as EndMode } : {}),
  });
  console.log(r.report.split("\n").slice(0, 14).join("\n"));
  if (r.written.length > 0) console.log(`書き出したファイル: ${r.written.join("、")}`);
  if (r.refused.length > 0) console.log(`上書きしなかったファイル: ${r.refused.join("、")}（--force で上書きします）`);
  if (r.assets) console.log(assetCopySummary(r.assets));
  for (const t of r.translations) console.log(`訳: ${t.file}（${t.total} 項目のうち ${t.filled} 項目）`);
  console.log(`詳細: ${r.reportPath}`);
  return r.ok;
}

const MISSING_INPUT: Record<StoryKind, string> = {
  ink: "取り込む .ink のファイルを指定してください（lim import-ink story.ink）",
  yarn: "取り込む .yarn のファイルかフォルダを指定してください（lim import-yarn dialogue/）",
  renpy: "取り込む .rpy のファイルかフォルダを指定してください（lim import-renpy game/）",
  twine: "取り込む .twee のファイルかフォルダを指定してください（lim import-twine story.twee）",
};

/** 外部ツールのプロジェクトから新規 Liminalia プロジェクトを作成する際のオプション（lim new --from-renpy / --from-ink / --from-yarn / --from-twine およびデスクトップ版 Studio の新規作成画面用）。 */
export interface StoryNewOptions extends Omit<NewOptions, "blank" | "novel"> {
  /** インポート元のパス（Ren'Py は game/ を含むプロジェクトフォルダまたは game/ 自体、Ink / Yarn Spinner / Twine はファイルまたはフォルダ）。 */
  source: string;
}

/** インポート結果の件数サマリ（デスクトップ版 Studio が完了通知で表示するために使用）。 */
export interface StoryImportCounts {
  /** 生成した .lim ファイル数。 */
  files: number;
  /** 自動変換できた文の割合（0〜100、レポートの mapped）。 */
  mapped: number;
  /** 手動対応が必要な箇所と構文・コマンド診断エラーの合計件数。 */
  issues: number;
  /** コピーしたアセットの件数・合計バイト数・欠落件数（アセットのコピーは Ren'Py のみ対応し、他形式では 0）。 */
  copied: number;
  bytes: number;
  missing: number;
  /** 翻訳を取り込んだ言語コード一覧（Ren'Py の tl/ から lang/<言語>.json へ変換したもの）。 */
  languages: string[];
}

export interface StoryNewResult {
  root: string;
  reportPath: string;
  summary: string[];
  counts: StoryImportCounts;
  /** 未対応項目・要手動対応箇所・エラーがいずれも 0 件かどうか。 */
  ok: boolean;
  /** ゲーム開始時のエントリ位置（liminalia.json の entry、`ファイル[#ラベル]` 形式）。 */
  entry: string;
}

/** インポート実行前に元プロジェクトからメタ情報と対象ファイル一覧を抽出する。 */
function sourceOf(kind: StoryKind, source: string): { root: string; inputs: string[]; title: string; screen: { width: number; height: number } | null; english: boolean } {
  if (kind === "renpy") {
    const info = renpyGame(source);
    if (!info) throw new Error(`${source} は Ren'Py のプロジェクトフォルダではありません（game フォルダに .rpy ファイルがありません）`);
    return { root: info.root, inputs: [info.game], title: info.title, screen: info.screen, english: info.english };
  }
  const info = storySource(kind, source);
  if (!info) throw new Error(`${source} に ${STORY_LABELS[kind]} のファイル（${STORY_EXTENSIONS[kind]}）がありません`);
  return { ...info, screen: null };
}

const STORY_EXTENSIONS: Record<StoryKind, string> = { ink: ".ink", yarn: ".yarn", renpy: ".rpy", twine: ".twee、.tw" };

/**
 * 外部ツールのプロジェクトから新規 Liminalia プロジェクトを作成する（lim new --from-renpy / --from-ink / --from-yarn / --from-twine およびデスクトップ版 Studio 用）。
 * 空のプロジェクトを初期化し（タイトルは元設定から取得、シナリオに仮名文字が含まれなければデフォルト言語を英語に設定、Ren'Py は gui.init から解像度も取得）、
 * lim import-<形式> と同様にシナリオ（Ren'Py はアセットと tl/ の翻訳も）を取り込んだうえで、エントリ位置（Ren'Py は label start、Yarn Spinner は Start ノード、
 * Twine は開始パッセージ、Ink は先頭ファイル）を設定してインポートレポートを出力する（1 回限りの移行用インポート）。
 */
export async function createFromStory(kind: StoryKind, dir: string, o: StoryNewOptions): Promise<StoryNewResult> {
  const info = sourceOf(kind, o.source);
  const { source: _source, ...rest } = o;
  runNew(dir, {
    ...rest,
    title: o.title ?? info.title,
    ...(o.id ? { id: o.id } : {}),
    ...(o.screen ? { screen: o.screen } : info.screen ? { screen: info.screen } : {}),
    language: o.language ?? (info.english ? "en" : "ja"),
    blank: true,
  });
  const project = loadProject(dir);
  // 初期テンプレートの空 start.lim を削除する（Ren'Py や Yarn Spinner はラベル名前空間がファイル横断のため、インポート先の # start と重複するのを防ぐ）
  rmSync(join(project.paths.scenario, "start.lim"), { force: true });
  const ctx = await loadContext(dir);
  const r = importStoryProject(dir, kind, info.inputs, { registry: ctx.registry, force: true });
  const scenarios = listScenarioFiles(project.paths.scenario).map((f) => f.name);
  const firstLabel = (file: string) => /^# (\S+)/m.exec(readFileSync(join(project.paths.scenario, `${file}.lim`), "utf8"))?.[1];
  const written = r.result.files.map((f) => f.name).filter((n) => scenarios.includes(n));
  let entry: string | null = null;
  let how: string;
  if (kind === "renpy") {
    const start = (r.result as RenpyResult).start;
    if (start && scenarios.includes(start.file)) entry = firstLabel(start.file) === start.label ? start.file : `${start.file}#${start.label}`;
    how = entry ? "label start" : "label start が見つからないため、最初のシナリオ";
    entry ??= scenarios.includes("script") ? "script" : null;
  } else if (kind === "yarn") {
    // Start ノードはその出力ファイルの先頭ラベルとして配置される
    entry = written.find((n) => firstLabel(n)?.toLowerCase() === "start") ?? null;
    how = entry ? "Start のノード" : "Start のノードが見つからないため、最初のシナリオ";
  } else how = kind === "twine" ? "始まりのパッセージ" : "始まりのファイル";
  entry ??= written[0] ?? [...scenarios].sort((a, b) => a.localeCompare(b, "en", { numeric: true }))[0] ?? "start";
  if (scenarios.length === 0) writeFileSync(join(project.paths.scenario, "start.lim"), "# start\n");
  const configFile = join(project.root, CONFIG_FILE);
  const config = JSON.parse(readFileSync(configFile, "utf8")) as ProjectConfig;
  writeFileSync(configFile, `${JSON.stringify({ ...config, entry }, null, 2)}\n`);
  appendFileSync(r.reportPath, ["", "## 新しいプロジェクト", "", `- インポート元: ${info.root}`, `- 「はじめから」: ${entry}（${how}）`, "- 一度だけのインポートです", ""].join("\n"));
  const t = r.result.totals;
  const total = t.mapped + t.dropped + t.generic + t.manual;
  const counts: StoryImportCounts = {
    files: r.written.length,
    mapped: total === 0 ? 100 : Math.floor((t.mapped / total) * 100),
    issues: t.generic + t.manual + r.check.syntaxErrors.length + r.check.checkErrors.length,
    copied: r.assets?.copied.length ?? 0,
    bytes: r.assets?.bytes ?? 0,
    missing: r.assets?.missing.length ?? 0,
    languages: r.translations.map((x) => x.language),
  };
  return { root: project.root, reportPath: r.reportPath, summary: storySummary(counts), counts, ok: r.ok, entry };
}

/** インポート結果の要約行を生成する（lim new --from-<形式> のコンソール出力用。en 指定時は英語。アセット行はコピーまたは欠落がある場合のみ含める）。 */
export function storySummary(c: StoryImportCounts, language: "ja" | "en" = "ja"): string[] {
  const mb = (c.bytes / 1024 / 1024).toFixed(1);
  const assets = c.copied > 0 || c.missing > 0;
  if (language === "en") {
    const n = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
    return [
      `Imported ${n(c.files, "script file")} (${c.mapped}% of statements converted)`,
      c.issues > 0 ? `${n(c.issues, "place")} need manual work or have errors` : "Nothing needs manual work",
      ...(assets ? [`Copied ${n(c.copied, "asset")} (${mb} MB)${c.missing > 0 ? `, ${c.missing} not found in the source` : ""}`] : []),
      ...(c.languages.length > 0 ? [`Imported translations: ${c.languages.join(", ")}`] : []),
    ];
  }
  return [
    `シナリオ ${c.files} ファイルをインポートしました（変換できた文 ${c.mapped}%）`,
    c.issues > 0 ? `手作業が必要な箇所とエラーが ${c.issues} 件あります` : "手作業が必要な箇所はありません",
    ...(assets ? [`素材 ${c.copied} 件をコピーしました（${mb} MB）${c.missing > 0 ? `。インポート元に見つからなかったもの ${c.missing} 件` : ""}`] : []),
    ...(c.languages.length > 0 ? [`翻訳をインポートした言語: ${c.languages.join("、")}`] : []),
  ];
}

/** lim new --from-<形式> の CLI 実行エントリ。プロジェクトを作成し、要約とレポート出力先を表示する。 */
export async function runNewFromStory(kind: StoryKind, dir: string, o: StoryNewOptions): Promise<boolean> {
  const r = await createFromStory(kind, dir, o);
  const en = o.language === "en";
  console.log([...storySummary(r.counts, en ? "en" : "ja"), en ? `New Game starts at ${r.entry}` : `「はじめから」: ${r.entry}`, en ? `Full report (in Japanese): ${r.reportPath}` : `詳細: ${r.reportPath}`].join("\n"));
  return r.ok;
}
