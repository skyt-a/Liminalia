import { describe, expect, it } from "vitest";
import { Runtime } from "../src/index.ts";

const speakers = ["ユイ"];

interface Setup {
  events: string[];
  clicks: (() => void)[];
  host: {
    loadSource: () => Promise<string>;
    present: (e: { type: string; name?: string }) => Promise<void>;
    waitClick: () => Promise<void>;
    choose: () => Promise<number>;
  };
}

/** クリック待ちを手動解除できるテスト用 Host を構築し、送出されたコマンド名を順番に記録する。 */
function setup(src: string): Setup {
  const events: string[] = [];
  const clicks: (() => void)[] = [];
  const host = {
    loadSource: async () => src,
    present: async (e: { type: string; name?: string }) => {
      if (e.type === "command") events.push(e.name ?? "");
    },
    waitClick: () => new Promise<void>((resolve) => clicks.push(resolve)),
    choose: async () => 0,
  };
  return { events, clicks, host };
}

const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("本文中の命令の after=（ページの開始からの時間で実行）", () => {
  it("時間が来るまで実行せず、本文の流れは止めない", async () => {
    const { events, clicks, host } = setup("ユイ「一{@se a.ogg after=60ms}二{@se b.ogg}三」");
    const run = new Runtime(host, { speakers }).start("a");
    // 文字送りが完了してクリック待ちに入った時点では、`after=` 指定のコマンドはまだ発火しておらず、
    // `after=` 未指定のコマンド（`se b.ogg`）のみインライン走査中に即時実行されている
    while (clicks.length === 0) await tick(5);
    expect(events.filter((n) => n === "se")).toEqual(["se"]);
    await tick(90);
    // 指定時間経過後に `after=` の予約コマンドも実行される
    expect(events.filter((n) => n === "se")).toEqual(["se", "se"]);
    clicks[0]!();
    await run;
  });

  it("時間の過ぎた命令は流れの中でそのまま実行する", async () => {
    const { events, clicks, host } = setup("ユイ「{@se a.ogg after=0ms}{@se b.ogg}」");
    const run = new Runtime(host, { speakers }).start("a");
    while (clicks.length === 0) await tick(5);
    expect(events.filter((n) => n === "se")).toEqual(["se", "se"]);
    clicks[0]!();
    await run;
  });

  it("ページを送ると残った予約は捨てる", async () => {
    const { events, clicks, host } = setup("ユイ「{@se a.ogg after=200ms}」\n二。");
    const run = new Runtime(host, { speakers }).start("a");
    while (clicks.length === 0) await tick(5);
    clicks[0]!();
    // ページ送り後は未発火のタイマーがキャンセルされ、指定時間が経過しても実行されない
    await tick(260);
    expect(events).not.toContain("se");
    while (clicks.length === 0) await tick(5);
    for (const c of clicks) c();
    await run;
  });

  it("fastHeadless では時間を置けず、その場で実行する", async () => {
    const events: string[] = [];
    const host = {
      loadSource: async () => "ユイ「{@se a.ogg after=5000ms}{@se b.ogg}」",
      present: async (e: { type: string; name?: string }) => {
        if (e.type === "command") events.push(e.name ?? "");
      },
      waitClick: async () => {},
      choose: async () => 0,
    };
    await new Runtime(host, { speakers, fastHeadless: true }).start("a");
    expect(events.filter((n) => n === "se")).toEqual(["se", "se"]);
  });
});
