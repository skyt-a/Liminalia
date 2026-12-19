import { describe, expect, it } from "vitest";
import { SELECTED_MAX_CHARS, SELECTED_MAX_LINES, selectedLines } from "../src/server/agent-selected-lines.ts";

/** タスク依頼に添付する選択行テキスト抽出（保存済みシナリオ基準）の単体テスト。 */
describe("依頼に添える、選んだ行の本文", () => {
  const script = ["// 一行目", "@bg hill.webp", "アカリ「着いた」", "", "ソウ「おそいぞ」", "@se chime.wav"].join("\n");
  const read = (file: string): string => {
    if (file !== "start") throw new Error(`${file}.lim がありません`);
    return script;
  };

  it("line から to まで（1 から数える）の本文を返す。to が無ければ、その一行", () => {
    expect(selectedLines(read, { file: "start", line: 3, to: 5 })).toBe("アカリ「着いた」\n\nソウ「おそいぞ」");
    expect(selectedLines(read, { file: "start", line: 2 })).toBe("@bg hill.webp");
    expect(selectedLines(read, { file: "start", line: 1, to: 1 })).toBe("// 一行目");
  });

  it("台本の終わりを越える範囲は、終わりまで。始まりが台本の外なら、添えない", () => {
    expect(selectedLines(read, { file: "start", line: 5, to: 99 })).toBe("ソウ「おそいぞ」\n@se chime.wav");
    expect(selectedLines(read, { file: "start", line: 7 })).toBeUndefined();
  });

  it("行が決まらない、台本を読めない、行が正しくないときは、添えない（頼みそのものは通す）", () => {
    expect(selectedLines(read, { file: "start" })).toBeUndefined();
    expect(selectedLines(read, { file: "other", line: 1 })).toBeUndefined();
    expect(selectedLines(read, { file: "start", line: 0 })).toBeUndefined();
    expect(selectedLines(read, { file: "start", line: -3 })).toBeUndefined();
    expect(selectedLines(read, { file: "start", line: 1.5 })).toBeUndefined();
  });

  it("CRLF は直して返す", () => {
    expect(selectedLines(() => "a\r\nb\r\nc", { file: "x", line: 1, to: 2 })).toBe("a\nb");
  });

  it("長すぎれば、頭から切る（行数と文字数の上限）", () => {
    const many = Array.from({ length: SELECTED_MAX_LINES + 50 }, (_, i) => `行${i + 1}`).join("\n");
    const cut = selectedLines(() => many, { file: "x", line: 1, to: SELECTED_MAX_LINES + 50 })!;
    expect(cut.split("\n")).toHaveLength(SELECTED_MAX_LINES);
    const wide = "あ".repeat(SELECTED_MAX_CHARS + 500);
    const wideCut = selectedLines(() => wide, { file: "x", line: 1 })!;
    expect(wideCut.length).toBe(SELECTED_MAX_CHARS + 1);
    expect(wideCut.endsWith("…")).toBe(true);
  });
});
