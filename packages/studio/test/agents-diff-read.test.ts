import { flush } from "solid-js";
import { describe, expect, it } from "vitest";
import { diffFailures } from "../src/client/agents-diff-read.ts";

describe("AI の差分が読めなかったとき", () => {
  it("未読のファイルが残る版だけ反映を保留し、ほかの案や版と取り違えない", () => {
    const current = { id: "one", updated: "v1" };
    const reading = diffFailures(() => current);
    reading.report("one", "v1", "a", true);
    reading.report("one", "v1", "b", true);
    reading.report("one", "v1", "a", false);
    flush();
    expect(reading.failed()).toBe(true);
    current.id = "two";
    flush();
    expect(reading.failed()).toBe(false);
    reading.report("two", "v1", "b", false);
    current.id = "one";
    flush();
    expect(reading.failed()).toBe(true);
    reading.report("one", "v1", "b", false);
    flush();
    expect(reading.failed()).toBe(false);
    current.updated = "v2";
    reading.report("one", "v1", "a", true);
    flush();
    expect(reading.failed()).toBe(false);
  });
});
