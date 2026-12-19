import { describe, expect, it } from "vitest";
import type { Api } from "../src/client/api.ts";
import { setDraft, type EditorActionsHost } from "../src/client/editor-actions.ts";
import { S } from "../src/client/strings.ts";

/** シーン一覧のファイルメニュー「下書きにする」（editor-actions.ts の setDraft）のテスト。 */
describe("下書きにする", () => {
  /** 未オープンファイルを対象に setDraft を呼び出すモックホスト（書き込み内容と通知メッセージを記録する）。 */
  const host = (o: { locked: boolean; writeOk: boolean }) => {
    const notes: string[] = [];
    const written: string[] = [];
    const api = {
      file: async () => ({ text: "# start\n本文。\n", hash: "h1" }),
      write: async (r: { text: string }) => {
        written.push(r.text);
        return { ok: o.writeOk };
      },
    } as unknown as Api;
    const h = {
      api,
      file: () => null,
      sync: () => null,
      locked: () => o.locked,
      flush: async () => undefined,
      notify: (text: string) => void notes.push(text),
      guarded: async (run: () => Promise<void>) => run(),
      dispatch: async () => undefined,
    } as unknown as EditorActionsHost;
    return { h, notes, written };
  };

  it("読み取り専用のファイルは書かず、行の黙らせ方の失敗ではなく、下書きにできない理由を出す", async () => {
    const { h, notes, written } = host({ locked: true, writeOk: true });
    await setDraft(h, "start", true);
    expect(written).toEqual([]);
    expect(notes).toHaveLength(1);
    expect(notes[0]).not.toBe(S.check.ignoreFailed);
    expect(notes[0]).toContain("start.lim");
    expect(notes[0]).toContain("読み取り専用");
  });

  it("書き込めなかったときも、下書きの失敗として知らせる", async () => {
    const { h, notes } = host({ locked: false, writeOk: false });
    await setDraft(h, "start", true);
    expect(notes).toHaveLength(1);
    expect(notes[0]).not.toBe(S.check.ignoreFailed);
    expect(notes[0]).toContain("start.lim");
  });

  it("書けたら下書きにしたことを知らせる", async () => {
    const { h, notes, written } = host({ locked: false, writeOk: true });
    await setDraft(h, "start", true);
    expect(written[0]).toMatch(/^\/\/ lim: draft\n/);
    expect(notes).toEqual([S.draft.done("start")]);
  });
});
