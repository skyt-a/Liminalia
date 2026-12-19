import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { schemaUrl } from "../schema-url.ts";
import { join, relative } from "node:path";
import {
  applyTranslationTable,
  exchangeContext,
  lineIdsOf,
  moveTranslationKeys,
  moveVoiceLockKeys,
  parse,
  stampLineIds,
  translateDiagnosticText,
  translationCount,
  translationKeyMoves,
  translationToCsv,
  translationToXliff,
  updateTranslation,
  voiceKeyMoves,
  type ExchangeRejected,
  type KeyMove,
  type Script,
  type TranslationFile,
} from "@liminalia/lang";
import { assertScenariosUtf8, listPackSources, listScenarioFiles, projectDataReader, readScenarioFile, readVoiceLock } from "@liminalia/project";
import { packTranslationScope, parsePacks, projectDataTexts } from "@liminalia/plugin-host";
import { uiStringTable } from "@liminalia/web/ui-strings";
import { loadContext } from "../context.ts";
import { countEn } from "../english.ts";

/**
 * lim i18n [プロジェクト] <言語> — 指定言語の翻訳ファイル（paths.lang 配下の <言語>.json）を現在のシナリオに同期する。
 * 既存の訳文は維持し、新規の本文・選択肢・話者名・コマンド内テキスト（@layer-text など）・プロジェクト設定テキスト（章タイトル、おまけタイトルなど）を空欄の訳として追加する。
 * 参照されなくなった訳文も破棄せず、同一原文の行への引き継ぎ、類似原文行の previous への添付、または stale セクションでの保持を行う（@liminalia/lang の updateTranslation）。
 * 日本語・英語以外の言語にはシステム UI 文言（ui）も英語原文付きで出力する。
 * liminalia.json の languages に未登録の言語であれば追加を案内する（設定ファイルの自動書き換えはしない）。
 *
 * lim i18n [プロジェクト] --stamp-ids [<言語>] — 台詞・地の文・選択肢のうち固定行 ID を持たない行に ` #line:ID` を付与し、
 * 全言語の翻訳ファイルとボイス番号ロック（voice-lock.json）のキーを行 ID ベースへ移行する（以後、原文を編集しても翻訳やボイス番号の紐付けが維持される）。
 */
/** 翻訳データの入出力・集計オプション（lim i18n の --export / --import / --count 等）。 */
export interface I18nExchange {
  /** CSV または XLIFF 形式でのエクスポート先設定。 */
  export?: { format: "csv" | "xliff"; out: string };
  /** 翻訳記入済みの CSV または XLIFF ファイルのインポート元パス。 */
  import?: string;
  /** 翻訳見積もり用の文字数・項目数集計を表示する。 */
  count?: boolean;
  /** 未翻訳の項目のみをエクスポート対象にする。 */
  untranslated?: boolean;
  /** 翻訳後に原文が変更された項目のみをエクスポート対象にする（untranslated と併用時はいずれかに該当する項目）。 */
  changed?: boolean;
  /** 行 ID が未設定の対象行に固定 ID（#line:ID）を付与する。 */
  stampIds?: boolean;
  /** CLI 出力およびエクスポートする CSV / XLIFF 内の補足説明の表示言語。 */
  lang?: "ja" | "en";
}

