import { describe, expect, it } from "vitest";
import type { DataText, DataWriteResult } from "../src/protocol.ts";
import { dataDocument, mergeJson } from "../src/client/plugin-data.ts";

/** Studio プラグイン用データドキュメント（自動保存、外部変更との 3-way マージ、Undo/Redo）のテスト。 */

/** プロジェクトデータストアのモック（書き込みのたびにハッシュが更新される）。 */
function store(initial: Record<string, unknown> | null) {
  let text = initial === null ? null : JSON.stringify(initial);
  let version = 0;
  const listeners = new Set<(name: string) => void>();
  const writes: unknown[] = [];
  return {
    writes,
    get json() {
      return text === null ? null : (JSON.parse(text) as unknown);
    },
    /** 外部エディタによるファイル変更と変更通知をシミュレートする。 */
    external(value: unknown) {
      text = JSON.stringify(value);
      version++;
      for (const l of listeners) l("notes.json");
    },
    ctx: {
      async readData(name: string): Promise<DataText | null> {
        return text === null ? null : { name, text, hash: `h${version}` };
      },
      async writeData(name: string, next: string, baseHash: string | null): Promise<DataWriteResult> {
        if (baseHash !== (text === null ? null : `h${version}`)) return { ok: false, current: { name, text: text ?? "null", hash: `h${version}` } };
        text = next;
        version++;
        writes.push(JSON.parse(next));
        return { ok: true, name, hash: `h${version}` };
      },
      onDataChanged(l: (name: string) => void) {
        listeners.add(l);
        return () => listeners.delete(l);
      },
    },
  };
}

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

describe("データの文書", () => {
  it("三方向で重ねる: 片方だけが変えた項目はその値、両方が変えたらこちら、消したものは変えていなければ消す", () => {
    const base = { a: 1, b: { x: 1, y: 1 }, c: [1], d: "keep", gone: 1 };
    const mine = { a: 2, b: { x: 2, y: 1 }, c: [1, 2], d: "keep" };
    const theirs = { a: 3, b: { x: 1, y: 3 }, c: [9], d: "keep", gone: 1, added: true };
    expect(mergeJson(base, mine, theirs)).toEqual({ a: 2, b: { x: 2, y: 3 }, c: [1, 2], d: "keep", added: true });
    expect(mergeJson(base, base, theirs)).toEqual(theirs);
  });

  it("読み込み・変更の自動保存・戻す・やり直す", async () => {
    const s = store({ memo: {} });
    const doc = dataDocument<{ memo: Record<string, string> }>(s.ctx, "notes.json", { fallback: { memo: {} }, delay: 5 });
    await doc.ready;
    const seen: string[] = [];
    doc.onChange((_, source) => seen.push(source));
    doc.update((d) => {
      d.memo.a = "一";
    });
    expect(doc.dirty).toBe(true);
    await tick(30);
    expect(s.json).toEqual({ memo: { a: "一" } });
    expect(doc.dirty).toBe(false);
    doc.set({ memo: { a: "二" } });
    expect(doc.undo()).toBe(true);
    expect(doc.value).toEqual({ memo: { a: "一" } });
    expect(doc.redo()).toBe(true);
    await doc.flush();
    expect(s.json).toEqual({ memo: { a: "二" } });
    expect(doc.canRedo).toBe(false);
    expect(seen).toEqual(["local", "local", "undo", "redo"]);
    doc.dispose();
  });

  it("ほかで書き換えられていたら重ねて書き直し、保存待ちが無ければ読み直す", async () => {
    const s = store({ a: 1, b: 1 });
    const doc = dataDocument<Record<string, number>>(s.ctx, "notes.json", { fallback: {}, delay: 60_000 });
    await doc.ready;
    doc.update((d) => void (d.a = 2));
    // 自動保存が走る前に外部エディタで別プロパティ（b）が変更された場合、変更通知を受けて両方をマージする
    s.external({ a: 1, b: 5 });
    await tick(10);
    expect(doc.value).toEqual({ a: 2, b: 5 });
    await doc.flush();
    expect(s.json).toEqual({ a: 2, b: 5 });
    // 変更通知が届く前に保存競合が発生した場合でも、未保存の編集内容と外部変更をマージして保存する
    doc.update((d) => void (d.c = 1));
    const ctx = s.ctx;
    const notify = ctx.onDataChanged;
    ctx.onDataChanged = () => () => true;
    s.external({ a: 2, b: 7 });
    ctx.onDataChanged = notify;
    await doc.flush();
    expect(s.json).toEqual({ a: 2, b: 7, c: 1 });
    // 未保存のローカル変更が無い状態で外部変更通知を受けた場合は最新データをそのまま再読み込みする
    s.external({ a: 0 });
    await tick(10);
    expect(doc.value).toEqual({ a: 0 });
    expect(doc.dirty).toBe(false);
    doc.dispose();
  });

  it("ファイルが無ければ fallback から始め、書くと作る", async () => {
    const s = store(null);
    const doc = dataDocument<{ list: number[] }>(s.ctx, "notes.json", { fallback: { list: [] }, delay: 60_000 });
    await doc.ready;
    expect(doc.value).toEqual({ list: [] });
    doc.update((d) => void d.list.push(1));
    await doc.flush();
    expect(s.json).toEqual({ list: [1] });
    doc.dispose();
  });
});
