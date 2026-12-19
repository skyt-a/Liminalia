import type { Page } from "playwright-core";
import type { PlayRecording, PlayState } from "@liminalia/editor/play-recording";
import { applyPlayAction, recordingUrl, stateInPlayer, type ReplayResult } from "@liminalia/studio/play-replay";
export { applyPlayAction, recordingUrl, stateInPlayer, type ReplayResult } from "@liminalia/studio/play-replay";

/** 記録されたプレイ操作を再生する。各ステップの実行前に記録時と同じゲーム状態へ到達するまで待機し、通常のマウス・キーイベントとして入力する。 */
export async function replayPlay(page: Page, baseUrl: string, recording: PlayRecording, o: { timeout: number; stuck: number }): Promise<ReplayResult> {
  const deadline = Date.now() + o.timeout;
  const timeLeft = () => Math.max(1, Math.min(o.stuck, deadline - Date.now()));
  let steps = 0;
  let expected: PlayState | undefined;
  try {
    await page.goto(recordingUrl(baseUrl, recording), { timeout: timeLeft() });
    for (const { action, expect } of recording.steps) {
      if (Date.now() >= deadline) throw new Error("操作記録の再生時間の上限に達しました");
      expected = expect;
      const matched = await page.waitForFunction(stateInPlayer, expect, { timeout: timeLeft() });
      await matched.dispose();
      await applyPlayAction(page, action, timeLeft());
      steps++;
    }
    return { ok: true, steps, state: await page.evaluate(stateInPlayer, undefined) };
  } catch (error) {
    return { ok: false, steps, state: await page.evaluate(stateInPlayer, undefined).catch(() => {
      // ページが閉じた場合は操作のエラーを残し、状態は空にする。
      return null;
    }), ...(expected ? { expected } : {}), error: error instanceof Error ? error.message.split("\n")[0]! : String(error) };
  }
}
