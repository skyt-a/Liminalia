import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CHOICE_OPTION, CORE_COMMANDS, type CommandSpec, type Diagnostic } from "@liminalia/lang";
import { combinePlugins } from "@liminalia/plugin-host";
import std from "@liminalia/std/commands";
import { runCheck } from "../src/commands/check.ts";

/**
 * 各コマンドの英語サンプルコード（exampleEn）が lim check をパスするか検証するテスト。
 * テスト用プロジェクトは templates/default をコピーし、cast.json のキャラクター ID を英語（アカリ → Akari、ソウ → Sou）に変換して構築する
 * （公式サイトの英語版リファレンスでは逆に英語 ID をテンプレート側の日本語 ID に置換してプレビュー再生している）。
 * 英語サンプル内のアセット名は templates/default に実在するもののみを使用する（ボイス自動連番の pattern は実ファイル不要）。
 * 各サンプルはコマンド名のラベル配下に配置し、直前に背景・Akari の立ち絵・@kanim 用のキーフレーム（sway）をセットアップする。
 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
/** テンプレートのキャラクター ID → 英語サンプル用 ID の対応表。 */
const RENAME: Readonly<Record<string, string>> = { アカリ: "Akari", ソウ: "Sou" };
const STAGE = ["@bg hill_dusk.webp", "@chara Akari normal at=center", '@keyframe sway frames="0% rotate=0; 50% rotate=8 x=12; 100% rotate=0"'];

const { specs: stdSpecs } = combinePlugins([std]);
const withExample = [...CORE_COMMANDS, CHOICE_OPTION, ...stdSpecs].filter((c): c is CommandSpec & { exampleEn: string } => c.exampleEn !== undefined);

let dir: string;
let diagnostics: Diagnostic[] = [];
/** コマンド名ごとの ref.lim 内での行範囲。 */
const ranges = new Map<string, [number, number]>();

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "liminalia-example-en-"));
  cpSync(TEMPLATE, dir, { recursive: true });
  const cast = JSON.parse(readFileSync(join(dir, "cast.json"), "utf8")) as { speakers: string[]; cast: Record<string, unknown> };
  cast.cast = Object.fromEntries(Object.entries(cast.cast).map(([who, entry]) => [RENAME[who] ?? who, entry]));
  cast.speakers = cast.speakers.map((who) => RENAME[who] ?? who);
  expect(Object.keys(cast.cast)).toEqual(["Akari", "Sou"]);
  writeFileSync(join(dir, "cast.json"), JSON.stringify(cast, null, 2));
  // テンプレートの既存シナリオは日本語キャラクター ID で書かれているため、最小限のエントリシナリオに置き換える
  rmSync(join(dir, "scenario"), { recursive: true });
  mkdirSync(join(dir, "scenario"));
  writeFileSync(join(dir, "scenario/start.lim"), "@bg hill_dusk.webp\n@stop\n");

  const out = ["@stop"];
  for (const c of withExample) {
    const example = c === CHOICE_OPTION ? ["@choice", c.exampleEn, "- Go back -> #market", "@end"] : c.exampleEn.split("\n");
    const start = out.length + 1;
    out.push("", `# ex_${c.name}`, ...STAGE, ...example, "@stop");
    ranges.set(c.name, [start, out.length]);
  }
  // @choice サンプルのジャンプ先 #door と、@html サンプルの data-jump="#market" 用の遷移先ラベル
  out.push("", "# door", "@stop", "", "# market", "@stop", "");
  writeFileSync(join(dir, "scenario/ref.lim"), out.join("\n"));
  // @dialog サンプルの target=title 用の遷移先シナリオファイル
  writeFileSync(join(dir, "scenario/title.lim"), "@bg hill_morning.webp\n@stop\n");

  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    await runCheck(dir, true);
    diagnostics = (JSON.parse(String(log.mock.calls[0]![0])) as { diagnostics: Diagnostic[] }).diagnostics;
  } finally {
    log.mockRestore();
  }
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("コマンドの英語の例", () => {
  it("例に日本語がある組み込みと標準のコマンドに英語の例がある（数は englishGaps でも見る）", () => {
    expect(withExample.map((c) => c.name)).toEqual(expect.arrayContaining(["chara", "face", "choice", "chara-move", "html", "staff-roll", "notify"]));
    expect(withExample.length).toBeGreaterThanOrEqual(27);
  });

  it("英語の例は、人物の ID を英語にしたひな形で lim check のエラーも警告も出さない（ひな形に無い素材も指さない）", () => {
    const problems = diagnostics
      // 非表示系コマンドのサンプル（@cutin-hide key など）はサンプル外で表示した名前を参照するため、hide-name-unknown は除外する
      .filter((d) => d.severity !== "info" && d.code !== "hide-name-unknown")
      .map((d) => {
        const hit = d.file === "ref" ? [...ranges].find(([, [a, b]]) => d.line >= a && d.line <= b)?.[0] : undefined;
        return `${hit ? `@${hit}` : `${d.file}:${d.line}`} ${d.code}: ${d.message}`;
      });
    expect(problems).toEqual([]);
  });
});
