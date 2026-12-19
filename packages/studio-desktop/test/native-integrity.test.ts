import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { assertNativeIntegrity, nativeIntegrity } from "../scripts/native-integrity.ts";

describe("配布に含めるネイティブ依存の照合", () => {
  it("実際の pnpm-lock.yaml から指定版の SHA-512 を引ける", () => {
    const lock = readFileSync(new URL("../../../pnpm-lock.yaml", import.meta.url), "utf8");
    expect(nativeIntegrity(lock, "@esbuild/win32-x64", "0.28.2")).toMatch(/^[A-Za-z0-9+/]{86}==$/);
    expect(() => nativeIntegrity(lock, "@esbuild/win32-x64", "0.0.0")).toThrow("Missing locked SHA-512");
  });

  it("照合済みの内容だけを受け付ける", () => {
    const contents = Buffer.from("native tarball fixture");
    const digest = createHash("sha512").update(contents).digest("base64");
    expect(() => assertNativeIntegrity(contents, digest, "example@1.0.0")).not.toThrow();
    expect(() => assertNativeIntegrity(Buffer.from("unrelated data"), digest, "example@1.0.0")).toThrow("SHA-512 does not match");
  });
});
