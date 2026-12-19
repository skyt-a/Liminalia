import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright-core";
import { STUDIO_API } from "@liminalia/editor/protocol";
import { RECORDING_FORMAT, type PlayRecording } from "@liminalia/editor/play-recording";
import { replayPlay } from "../../../cli/src/play-replay.ts";
import { renderPlayFrames } from "../../../cli/src/play-frames.ts";
import { inspectScreenLayout } from "@liminalia/editor/screen-layout";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

const scenario = `@text-speed 0ms
@bg hill_dusk.webp grade=night
@audio-mix indoors
@se chime.wav bus=ambience channel=3 loop=true
@lighting 65
@light lamp x=600 y=300
最初のページ。
@audio-mix none
@lighting-off
@bg color=#001a25
次のページ。
`;

describe.skipIf(!e2e)("プレイヤーの操作再生と演出", { timeout: 60_000 }, () => {
  let project: TestProject;
  let browser: Browser;
  const viewport = { width: 1280, height: 720 };
  const recording = (steps: PlayRecording["steps"]): PlayRecording => ({
    format: RECORDING_FORMAT, version: 1, project: "hoshi_wo_matsu_oka", viewport, start: "a", autostart: true, steps,
  });
  beforeAll(async () => {
    project = await startProject({
      scenario: { a: scenario },
      config: { entry: "a", ui: { screen: { portraitReader: true }, sound: { mixes: { indoors: { ambience: { volume: 25, lowpass: 1100 } } } } } },
    });
    browser = (await browsers())[0]!.browser;
  });
  afterAll(async () => {
    await browser?.close();
    await project?.close();
  });

  it("操作テストからセーブ、移動、ロードを行い、背景色調と音声ミックスと光を復元する", async () => {
    const page = await browser.newPage({ viewport });
    try {
      const r = await replayPlay(page, project.url, recording([
        { action: { type: "key", key: "Escape" }, expect: { pages: 1, waiting: true } },
        { action: { type: "role", role: "save", index: 0 }, expect: { screen: "menu" } },
        { action: { type: "role", role: "pick", index: 0 }, expect: { screen: "save" } },
        { action: { type: "key", key: "Escape" }, expect: { screen: "save" } },
        { action: { type: "key", key: "Enter" }, expect: { screen: null, pages: 1, waiting: true } },
        { action: { type: "key", key: "Escape" }, expect: { screen: null, pages: 2, waiting: true } },
        { action: { type: "role", role: "load", index: 0 }, expect: { screen: "menu" } },
        { action: { type: "role", role: "pick", index: 0 }, expect: { screen: "load" } },
        { action: { type: "role", role: "ok", index: 0 }, expect: { screen: "confirm" } },
        { action: { type: "expect" }, expect: { screen: null, background: "hill_dusk.webp", waiting: true } },
      ]), { timeout: 25_000, stuck: 4000 });
      expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
      expect(await page.locator("img[data-bg]").getAttribute("data-grade")).toBe("night");
      expect(await page.locator(".lm-lighting").count()).toBe(1);
      expect(await page.evaluate(() => window.__liminalia!.runtime()?.state.stage)).toMatchObject({ audioMix: "indoors", loopingSe: { 3: { ambience: true } } });
      await page.waitForFunction(() => window.__liminalia!.host.audio.context.state === "running");
      expect(await page.evaluate("window.__liminalia.host.audio.mix.ambience.gain.gain.value")).toBeCloseTo(0.25);
    } finally {
      await page.close();
    }
  });

  it("Studio に取り込んだ操作記録を専用プレイヤーで再現する", async () => {
    const through = recording([
      { action: { type: "key", key: "Enter" }, expect: { pages: 1, waiting: true } },
      { action: { type: "expect" }, expect: { pages: 2, waiting: true, background: null } },
    ]);
    const data = { kind: "liminalia-feedback", project: through.project, at: { file: "a", line: 11 }, body: "検証用の指摘", time: new Date(0).toISOString(), recording: through };
    const base = new URL(STUDIO_API + "/reviews/", project.studioUrl);
    const post = (path: string, value: unknown) => fetch(new URL(path, base), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) });
    const imported = await post("import", { files: [{ name: "feedback.json", data }] });
    expect(imported.status, await imported.clone().text()).toBe(200);
    const { list } = await imported.json() as { list: { threads: [{ id: string }] } };
    const reproduced = await post("replay", { id: list.threads[0].id });
    expect(reproduced.status, await reproduced.clone().text()).toBe(200);
    expect(await reproduced.json()).toMatchObject({ ok: true, steps: 2, state: { pages: 2 }, shot: expect.stringMatching(/^data:image\/png;base64,/) });
  });

  it("端末の向きに合わせて読む画面を切り替え、ページを維持する", async () => {
    const page = await browser.newPage({ viewport });
    try {
      await page.goto(`${project.url}?start=a&autostart=1`);
      await page.waitForFunction(() => window.__liminalia?.host.waiting === true);
      const before = await page.locator(".message .text").textContent();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator(".stage.lm-portrait-reader").waitFor();
      expect(await page.locator(".message .text").textContent()).toBe(before);
      await page.keyboard.press("Escape");
      await page.locator(".lm-menu").waitFor();
      await page.setViewportSize({ width: 844, height: 390 });
      await page.locator(".stage.lm-portrait-reader").waitFor({ state: "detached" });
      await page.locator(".lm-menu").waitFor();
    } finally {
      await page.close();
    }
  });

  it("画面の重なりと範囲外の操作要素を区別する", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`<style>.stage { position: relative; width: 400px; height: 300px; } button { position:absolute; width:88px; height:40px; }</style><main class="stage"><button style="left:4px;top:4px">A</button><button style="left:20px;top:6px">B</button><button style="left:390px;top:160px">C</button></main>`);
      expect(await page.evaluate(inspectScreenLayout)).toEqual([{ kind: "overlap", label: "B", other: "A" }, { kind: "outside", label: "C" }]);
    } finally {
      await page.close();
    }
  });

  it("入力手順から連番画像と実際に音が入った WAV を生成する", async () => {
    const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
    const out = mkdtempSync(join(tmpdir(), "liminalia-frames-"));
    try {
      const r = await renderPlayFrames(page, project.url, recording([
        { action: { type: "expect" }, expect: { pages: 1, waiting: true }, hold: 650 },
      ]), { path: out, fps: 10, timeout: 8000, stuck: 5000 });
      expect(r.frames).toBeGreaterThanOrEqual(7);
      expect(readFileSync(join(out, "frames", "000001.png")).subarray(1, 4).toString()).toBe("PNG");
      const audio = readFileSync(join(out, "audio.wav"));
      expect(audio.subarray(0, 4).toString()).toBe("RIFF");
      expect(audio.subarray(44).some((value) => value !== 0)).toBe(true);
    } finally {
      await page.close();
      rmSync(out, { recursive: true, force: true });
    }
  });
});
