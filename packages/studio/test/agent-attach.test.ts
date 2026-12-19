import { describe, expect, it } from "vitest";
import { ATTACH_MAX, askTarget, diffAttachment, scenarioFileOf, withAttachment } from "../src/client/model/agent-attach.ts";
import { diffHunks } from "../src/client/model/agent-diff.ts";

/** 「この案について質問」でプロンプトに添付する変更差分フォーマットの単体テスト。 */
describe("案に添える文", () => {
  it("変更は、ファイルごとに、まとまりの範囲と、足した行（+）、消えた行（-）、前後の行を出す", () => {
    const groups = diffHunks("一\n二\n三\n四\n五", "一\n二\n三改\n四\n五");
    const text = diffAttachment("案 A", [{ path: "scenario/start.lim", groups }, { path: "scenario/none.lim", groups: [] }]);
    expect(text).toContain("以下は、案 A の変更です。この案について質問します。");
    expect(text).toContain("[scenario/start.lim]");
    expect(text).toContain("-三\n+三改");
    expect(text).toContain(" 二");
    // 変更のないファイルは差分出力に含めないことを確認
    expect(text).not.toContain("none.lim");
  });

  it("長すぎる文は、頭から区切って、省いたことを添える", () => {
    const long = diffAttachment("案 A", [{ path: "a.lim", groups: diffHunks("x", `${"あ".repeat(ATTACH_MAX)}`) }]);
    expect(long.length).toBeLessThanOrEqual(ATTACH_MAX + 20);
    expect(long.endsWith("（以下は長いので省きました）")).toBe(true);
  });

  it("質問の文に、添える文をつなぐ（無ければそのまま）", () => {
    expect(withAttachment("どう思う？", null)).toBe("どう思う？");
    expect(withAttachment("どう思う？", "添える")).toBe("どう思う？\n\n---\n添える");
  });
});

describe("案について質問するときの対象", () => {
  const groups = diffHunks("一\n二\n三\n四\n五\n六\n七", "一\n二\n三改\n四\n五\n六\n七\n八");

  it("台本のファイル名は、台本のフォルダの中の .lim から拡張子を除いたもの（ほかは null）", () => {
    expect(scenarioFileOf("scenario/start.lim", "scenario")).toBe("start");
    expect(scenarioFileOf("scenario/night/rain.lim", "scenario")).toBe("night/rain");
    expect(scenarioFileOf("scenario/readme.md", "scenario")).toBeNull();
    expect(scenarioFileOf("other/start.lim", "scenario")).toBeNull();
    expect(scenarioFileOf("start.lim", "scenario")).toBeNull();
  });

  it("依頼に対象があれば、それをそのまま使う", () => {
    expect(askTarget({ file: "start", label: "morning" }, [{ path: "scenario/night.lim", groups }], "scenario")).toEqual({ file: "start", label: "morning" });
  });

  it("対象が無ければ、案が変えた最初の台本の、変えた行の範囲（いまの行の番号）にする", () => {
    const target = askTarget(undefined, [{ path: "tests/start.limtest", groups }, { path: "scenario/start.lim", groups }], "scenario");
    expect(target).toEqual({ file: "start", line: 1, to: 7 });
  });

  it("変えた台本が無ければ null（質問の対象を決められない）", () => {
    expect(askTarget(undefined, [{ path: "tests/start.limtest", groups }], "scenario")).toBeNull();
    expect(askTarget(undefined, [{ path: "scenario/start.lim", groups: [] }], "scenario")).toBeNull();
  });
});
