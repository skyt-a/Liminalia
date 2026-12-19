import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadProject } from "@liminalia/project";
import { resolveShotTarget } from "../src/commands/shot.ts";

/**
 * lim shot の開始位置の事前検証。存在しないシナリオ名を指定した際に開発サーバーのフォールバック HTML を誤って撮影しないよう、撮影前に存在を確認する。
 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");

describe("lim shot の開始位置", () => {
  const project = loadProject(TEMPLATE);

  it("名前・拡張子付き・シナリオのフォルダからのパスのどれでも、シナリオの名前に直す", () => {
    expect(resolveShotTarget(project, "start")).toBe("start");
    expect(resolveShotTarget(project, "start.lim")).toBe("start");
    expect(resolveShotTarget(project, "scenario/start.lim")).toBe("start");
    expect(resolveShotTarget(project, "scenario/start.lim#start")).toBe("start#start");
  });

  it("無いファイル・ラベルは、あるものを挙げて止める", () => {
    expect(() => resolveShotTarget(project, "nothing.lim")).toThrow(/シナリオ nothing\.lim がありません（あるのは .*start/);
    expect(() => resolveShotTarget(project, "start#nothing")).toThrow(/start にラベル #nothing がありません（あるのは .*#start/);
  });
});
