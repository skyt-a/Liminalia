import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "@liminalia/lang";
import { loadProject, stdWebFeatures, stdWebFeaturesOf } from "../src/index.ts";

/**
 * ビルド時に初期バンドルへ含める標準コマンドの Web 描画機能（stdWebFeatures）の抽出テスト。
 * シナリオの行コマンド、本文・選択肢内のインラインコマンド、@if / @define 内、カスタムプラグインコード内の文字列参照、ui.chat.dialogue、
 * data/archive.json（メニュー、おまけ、@open-screen archive から開く図鑑）を網羅し、下書きシナリオやプラグインのテストファイルは除外することを確認する。
 */

const write = (path: string, text: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};

describe("作品が使う標準の命令の描画の部品", () => {
  const dir = mkdtempSync(join(tmpdir(), "liminalia-std-features-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("台本、プラグイン、設定、データから拾い、使わない部品は入れない", () => {
    write(join(dir, "liminalia.json"), JSON.stringify({ id: "t", title: "t", entry: "start", plugins: ["./plugins/storm"] }));
    // 行コマンド（particle）、本文内コマンド（oneshot）、選択肢内コマンド（manga）、@if 内（hud）、@define 内（effect）
    write(
      join(dir, "scenario", "start.lim"),
      [
        "@particles snow",
        "雪が降る。{@flash color=#ffffff}光った。",
        "@choice",
        "- 走る{@speedlines focus} -> #run",
        "- 待つ -> #run",
        "@end",
        "# run",
        "@if (game.night)",
        '  @hud-text clock text="夜"',
        "@end",
        "@define storm()",
        "  @effect ripple",
        "@end",
      ].join("\n"),
    );
    // 下書きシナリオはビルド対象外のため走査しない
    write(join(dir, "scenario", "draft.lim"), "// lim: draft\n@staff-roll credits.txt\n");
    // 図鑑データ（メニュー、おまけ、@open-screen archive から参照）
    write(join(dir, "data", "archive.json"), JSON.stringify({ entries: [] }));
    // プラグインが Web 描画側から host.present で呼び出すコマンド（chapter-card）。エントリ（"./web"）から import で到達可能なコードのみ走査し、
    // テストや未参照ファイルはビルド成果物に含まれないため除外する
    write(join(dir, "plugins", "storm", "package.json"), JSON.stringify({ name: "storm", version: "0.0.0", type: "module", exports: { "./web": "./src/web.ts" } }));
    write(join(dir, "plugins", "storm", "src", "web.ts"), 'import { card } from "./card.js";\nexport default { name: "storm", setup(host) { card(host); } };\n');
    write(join(dir, "plugins", "storm", "src", "card.ts"), 'export const card = (host) => void host.present({ type: "command", name: "chapter-card", args: {}, wait: false, stage: host.stageNow });\n');
    write(join(dir, "plugins", "storm", "src", "unused.ts"), 'export const name = "map-choice";\n');
    write(join(dir, "plugins", "storm", "test", "web.test.ts"), 'const name = "investigate";\n');
    const project = loadProject(dir);
    expect(stdWebFeatures(project)).toEqual(["chapter", "archive", "effect", "hud", "manga", "oneshot", "particles"]);
  });

  it("本文をチャットに積む作品（ui.chat.dialogue。言語ごとの ui.languages も）はチャットを読む。何も使わなければ空", () => {
    const empty = mkdtempSync(join(tmpdir(), "liminalia-std-features-empty-"));
    try {
      const scripts = [parse("@bg hill.png\n本文。\n", "a")];
      expect(stdWebFeaturesOf({ scripts, dataDir: join(empty, "data"), plugins: [] })).toEqual([]);
      expect(stdWebFeaturesOf({ scripts, ui: { chat: { dialogue: true } }, dataDir: join(empty, "data"), plugins: [] })).toEqual(["chat"]);
      expect(stdWebFeaturesOf({ scripts, ui: { languages: { en: { chat: { dialogue: true } } } }, dataDir: join(empty, "data"), plugins: [] })).toEqual(["chat"]);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});
