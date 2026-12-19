import { describe, expect, it } from "vitest";
import { PLAY_COMMANDS } from "../../lang/src/registry-play.ts";
import { combinePlugins } from "@liminalia/plugin-host";
import std from "@liminalia/std/commands";
import { SCREENS } from "./e2e/game-screen-cases.ts";

/** 完了待機（waits: true）を伴うが、プレイヤー入力待ちのゲーム画面は表示しないコマンド一覧（演出・音声の待機、システム確認ダイアログ、ストア画面など）。 */
const NOT_SCREENS = [
  // 音声再生待機とオートセーブ・オートロード
  "wait-bgm",
  "wait-se",
  "wait-voice",
  "autosave",
  "autoload",
  // システム確認ダイアログ（メニューの「終了」と同等）およびストア・アプリ連携
  "quit",
  "check-update",
  "purchase",
  "restore-purchases",
  // クリックで復帰する覗き込み演出
  "peek",
  // アニメーション・トランジション完了を待機する演出コマンド
  "image",
  "free-image",
  "blend",
  "blend-off",
  "chara-move",
  "movie",
  "stop-bg-movie",
  "wait-bg-movie",
  "stop-anim",
  "wait-anim",
  "transition",
  "wait-transition",
  "bg-place",
  "quake-decay",
  "layer-camera",
  "reset-layer-camera",
  "wait-camera",
  "layer-text",
  "motion-text",
  "html-hide",
  "chat",
  "staff-roll",
  "flipbook",
  "flash",
  "blink",
  "cutin",
  "cutin-hide",
  "chapter-card",
  "chapter-end",
];

describe("遊ぶ人の操作を待つ画面の一覧", () => {
  it("待つ命令はどれも、画面を出すもの（ブラウザで試す）か出さないものに分けてある", () => {
    const { specs } = combinePlugins([std]);
    const waiting = [...PLAY_COMMANDS, ...specs].filter((c) => c.waits).map((c) => c.name);
    const listed = new Set([...Object.keys(SCREENS), ...NOT_SCREENS]);
    // 新規の待機コマンドを追加した場合は、専用画面を持つなら SCREENS に登録し、持たないなら NOT_SCREENS に追加する
    expect(waiting.filter((n) => !listed.has(n))).toEqual([]);
    // 廃止されたコマンドが一覧に残っていないことを確認する
    expect([...listed].filter((n) => !waiting.includes(n))).toEqual([]);
  });
});
