import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TEST_PLAY_FROM_STUDIO, testPlayNotice } from "@liminalia/studio/protocol";
import { BAD, FROM_PLAY_OK, FROM_STUDIO_OK } from "../../studio/test/fixtures/test-play-notices.ts";
import { STUDIO_TEST_PLAY, TEST_PLAY_COMMAND, TEST_PLAY_REPLY, TEST_PLAY_SEND, testPlayMessage, testPlayReply } from "../src/shared/test-play.ts";

/** テストプレイウィンドウからメインプロセス経由で Studio ウィンドウへ送る IPC ブリッジ（該当ページのシナリオジャンプ、実行時エラー、レビューコメント、メニュー操作）と応答のテスト。 */

const main = (name: string) => readFileSync(join(import.meta.dirname, "../src/main", name), "utf8");

describe("テストプレイからの知らせ", () => {
  it("決まった形だけを受け、余分な項目は落とす", () => {
    for (const { raw, out } of FROM_PLAY_OK) expect(testPlayMessage(raw), JSON.stringify(raw)).toEqual(out);
  });

  it("形の違うものは受けない（制作画面へ渡さない）", () => {
    for (const bad of BAD) expect(testPlayMessage(bad), JSON.stringify(bad)).toBeNull();
  });

  it("制作画面が返す種類（返事、コメントの数）は、テストプレイからは受けない", () => {
    for (const { raw } of FROM_STUDIO_OK) expect(testPlayMessage(raw), JSON.stringify(raw)).toBeNull();
  });

  it("制作画面からテストプレイへ返すのは、受けたことの返事と、未解決のコメントの数だけ", () => {
    for (const { raw, out } of FROM_STUDIO_OK) expect(testPlayReply(raw), JSON.stringify(raw)).toEqual(out);
    for (const { raw } of FROM_PLAY_OK) expect(testPlayReply(raw), JSON.stringify(raw)).toBeNull();
    for (const bad of BAD) expect(testPlayReply(bad), JSON.stringify(bad)).toBeNull();
    expect([...TEST_PLAY_FROM_STUDIO]).toEqual(["test-play-ack", "test-play-comments"]);
  });

  it("形の検査は、ブラウザの中継と同じ関数", () => {
    for (const { raw, out } of [...FROM_PLAY_OK, ...FROM_STUDIO_OK]) expect(testPlayNotice(raw)).toEqual(out);
    const shared = readFileSync(join(import.meta.dirname, "../src/shared/test-play.ts"), "utf8");
    expect(shared.match(/testPlayNotice\(raw\)/g)?.length).toBe(2);
    expect(readFileSync(join(import.meta.dirname, "../../cli/src/origin-split.ts"), "utf8")).toMatch(/return testPlayNotice\(m\);/);
  });

  it("テストプレイのウィンドウだけに preload を付け、アプリが確かめてから制作画面のウィンドウへ渡す", () => {
    expect(main("projects.ts")).toMatch(/preload: paths\.preloadTestPlay/);
    const ipc = main("test-play-ipc.ts");
    expect(ipc).toContain("TEST_PLAY_SEND");
    expect(ipc).toMatch(/e\.player\.webContents === event\.sender/);
    expect(ipc).toMatch(/testPlayMessage\(raw\)/);
    expect(ipc).toContain("STUDIO_TEST_PLAY");
    expect(main("preload-studio.ts")).toContain("STUDIO_TEST_PLAY");
    // エクスポート済みデスクトップ版ゲームの API（liminaliaDesktop）とは別のグローバル名で公開する
    expect(main("preload-test-play.ts")).toMatch(/exposeInMainWorld\(TEST_PLAY_GLOBAL/);
    expect(main("main.ts")).toMatch(/registerTestPlayIpc\(\)/);
    expect(new Set([TEST_PLAY_SEND, TEST_PLAY_COMMAND, STUDIO_TEST_PLAY, TEST_PLAY_REPLY]).size).toBe(4);
  });

  it("制作画面からの返事は、アプリが確かめてから、その作品のテストプレイのウィンドウだけへ渡す", () => {
    const ipc = main("studio-ipc.ts");
    expect(ipc).toMatch(/handle\("testPlayReply"/);
    expect(ipc).toMatch(/testPlayReply\(raw\)/);
    expect(ipc).toMatch(/entry\.player/);
    expect(ipc).toContain("TEST_PLAY_REPLY");
    expect(main("preload-test-play.ts")).toContain("TEST_PLAY_REPLY");
    // Studio ウィンドウを前面に出すのは Studio 側へ遷移する操作のみで、コメント保存時は前面化しない
    expect(main("test-play-ipc.ts")).toMatch(/message\.type === "test-play-open" \|\| message\.type === "test-play-reviews"/);
  });
});
