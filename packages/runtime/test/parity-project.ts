import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse, voiceLines, type VoiceLock } from "@liminalia/lang";

/**
 * Web プレイヤーと各種ヘッドレス実行（lim trace / test / coverage / build --seed、Studio の現在地プレビューと全ルートテスト、VS Code のテストプレイ）で
 * 実行結果が完全に一致することを検証するための共通フィクスチャプロジェクト。各プロジェクト設定が分岐経路や最終状態に反映されるよう構成している:
 * - 自動配置（`commandDefaults.chara["auto-layout"]` と `autoLayout.enter`）: `stage.sprites` の `autoSlot`
 * - 原文言語（`languages[0]`）、章定義（`chapters`）、バージョン（`version`）、変数初期値（`variables`）: `@if` 分岐による到達行
 * - 台詞括弧除去（`ui.text.quotes`）: 台詞ページの出力文字列
 * - ボイス連番ロック（`voice-lock.json`）: 再生されるボイス番号と `stage.voice.next`
 * - CG 登録（`extra.cg`）と進捗型実績（`extra.achievements` の `goal`）: `@if` 分岐と `system` 変数
 * - カスタムエンディング種別（`endingKinds`）とエンディング連動実績（`extra.achievements` の `endings`）: `system.achievements`
 * ブラウザ実機で実行した場合も `PARITY_PAGES` の順に出力され、`PARITY_STATE` の状態で終了する（web/test/e2e/headless-parity.test.ts）。
 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");

export const PARITY_SCENARIO = [
  "# top",
  "@bg hill_dusk.webp time=0ms",
  "@window show time=0ms",
  '@voice-auto アカリ pattern="akari/{n:3}.ogg"',
  "@chara アカリ time=0ms",
  "@chara ソウ time=0ms",
  "はじまり。",
  '@if lang() == "ja"',
  "日本語の道。",
  "@end",
  '@if chapter() == "c1"',
  "一章の道。",
  "@end",
  '@if save.version == "1.0.0"',
  "版の道。",
  "@end",
  "@if game.flag",
  "初期値の道。",
  "@end",
  "アカリ「括弧の台詞。」",
  "アカリ「二つ目の台詞。」",
  "@bg hill_night.webp time=0ms",
  '@if system.cg_unlocked["hill_night.webp"] == true',
  "CG の道。",
  "@end",
  "@achieve-progress star add=2",
  '@if system.achievements["star"] != null',
  "実績の道。",
  "@end",
  "おわり。",
  "@title-screen ending=special",
  "",
  "# after",
  "@set temp.loaded = true",
  "@return",
  "",
].join("\n");

/** 期待される出力ページのテキスト列（話者付き台詞は外側の括弧が除去された文字列）。 */
export const PARITY_PAGES = ["はじまり。", "日本語の道。", "一章の道。", "版の道。", "初期値の道。", "括弧の台詞。", "二つ目の台詞。", "CG の道。", "実績の道。", "おわり。"];

/** テスト用の固定ボイス番号（単純連番の 1, 2 ではなく 7, 12 に固定）。 */
export const PARITY_VOICES = [7, 12];

/** 完走後に期待されるランタイム状態（立ち絵の自動配置スロット、次ボイス番号、解放済み CG・実績）。 */
export const PARITY_STATE = {
  slots: { アカリ: { index: 1, count: 2 }, ソウ: { index: 0, count: 2 } },
  nextVoice: 13,
  cg: { "hill_night.webp": true },
  achievements: ["ends", "star"],
};

/** フィクスチャ用のプロジェクト設定（標準テンプレートの liminalia.json にマージする内容）。 */
export const PARITY_CONFIG = {
  saves: { migrations: [] },
  entry: "xa",
  version: "1.0.0",
  languages: ["ja", "en"],
  chapters: [{ id: "c1", title: "一章", files: ["xa"] }],
  commandDefaults: { chara: { "auto-layout": true } },
  autoLayout: { enter: "start" },
  ui: { text: { quotes: "strip" }, choice: { position: "inline" } },
  variables: { "game.flag": true },
  afterLoad: "xa#after",
  endingKinds: { special: "特別" },
  extra: {
    cg: [{ id: "night", images: ["hill_night.webp"] }],
    achievements: [
      { id: "star", title: "星", goal: 2 },
      { id: "ends", title: "特別な終わり", endings: "special", goal: 1 },
    ],
  },
};

/** 上記フィクスチャの出力と一致することを検証する `.limtest` シナリオテスト定義。 */
export const PARITY_TEST = [
  "# 遊ぶ側と同じ",
  "from xa",
  ...PARITY_PAGES.map((p) => `expect text "${p}"`),
  'expect not text "「括弧の台詞。」"',
  "expect ending special",
  'expect system.achievements["ends"] != null',
  "",
].join("\n");

/** 標準テンプレートを `dir` へコピーし、パリティ検証用のシナリオ・設定・`voice-lock.json` を書き込む（元のサンプルシナリオとテストは除去）。 */
export function writeParityProject(dir: string): void {
  cpSync(TEMPLATE, dir, { recursive: true });
  rmSync(join(dir, "scenario"), { recursive: true, force: true });
  rmSync(join(dir, "tests"), { recursive: true, force: true });
  mkdirSync(join(dir, "scenario"), { recursive: true });
  mkdirSync(join(dir, "tests"), { recursive: true });
  writeFileSync(join(dir, "scenario", "xa.lim"), PARITY_SCENARIO);
  writeFileSync(join(dir, "tests", "xa.limtest"), PARITY_TEST);
  const config = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as Record<string, unknown>;
  const defaults = (config.commandDefaults ?? {}) as Record<string, unknown>;
  writeFileSync(join(dir, "liminalia.json"), JSON.stringify({ ...config, ...PARITY_CONFIG, commandDefaults: { ...defaults, ...PARITY_CONFIG.commandDefaults } }, null, 2));
  const cast = JSON.parse(readFileSync(join(dir, "cast.json"), "utf8")) as { speakers: string[] };
  const lines = voiceLines(parse(PARITY_SCENARIO, "xa", { speakers: cast.speakers })).filter((l) => l.speaker === "アカリ");
  const lock: VoiceLock = { lines: Object.fromEntries(lines.map((l, i) => [l.key, { speaker: l.speaker, n: PARITY_VOICES[i]!, source: l.source }])) };
  writeFileSync(join(dir, "voice-lock.json"), `${JSON.stringify(lock, null, 2)}\n`);
}
