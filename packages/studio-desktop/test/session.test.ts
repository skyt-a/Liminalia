import { describe, expect, it } from "vitest";
import { parseSession, projectsToReopen, serializeSession, sessionAfterChange } from "../src/shared/session.ts";

describe("前に開いていた作品", () => {
  it("記録が無い・壊れていれば、開き直す設定で空", () => {
    expect(parseSession(undefined)).toEqual({ reopen: true, projects: [] });
    expect(parseSession({ reopen: "no", projects: ["/a", 3, "", "/a"] })).toEqual({ reopen: true, projects: ["/a"] });
    expect(parseSession(JSON.parse(serializeSession({ reopen: false, projects: ["/b"] })))).toEqual({ reopen: false, projects: ["/b"] });
  });

  it("開いている作品が変わると並びを書き換え、全部閉じたときと終えるために閉じている間は前の並びを残す", () => {
    const prev = { reopen: true, projects: ["/a"] };
    expect(sessionAfterChange(prev, ["/a", "/b"], false)).toEqual({ reopen: true, projects: ["/a", "/b"] });
    expect(sessionAfterChange(prev, ["/a"], false)).toBeNull();
    expect(sessionAfterChange(prev, [], false)).toBeNull();
    expect(sessionAfterChange({ reopen: true, projects: ["/a", "/b"] }, ["/b"], true)).toBeNull();
  });

  it("作品を渡されて起動したときと、開き直さない設定のときは開き直さない。無くなった作品は飛ばす", () => {
    const s = { reopen: true, projects: ["/a", "/gone"] };
    expect(projectsToReopen(s, 0, (r) => r !== "/gone")).toEqual(["/a"]);
    expect(projectsToReopen(s, 1, () => true)).toEqual([]);
    expect(projectsToReopen({ ...s, reopen: false }, 0, () => true)).toEqual([]);
  });
});