export async function runI18n(dir: string, language: string | null, exchange: I18nExchange = {}): Promise<boolean> {
  const en = exchange.lang === "en";
  const ctx = await loadContext(dir);
  const { project } = ctx;
  const languages = project.config.languages ?? [];
  // 文字化けしたテキストを翻訳原文やエクスポート表に混入させないよう、また行 ID 付与時にファイルを壊さないよう事前に UTF-8 を検証する
  assertScenariosUtf8(project.paths.scenario, en ? "en" : "ja");
  if (exchange.stampIds) stampIds(ctx, en);
  if (language === null) {
    if (exchange.stampIds) return true;
    console.error(en ? "Specify a language (lim i18n en)" : "言語を指定してください（lim i18n en）");
    return false;
  }
  if (languages[0] === language) {
    console.error(en ? `${language} is the source language (the first of languages). Specify a language to translate into` : `${language} は原文の言語です（languages の先頭）。翻訳する言語を指定してください`);
    return false;
  }
  const scripts = readScripts(ctx);
  const path = join(project.paths.lang, `${language}.json`);
  const existing = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as TranslationFile) : null;
  // 独自の翻訳ファイルを持たないパックのシナリオにはランタイム側で本体の翻訳が使われるためその行も抽出し、独自翻訳を持つパック側でのみ使われるキーも削除せず保持する
  const sources = { registry: ctx.registry, project: project.config, ui: uiStringTable(), data: projectDataTexts(ctx.plugins, projectDataReader(project)), ...packTranslationScope(parsePacks(listPackSources(project.root), ctx.cast.speakers), language) };
  const r = updateTranslation(existing, language, scripts, ctx.cast.speakers, sources);
  const back = exchange.import ? applyTranslationTable(r.file, readFileSync(exchange.import, "utf8")) : null;
  mkdirSync(project.paths.lang, { recursive: true });
  // 既存ファイル先頭の $schema 指定を維持する（新規作成時は公式サイトの JSON Schema URL を付与する）
  const schema = { $schema: existing ? (existing as { $schema?: unknown }).$schema : schemaUrl("lang") };
  const withSchemaKey = (f: TranslationFile) => (schema.$schema === undefined ? f : { ...schema, ...f });
  writeFileSync(path, `${JSON.stringify(withSchemaKey(r.file), null, 2)}\n`);
  const rel = relative(project.root, path);
  console.log(en ? `${rel}: ${r.translated} of ${countEn(r.total, "item")} translated, ${r.added} added` : `${rel}: ${r.total} 行のうち翻訳済み ${r.translated}、新しく追加 ${r.added}`);
  if (r.carried || r.suggested || r.kept) {
    console.log(
      en
        ? `  Translations no longer used: ${r.carried} carried over to lines with the same source, ${r.suggested} added as suggestions to similar lines (previous), ${r.kept} kept (stale)`
        : `  使われなくなった翻訳: 同じ原文の行へ引き継ぎ ${r.carried}、近い原文の行に候補として追加 ${r.suggested}（previous）、保持 ${r.kept}（stale）`,
    );
  }
  if (r.outdated) console.log(en ? `  The source changed after translation: ${countEn(r.outdated, "item")} (the translation is still shown; export them with --changed)` : `  訳のあとで原文が変わった項目: ${r.outdated}（訳は使われ続けます。--changed で書き出せます）`);
  if (r.ui) {
    console.log(
      en
        ? `  System screen text: ${r.ui.translated} of ${countEn(r.ui.total, "item")} translated, ${r.ui.added} added${r.ui.outdated ? `, the English changed for ${r.ui.outdated}` : ""} (untranslated ones show the English)`
        : `  システム画面の文言: ${r.ui.total} 件のうち翻訳済み ${r.ui.translated}、新しく追加 ${r.ui.added}${r.ui.outdated ? `、英語が変わった ${r.ui.outdated}` : ""}（訳の無いものは英語を出します）`,
    );
  }
  if (!languages.includes(language)) console.log(en ? `Add "${language}" to languages in liminalia.json to make it selectable in the game settings (the first one is the source language)` : `liminalia.json の languages に "${language}" を追加すると、ゲームのコンフィグで選べるようになります（先頭は原文の言語）`);
  let file = r.file;
  if (back) {
    file = back.file;
    writeFileSync(path, `${JSON.stringify(withSchemaKey(file), null, 2)}\n`);
    console.log(en ? `Import: applied ${countEn(back.applied, "translation")}` : `インポート: ${back.applied} 行の翻訳を反映しました`);
    if (back.rejected.length) {
      console.log(en ? `  Not applied because the translation is malformed: ${back.rejected.length}` : `  訳の書き方が正しくないため反映しなかった行: ${back.rejected.length}`);
      for (const x of back.rejected) console.log(`    ${where(x, en)} ${x.key}: ${message(x.message, en)}`);
    }
    if (back.warnings.length) {
      console.log(en ? `  Applied, but check: ${back.warnings.length}` : `  反映したが確かめてほしい行: ${back.warnings.length}`);
      for (const x of back.warnings) console.log(`    ${where(x, en)} ${x.key}: ${message(x.message, en)}`);
    }
    if (back.changedSource) {
      console.log(
        en
          ? `  Not applied because the source differs from the current scenario: ${back.changedSource} (the file was exported before the scenario changed; export again and move the translations over)`
          : `  原文が現在のシナリオと異なるため反映しなかった行: ${back.changedSource}（シナリオの変更前にエクスポートしたファイルです。エクスポートし直して翻訳を移してください）`,
      );
      for (const key of back.changedKeys) console.log(`    ${key}`);
    }
    if (back.unknown) console.log(en ? `  Keys not in the current translation file: ${back.unknown}` : `  現在の翻訳ファイルにないキー: ${back.unknown}`);
    // 上の集計値はインポート前の状態なので、インポート反映後のデータで翻訳済み件数を再集計する
    const now = updateTranslation(file, language, scripts, ctx.cast.speakers, sources);
    console.log(en ? `  After the import: ${now.translated} of ${countEn(now.total, "item")} translated, ${now.total - now.translated} left` : `  インポートのあと: ${now.total} 行のうち翻訳済み ${now.translated}、残り ${now.total - now.translated}`);
    if (now.ui) {
      console.log(
        en
          ? `  System screen text after the import: ${now.ui.translated} of ${countEn(now.ui.total, "item")} translated, ${now.ui.total - now.ui.translated} left`
          : `  インポートのあとのシステム画面の文言: ${now.ui.total} 件のうち翻訳済み ${now.ui.translated}、残り ${now.ui.total - now.ui.translated}`,
      );
    }
  }
  if (exchange.export) {
    const options = { context: exchangeContext(scripts, ctx.registry), ...(exchange.untranslated ? { untranslated: true } : {}), ...(exchange.changed ? { changed: true } : {}), noteLanguage: en ? ("en" as const) : ("ja" as const) };
    const out = exchange.export.format === "xliff" ? translationToXliff(file, languages[0] ?? "ja", options) : `﻿${translationToCsv(file, options)}`;
    writeFileSync(exchange.export.out, out);
    const only = exchange.untranslated && exchange.changed ? (en ? ", untranslated and changed only" : "、訳の無いものと原文が変わったものだけ") : exchange.untranslated ? (en ? ", untranslated only" : "、訳の無いものだけ") : exchange.changed ? (en ? ", changed only" : "、原文が変わったものだけ") : "";
    console.log(en ? `Export: ${exchange.export.out} (${exchange.export.format === "xliff" ? "XLIFF 1.2" : "CSV"}${only})` : `エクスポート: ${exchange.export.out}（${exchange.export.format === "xliff" ? "XLIFF 1.2" : "CSV"}${only}）`);
  }
  if (exchange.count) {
    const c = translationCount(file);
    console.log(en ? `Characters (source): ${c.chars} in all (${countEn(c.lines, "item")}), ${c.untranslatedChars} untranslated (${countEn(c.untranslatedLines, "item")})` : `文字数（原文）: 全体 ${c.chars} 字（${c.lines} 項目）、未翻訳 ${c.untranslatedChars} 字（${c.untranslatedLines} 項目）`);
  }
  return true;
}

