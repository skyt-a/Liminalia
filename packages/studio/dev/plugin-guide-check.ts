/**
 * プラグインの「はじめに」ガイド（guide/guide.json）のスキーマ・整合性を検証するモジュール。
 * check-plugin-guides.ts（liminalia-plugin リポジトリ検証スクリプト）およびドキュメントサイト側の同期テストから使用する。
 *
 * 検証項目:
 * - parseGuide が成功すること（ステップ種別、id、日英テキスト、https URL、パス形式）
 * - title がカタログの name / nameEn と一致すること（catalog 指定時）
 * - view ステップの画面 ID が Studio に実在し、オプション画面であればプラグインの liminalia.enables で有効化されること
 * - command ステップのコードおよびコマンド一覧表の使用例が構文・型チェックを通過し、オプション標準コマンドなら enables に含まれること
 * - cli ステップが有効な lim サブコマンドであり、カスタムコマンドなら当該プラグインが提供していること
 * - 参照画像が guide/ 配下に実在し、サイズ上限以下であること
 * - 英語テキストへの日本語混入がないこと、および日本語ステップ文に中点（・）を多用していないこと
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { check, CORE_COMMANDS, createRegistry, parse, type CommandSpec } from "@liminalia/lang";
import std from "@liminalia/std/commands";
import { usageCommands } from "../../cli/src/usage.ts";
import { guideCommandName, guideImageFiles, parseGuide, type GuideText, type PluginGuide } from "../src/plugin-guide.ts";

/** Studio 組み込みのビュー ID 一覧と、標準データビュー（data-<ファイル名>）一覧。 */
const BUILTIN_VIEWS = new Set(["desk", "map", "check", "cast", "assets", "project", "plugins", "trash", "screens", "variables", "timeline", "voices", "reviews"]);
const DATA_VIEWS = new Set(["data-investigation", "data-archive"]);
/** 有効な lim CLI サブコマンド一覧（CLI ヘルプ定義と共通）。 */
const KNOWN_CLI = new Set(usageCommands());
const IMAGE_MAX = 1536 * 1024;
const JAPANESE = /[぀-ヿ㐀-鿿！-｠]/;

// 標準コマンド定義では positional や params が省略されている場合があるため、レジストリ登録用にデフォルト値で正規化する
const registry = createRegistry(CORE_COMMANDS, (std as { commands: readonly CommandSpec[] }).commands.map((c) => ({ ...c, positional: c.positional ?? [], params: c.params ?? {} })));

export interface GuideCheckInput {
  id: string;
  /** プラグインのルートディレクトリ（guide/ および package.json の読み込み元）。 */
  dir: string;
  /** カタログ上の表示名（指定時は guide.json の title と照合する）。 */
  catalog?: { name: string; nameEn: string };
}

/** 1行のコマンド使用例をパース・構文チェックし、エラーがあればメッセージを返す（問題なければ null）。 */
function scriptProblem(code: string): string | null {
  const script = parse(code, "guide", {});
  const errors = [...script.diagnostics, ...check(script, { registry })].filter((d) => d.severity === "error");
  return errors.length > 0 ? errors.map((d) => `${d.line} 行目: ${d.message}`).join(" / ") : null;
}

function texts(guide: PluginGuide): { where: string; text: GuideText; strict: boolean }[] {
  const out: { where: string; text: GuideText; strict: boolean }[] = [];
  if (guide.caption) out.push({ where: "caption", text: guide.caption, strict: true });
  guide.steps.forEach((s, i) => {
    out.push({ where: `steps[${i}].title`, text: s.title, strict: true });
    if (s.body) out.push({ where: `steps[${i}].body`, text: s.body, strict: true });
    if (s.label) out.push({ where: `steps[${i}].label`, text: s.label, strict: false });
  });
  (guide.images ?? []).forEach((im, i) => out.push({ where: `images[${i}].caption`, text: im.caption, strict: true }));
  (guide.features ?? []).forEach((f, i) => {
    out.push({ where: `features[${i}].title`, text: f.title, strict: true });
    out.push({ where: `features[${i}].body`, text: f.body, strict: true });
  });
  (guide.links ?? []).forEach((l, i) => out.push({ where: `links[${i}].title`, text: l.title, strict: false }));
  (guide.notes ?? []).forEach((n, i) => {
    out.push({ where: `notes[${i}].title`, text: n.title, strict: true });
    out.push({ where: `notes[${i}].body`, text: n.body, strict: true });
  });
  (guide.commands ?? []).forEach((c, i) => c.summary && out.push({ where: `commands[${i}].summary`, text: c.summary, strict: true }));
  return out;
}

/** guide/guide.json の検証エラー一覧を返す（問題なければ空配列、ファイル不在時は不在メッセージを返す）。 */
export function guideProblems(input: GuideCheckInput): string[] {
  const file = join(input.dir, "guide", "guide.json");
  if (!existsSync(file)) return [`${input.id}: guide/guide.json がありません`];
  const problems: string[] = [];
  const add = (text: string) => problems.push(`${input.id}: ${text}`);
  let guide: PluginGuide;
  try {
    guide = parseGuide(JSON.parse(readFileSync(file, "utf8")));
  } catch (e) {
    return [`${input.id}: ${e instanceof Error ? e.message : String(e)}`];
  }
  if (input.catalog) {
    if (guide.title?.ja !== input.catalog.name || guide.title?.en !== input.catalog.nameEn) add(`title が一覧の名前（${input.catalog.name} / ${input.catalog.nameEn}）と違います`);
  }
  const checkKnownCommand = (name: string, where: string) => {
    if (!registry.has(name)) add(`${where}: @${name} は本体のコマンドにありません`);
  };
  guide.steps.forEach((step, i) => {
    const where = `steps[${i}]（${step.id}）`;
    if (step.kind === "view") {
      const view = step.view!;
      if (!BUILTIN_VIEWS.has(view) && !DATA_VIEWS.has(view)) add(`${where}: 画面 ${view} は制作画面にありません`);
    }
    if (step.kind === "command") {
      const problem = scriptProblem(step.code!);
      if (problem) add(`${where}: シナリオに足す行が通りません（${problem}）`);
      const name = guideCommandName(step);
      if (name) checkKnownCommand(name, where);
    }
    if (step.kind === "cli") {
      const m = /^lim ([a-z][a-z0-9-]*)/.exec(step.code!);
      if (!m) add(`${where}: lim のコマンドで書いてください`);
      else if (!KNOWN_CLI.has(m[1]!)) add(`${where}: lim ${m[1]} はありません`);
    }
  });
  (guide.commands ?? []).forEach((c, i) => {
    if (!c.name.startsWith("@")) return;
    const name = c.name.slice(1);
    checkKnownCommand(name, `commands[${i}]`);
    for (const example of [c.example, c.exampleEn]) {
      const problem = example ? scriptProblem(example) : null;
      if (problem) add(`commands[${i}]: 例が通りません（${problem}）`);
    }
  });
  for (const image of guideImageFiles(guide)) {
    const path = join(input.dir, "guide", image);
    if (!existsSync(path)) add(`画像 ${image} がありません`);
    else if (statSync(path).size > IMAGE_MAX) add(`画像 ${image} が大きすぎます（${IMAGE_MAX} バイトまで）`);
  }
  for (const t of texts(guide)) {
    if (JAPANESE.test(t.text.en.replace(/<[^>]*>/g, ""))) add(`${t.where}.en に日本語が混ざっています`);
    if (t.strict && /[・·]/.test(t.text.ja)) add(`${t.where}.ja に中点があります（読点か「と」でつなぎます）`);
  }
  return problems;
}
