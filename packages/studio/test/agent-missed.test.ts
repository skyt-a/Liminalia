import { describe, expect, it } from "vitest";
import { NOTICE_SHOWN_MS, missedNotices } from "../src/client/model/agent-missed.ts";

/** ウィンドウ非アクティブ中に自動消去された通知のうち、フォーカス復帰時点でまだ対応が必要なものだけを再表示するロジックの単体テスト。 */
describe("離れているあいだに出したお知らせ", () => {
  const setup = () => {
    let now = 1_000_000;
    const m = missedNotices(() => now);
    return { m, tick: (ms: number) => (now += ms) };
  };
  const item = (valid = true) => ({ valid: () => valid, show: () => undefined });

  it("お知らせがまだ出ている間（出してから十数秒以内）に戻ってきたら、出し直さない", () => {
    const { m, tick } = setup();
    m.add(item());
    tick(NOTICE_SHOWN_MS - 1);
    expect(m.comeBack()).toEqual([]);
  });

  it("消えたあとに戻ってきたら、まだ要るものを出し直す。いまは要らないもの（答え済みの承認、見た仕事）は出さない", () => {
    const { m, tick } = setup();
    const a = item(true);
    const b = item(false);
    m.add(a);
    m.add(b);
    tick(NOTICE_SHOWN_MS + 1);
    expect(m.comeBack().map((x) => x.show)).toEqual([a.show]);
  });

  it("出し直したら、覚えていたものは空になる（戻るたびに、同じものを出さない）", () => {
    const { m, tick } = setup();
    m.add(item());
    tick(NOTICE_SHOWN_MS + 1);
    expect(m.comeBack()).toHaveLength(1);
    expect(m.comeBack()).toEqual([]);
  });

  it("いくつも重なったら、新しい三つを、古い順に出す", () => {
    const { m, tick } = setup();
    const items = [1, 2, 3, 4, 5].map(() => item());
    for (const x of items) m.add(x);
    tick(NOTICE_SHOWN_MS + 1);
    expect(m.comeBack().map((x) => x.show)).toEqual(items.slice(2).map((x) => x.show));
  });

  it("AI の画面を見ているあいだは、覚えていたものを捨てる", () => {
    const { m, tick } = setup();
    m.add(item());
    m.clear();
    tick(NOTICE_SHOWN_MS + 1);
    expect(m.comeBack()).toEqual([]);
  });

  it("覚えておく数には上限がある（古いものから捨てる）", () => {
    const { m, tick } = setup();
    for (let i = 0; i < 100; i++) m.add(item());
    tick(NOTICE_SHOWN_MS + 1);
    expect(m.comeBack()).toHaveLength(3);
  });
});