type Context = Awaited<ReturnType<typeof loadContext>>;

function readScripts(ctx: Context): Map<string, Script> {
  const scripts = new Map<string, Script>();
  for (const { name, path: file } of listScenarioFiles(ctx.project.paths.scenario)) scripts.set(name, parse(readScenarioFile(file).text, name, { speakers: ctx.cast.speakers }));
  return scripts;
}

/** インポート時に却下された訳文の位置表記（CSV の行番号または XLIFF の行番号、および訳文内の文字位置）を整形する。 */
function where(x: ExchangeRejected, en: boolean): string {
  const at = "row" in x.at ? (en ? `row ${x.at.row}` : `表の ${x.at.row} 行目`) : "line" in x.at ? (en ? `line ${x.at.line}` : `${x.at.line} 行目`) : en ? `item ${x.at.index + 1}` : `${x.at.index + 1} 番目`;
  return x.column !== undefined ? (en ? `${at} (character ${x.column} of the translation)` : `${at}（訳の ${x.column} 文字目）`) : at;
}

const message = (text: string, en: boolean) => (en ? (translateDiagnosticText(text) ?? text) : text);

/**
 * 行 ID を持たない台詞・地の文・選択肢にプロジェクト内で一意な ` #line:ID` を付与し、翻訳ファイルと voice-lock.json のキーを行 ID ベースへ移行する。
 * 構文エラーのある行には付与しない。
 */
