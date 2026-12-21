import { describe, expect, it } from "vitest";
import { ScriptWriter } from "../src/client/script-writer.ts";
import type { Api } from "../src/client/api.ts";
import type { StudioScript } from "../src/plugin.ts";

/**
 * UI 操作からシナリオファイルを書き換える ScriptWriter のテスト。
 * エディタで開いていないファイルは API から読み込んで検証したうえで保存し、
 * CRLF 改行のファイルであっても LF 前提で組み立てた expect 条件で正しく書き換えられることを確認する。
 */
interface Written {
  file: string;
  text: string;
  baseHash: string;
}

function setup(stored: { text: string; hash: string }, open: string | null = null) {
  const written: Written[] = [];
  const api = {
    file: async (file: string) => ({ file, text: stored.text, hash: stored.hash }),
    write: async (w: Written) => {
      written.push(w);
      return { ok: w.baseHash === stored.hash };
    },
  } as unknown as Api;
  const script = { current: () => (open ? { file: open } : null), text: () => null } as unknown as StudioScript;
  const recorded: unknown[] = [];
  const writer = new ScriptWriter({ api, script, flush: async () => undefined, changed: async () => undefined, recorded: (steps) => recorded.push(...steps) });
  return { writer, written, recorded };
}

const edit = { from: 2, to: 3, expect: "二行目\n三行目", text: "置き換えた" };

describe("開いていないファイルへの書き込み", () => {
  it("行を確かめて書き、前の中身を元に戻す材料に残す", async () => {
    const { writer, written, recorded } = setup({ text: "一行目\n二行目\n三行目\n四行目", hash: "h1" });
    const r = await writer.apply(new Map([["start", [edit]]]));
    expect(r).toEqual({ written: ["start"], failed: [] });
    expect(written).toEqual([{ file: "start", text: "一行目\n置き換えた\n四行目", baseHash: "h1", check: false }]);
    expect(recorded).toEqual([{ file: "start", before: "一行目\n二行目\n三行目\n四行目", after: "一行目\n置き換えた\n四行目", depth: null }]);
  });

  it("選んだ行が変わっていれば、書かない", async () => {
    const { writer, written } = setup({ text: "一行目\n別の行\n三行目", hash: "h1" });
    expect(await writer.apply(new Map([["start", [edit]]]))).toEqual({ written: [], failed: [{ file: "start", reason: "changed" }] });
    expect(written).toEqual([]);
  });

  it("CRLF のファイルは、LF の本文で確かめ、読んだファイルの改行のまま書く", async () => {
    const { writer, written, recorded } = setup({ text: "一行目\r\n二行目\r\n三行目\r\n四行目\r\n", hash: "h1" });
    expect(await writer.apply(new Map([["start", [edit]]]))).toEqual({ written: ["start"], failed: [] });
    expect(written[0]!.text).toBe("一行目\r\n置き換えた\r\n四行目\r\n");
    expect(recorded).toEqual([{ file: "start", before: "一行目\r\n二行目\r\n三行目\r\n四行目\r\n", after: "一行目\r\n置き換えた\r\n四行目\r\n", depth: null }]);
  });

  it("読んでから書くまでにほかで書き換えられていれば（版が違う）、書かない", async () => {
    const stale = new ScriptWriter({
      api: { file: async (file: string) => ({ file, text: "一行目\n二行目\n三行目", hash: "old" }), write: async () => ({ ok: false }) } as unknown as Api,
      script: { current: () => null } as unknown as StudioScript,
      flush: async () => undefined,
      changed: async () => undefined,
    });
    expect(await stale.apply(new Map([["start", [edit]]]))).toEqual({ written: [], failed: [{ file: "start", reason: "changed" }] });
  });
});

it("分割側の未保存本文と Undo 履歴を使い、ディスクへ直接書き込まない", async () => {
  let text = "未保存\n二行目\n三行目";
  const steps: unknown[] = [];
  const writer = new ScriptWriter({
    api: {} as Api, script: { current: () => null } as unknown as StudioScript,
    splitEditor: (file) => file !== "right" ? null : { readOnly: false, text: () => text, replace: (next) => { text = next; return 3; } },
    flush: async () => undefined, changed: async () => undefined, recorded: (batch) => steps.push(...batch),
  });
  expect((await writer.apply(new Map([["right", [edit]]]))).written).toEqual(["right"]);
  expect(text).toBe("未保存\n置き換えた");
  expect(steps).toEqual([{ file: "right", before: "未保存\n二行目\n三行目", after: text, depth: 3 }]);
});
