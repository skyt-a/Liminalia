import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Page } from "playwright-core";
import type { PlayRecording } from "@liminalia/editor/play-recording";
import { applyPlayAction, recordingUrl, stateInPlayer } from "./play-replay.ts";
import { installOfflineAudio, writeOfflineAudio } from "./offline-play-audio.ts";

/** 実時間の画面キャプチャに依存せず、ゲーム内の仮想クロックを 1 フレームずつ進めて連番フレームと音声をレンダリングする。 */
export async function renderPlayFrames(page: Page, baseUrl: string, recording: PlayRecording, options: { path: string; fps: number; timeout: number; stuck: number }): Promise<{ out: string; frames: number; fps: number }> {
  const { fps } = options;
  const seconds = Math.min(300, options.timeout / 1000);
  const rate = 48_000;
  const maxFrames = Math.floor(seconds * fps);
  const out = resolve(options.path);
  mkdirSync(out, { recursive: true });
  if (readdirSync(out).length) throw new Error("コマの書き出し先には空のフォルダを指定してください");
  const files = join(out, "frames");
  mkdirSync(files);
  await page.addInitScript(installOfflineAudio, { seconds, rate });
  const base = new Date("2000-01-01T00:00:00Z");
  await page.clock.install({ time: base });
  await page.clock.pauseAt(new Date(+base + 1000));
  const cdp = await page.context().newCDPSession(page);
  await page.goto(recordingUrl(baseUrl, recording), { timeout: options.stuck });
  await page.evaluate(() => {
    const state = (window as unknown as { __liminaliaOffline: { animations?: WeakMap<Animation, number> } }).__liminaliaOffline;
    state.animations = new WeakMap();
  });
  let frames = 0;
  const frame = async () => {
    if (frames >= maxFrames) throw new Error("コマの書き出し時間の上限に達しました");
    const before = Math.round(frames * 1000 / fps);
    const after = Math.round((frames + 1) * 1000 / fps);
    await page.evaluate((time) => {
      const state = (window as unknown as { __liminaliaOffline: { time: number } }).__liminaliaOffline;
      state.time = time;
    }, after);
    await page.clock.runFor(after - before);
    await page.evaluate((now) => {
      if (document.querySelector(".stage video[src]")) throw new Error("動画を含む演出は通常の録画で書き出してください");
      const state = (window as unknown as { __liminaliaOffline: { animations: WeakMap<Animation, number> } }).__liminaliaOffline;
      for (const animation of document.getAnimations()) {
        if (animation.playState === "finished" || animation.playState === "idle") continue;
        const start = state.animations.get(animation) ?? now;
        if (!state.animations.has(animation)) {
          animation.pause();
          state.animations.set(animation, start);
        }
        const end = animation.effect?.getComputedTiming().endTime ?? Infinity;
        animation.currentTime = now - start;
        if (typeof end === "number" && Number.isFinite(end) && now - start >= end) animation.finish();
      }
    }, after);
    const shot = await cdp.send("Page.captureScreenshot", { format: "png", fromSurface: true });
    frames++;
    writeFileSync(join(files, `${String(frames).padStart(6, "0")}.png`), Buffer.from(shot.data, "base64"), { flag: "wx" });
  };

  for (const [index, step] of recording.steps.entries()) {
    const until = Date.now() + options.stuck;
    const maxWait = Math.ceil(options.stuck * fps / 1000);
    let waited = 0;
    while (!(await page.evaluate(stateInPlayer, step.expect))) {
      if (Date.now() >= until || waited >= maxWait) throw new Error(`ステップ ${index + 1} で期待した状態に到達しませんでした`);
      await frame();
      waited++;
    }
    await applyPlayAction(page, step.action, options.stuck);
    for (let n = 0; n < Math.ceil((step.hold ?? (step.action.type === "expect" ? 500 : 100)) * fps / 1000); n++) await frame();
  }
  await writeOfflineAudio(page, join(out, "audio.wav"), frames / fps, rate);
  writeFileSync(join(out, "render.json"), `${JSON.stringify({ frames, fps, audio: "audio.wav" }, null, 2)}\n`, { flag: "wx" });
  return { out, frames, fps };
}
