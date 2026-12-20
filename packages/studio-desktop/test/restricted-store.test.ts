import { describe, expect, it, vi } from "vitest";
import type { CodeReview } from "../src/shared/code-review.ts";
import { approvedRevision, rememberAllowedRoot, rememberRestrictedRoot, restrictedOnOpen } from "../src/main/restricted-store.ts";

const state = vi.hoisted(() => ({
  saved: { allowed: ["/work"], restricted: [], versions: [{ root: "/work", digest: "a".repeat(64) }] },
  writable: false,
}));
vi.mock("electron", () => ({ app: { getVersion: () => "test" } }));
vi.mock("../src/main/log.ts", () => ({ log: vi.fn() }));
vi.mock("../src/main/paths.ts", () => ({ paths: { restrictedFile: "restricted.json" } }));
vi.mock("../src/main/store.ts", () => ({
  readJsonFile: () => state.saved,
  writeTextFile: (_name: string, text: string) => {
    if (!state.writable) throw new Error("disk full");
    state.saved = JSON.parse(text);
  },
}));

describe("明示的な制限付きオープン", () => {
  it("記録不能でも旧許可を使わず、再許可も書き込み成功まで反映しない", async () => {
    const review = { digest: "a".repeat(64) } as CodeReview;
    expect(approvedRevision("/work")).toBe(review.digest);
    expect(rememberRestrictedRoot("/work")).toBe(false);
    expect(await restrictedOnOpen("/work")).toBe(true);
    expect(approvedRevision("/work")).toBeNull();
    expect(rememberAllowedRoot("/work", review)).toBe(false);
    expect(await restrictedOnOpen("/work")).toBe(true);
    state.writable = true;
    expect(rememberRestrictedRoot("/other")).toBe(true);
    expect(state.saved.restricted).toContain("/work");
    expect(rememberAllowedRoot("/work", review)).toBe(true);
    expect(approvedRevision("/work")).toBe(review.digest);
  });
});
