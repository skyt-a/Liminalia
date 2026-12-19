// 演出のタイミングを調整する（タイムライン上のバーをドラッグして time の長さを変更する）
import type { Locator } from "playwright-core";
import type { Studio } from "../lib.ts";
import { tr, who } from "../howto.ts";

interface TimelineEditorView {
  state: { doc: { lines: number; line(n: number): { text: string; from: number } } };
  dispatch(spec: { selection: { anchor: number }; scrollIntoView: boolean }): void;
}

/** タイムラインで再生するページを、エディターのカーソルで指定する。 */
async function selectPage(s: Studio, text: string): Promise<void> {
  await s.view("シナリオ");
  await s.docText();
  await s.page.evaluate((text) => {
    const { __liminaliaStudioApp: app } = window as unknown as {
      __liminaliaStudioApp: { debug: { editor: TimelineEditorView & { view?: TimelineEditorView } } };
    };
    const editor = app.debug.editor.view ?? app.debug.editor;
    const doc = editor.state.doc;
    for (let i = 1; i <= doc.lines; i++) {
      const line = doc.line(i);
      if (line.text.includes(text)) {
        editor.dispatch({ selection: { anchor: line.from }, scrollIntoView: true });
        return;
      }
    }
    throw new Error(`タイムラインで開く本文がありません: ${text}`);
  }, text);
  await s.settle();
  await s.view("タイムライン");
}

/** タイムラインブロック右端のハンドルを dx ピクセル右へドラッグする。before を渡すとマウスボタンを離す前に実行する。 */
async function dragEdge(s: Studio, block: Locator, dx: number, before?: () => Promise<void>): Promise<void> {
  const p = s.page;
  const handle = block.locator(".tl-handle");
  const box = await handle.boundingBox();
  if (!box) throw new Error("帯の右端が見つかりません");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await p.mouse.move(x, y);
  await p.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await p.mouse.move(x + (dx * i) / 10, y);
    await p.waitForTimeout(30);
  }
  await p.waitForTimeout(300);
  if (before) await before();
  await p.mouse.up();
  await p.waitForTimeout(1200);
}

export default async function (s: Studio): Promise<void> {
  const p = s.page;
  // 最初のページ（BGM と背景のあとの一行目）を選んでタイムラインを開く
  await selectPage(s, tr(s, "放課後の図書室は", "After school, the library"));
  await p.waitForTimeout(2500);
  console.log(await p.locator(".tl-blk").evaluateAll((els) => els.map((e) => `${e.className} | ${e.getAttribute("title")}`).join("\n")));
  const bg = p.locator(".tl-blk", { has: p.locator(".tl-handle") }).filter({ hasText: tr(s, /library|背景/, /library|Background/) }).first();
  await bg.click();
  await p.waitForTimeout(1500);
  await s.shot("h-timeline-open", { mark: [bg, p.locator(".tl-details")], full: true });
  // 最初の目盛りから、現在の表示倍率で1秒に相当する距離を求める。
  const second = await p.locator(".tl-ruler .tl-tick").nth(1).evaluate((tick) => {
    const px = parseFloat((tick as HTMLElement).style.left);
    const seconds = parseFloat(tick.textContent ?? "");
    if (!(px > 0 && seconds > 0)) throw new Error("タイムラインの目盛りを読めません");
    return Math.round(px / seconds);
  });
  await dragEdge(s, bg, second, () => s.shot("h-timeline-drag", { mark: [bg] }));
  await s.save();
  await s.shot("h-timeline-after", { mark: [bg, p.locator(".tl-details")], full: true });
  // 動作確認（撮影なし）: タイムライン上でそのページの演出をプレビュー再生する
  await p.locator(".tl-play").click();
  await p.waitForTimeout(600);
  console.log(`再生の線が出たか: ${await p.locator(".tl-playhead:not([hidden])").count()}`);
  await p.waitForTimeout(2500);
  const bgLine = s.scenario().split("\n").find((l) => l.startsWith("@bg library"));
  if (!bgLine || !/\btime=1s(?:\s|$)/.test(bgLine)) throw new Error(`背景の長さが1秒ではありません: ${bgLine}`);
  console.log(`背景の行: ${bgLine}`);

  // シナリオの変化を見る
  await s.view("シナリオ");
  await s.shot("h-timeline-code", { mark: [p.locator(".cm-line", { hasText: "@bg library.webp" }).first()] });

  // 動作確認（撮影なし）: 立ち絵のブロックも同様にドラッグで長さを変更できることを確認する
  await selectPage(s, tr(s, "こんにちは。この図書室は", "Hello. Is this your first time"));
  await p.waitForTimeout(2500);
  console.log(await p.locator(".tl-blk").evaluateAll((els) => els.map((e) => `${e.className} | ${e.getAttribute("title")}`).join("\n")));
  const chara = p.locator(".tl-blk", { has: p.locator(".tl-handle") }).first();
  await dragEdge(s, chara, 80);
  await s.save();
  console.log(`立ち絵の行: ${s.scenario().split("\n").find((l) => l.startsWith(`@chara ${who(s, "栞")} normal`))}`);
}