function stampIds(ctx: Context, en: boolean): void {
  const { project } = ctx;
  // キー移行対象の翻訳ファイルと voice-lock.json はシナリオ書き換え前にすべて読み込み、パース失敗があれば一切書き込まずに中断する
  // （一部ファイルをスキップして続行すると、そのファイルだけ旧キーのまま取り残されて翻訳やボイスの紐付けが失われるため）
  const langFiles = existsSync(project.paths.lang)
    ? readdirSync(project.paths.lang)
        .filter((f) => f.endsWith(".json"))
        .map((f) => {
          const path = join(project.paths.lang, f);
          try {
            return { path, file: JSON.parse(readFileSync(path, "utf8")) as TranslationFile };
          } catch (e) {
            const why = e instanceof Error ? e.message : String(e);
            throw new Error(en ? `Can't read ${relative(project.root, path)}, so no line IDs were stamped. Fix it and try again (${why})` : `${relative(project.root, path)} を読めないので、行 ID を振りませんでした。直してから、もう一度振ってください（${why}）`);
          }
        })
    : [];
  const lock = readVoiceLock(project);
  const files = listScenarioFiles(project.paths.scenario);
  const taken = new Set<string>();
  const before = new Map<string, { path: string; text: string; script: Script }>();
  for (const { name, path } of files) {
    const text = readScenarioFile(path).text;
    const script = parse(text, name, { speakers: ctx.cast.speakers });
    for (const { id } of lineIdsOf(script)) taken.add(id);
    before.set(name, { path, text, script });
  }
  const translationMoves: KeyMove[] = [];
  const voiceMoves: KeyMove[] = [];
  let lines = 0;
  let changedFiles = 0;
  for (const [name, b] of before) {
    const r = stampLineIds(b.text, b.script, taken);
    if (r.stamped === 0) continue;
    writeFileSync(b.path, r.text);
    const after = parse(r.text, name, { speakers: ctx.cast.speakers });
    translationMoves.push(...translationKeyMoves(b.script, after, ctx.registry));
    voiceMoves.push(...voiceKeyMoves(b.script, after));
    lines += r.stamped;
    changedFiles++;
  }
  console.log(en ? `Stamped line IDs on ${countEn(lines, "line")} in ${countEn(changedFiles, "file")}` : `行 ID を ${changedFiles} ファイルの ${lines} 行に振りました`);
  // 全言語の翻訳ファイルのキーを新しい行 ID キーへ移行して保存する
  for (const { path, file } of langFiles) {
    const next = moveTranslationKeys(file, translationMoves);
    if (next !== file && JSON.stringify(next) !== JSON.stringify(file)) {
      writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
      console.log(en ? `  Moved the translation keys of ${relative(project.root, path)} to the line IDs` : `  ${relative(project.root, path)} の翻訳キーを行 ID に更新しました`);
    }
  }
  if (lock) {
    const next = moveVoiceLockKeys(lock, voiceMoves);
    if (JSON.stringify(next) !== JSON.stringify(lock)) {
      writeFileSync(project.paths.voiceLock, `${JSON.stringify(next, null, 2)}\n`);
      console.log(en ? `  Moved the keys of ${relative(project.root, project.paths.voiceLock)} to the line IDs (the numbers stay the same)` : `  ${relative(project.root, project.paths.voiceLock)} のキーを行 ID に更新しました（番号はそのまま）`);
    }
  }
}
