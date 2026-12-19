import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkMacSigning, notMachO } from "../../cli/src/sign/mac.ts";
import { parseDistribution } from "../src/main/app-update.ts";
import { distributionFields, studioRelease } from "../scripts/signing.ts";

const ROOT = "/repo";

/** テスト用の Ed25519 公開鍵。lim update-key と同じ 32 バイト Base64 形式。 */
const TEST_PUBLIC_KEY = (generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "der" }) as Buffer).subarray(-32).toString("base64");

describe("配布の設定（環境変数）", () => {
  it("資格が無ければ今までどおり（アドホック署名、署名なし、更新の確認なし）", () => {
    const r = studioRelease(["mac", "windows"], ROOT, undefined, {});
    expect(r).toEqual({ updateUrl: null, updatePublicKey: null, reportUrl: null, mac: null, windows: null });
    expect(parseDistribution({ liminaliaStudio: distributionFields(r, "mac") })).toEqual({ updateUrl: null, notarized: false, codeSigned: false, updatePublicKey: null, reportUrl: null });
    expect(studioRelease(["mac"], ROOT, undefined, { LIMINALIA_MAC_SIGN_IDENTITY: "-" }).mac).toBeNull();
  });

  it("識別子と公証の資格を読み、公証するときだけ公証済みと埋める", () => {
    const signed = studioRelease(["mac"], ROOT, undefined, { LIMINALIA_MAC_SIGN_IDENTITY: "Developer ID Application: Example (ABCDE12345)" });
    expect(signed.mac).toMatchObject({ identity: "Developer ID Application: Example (ABCDE12345)", notary: null });
    expect(distributionFields(signed, "mac")).toEqual({});
    const notarized = studioRelease(["mac"], ROOT, undefined, { LIMINALIA_MAC_SIGN_IDENTITY: "X", LIMINALIA_NOTARY_PROFILE: "liminalia-notary" });
    expect(notarized.mac?.notary).toEqual({ kind: "profile", profile: "liminalia-notary" });
    expect(distributionFields(notarized, "mac")).toEqual({ notarized: true });
    expect(studioRelease(["mac"], ROOT, undefined, { LIMINALIA_MAC_SIGN_IDENTITY: "X", LIMINALIA_NOTARY_PROFILE: "p", LIMINALIA_NOTARIZE: "0" }).mac?.notary).toBeNull();
  });

  it("公証の資格が半端なら止める", () => {
    expect(() => studioRelease(["mac"], ROOT, undefined, { LIMINALIA_MAC_SIGN_IDENTITY: "X", LIMINALIA_NOTARY_KEY_ID: "only" })).toThrow(/LIMINALIA_NOTARY_KEY/);
  });

  it("Mac を作らないときは Mac の資格を見ない", () => {
    expect(studioRelease(["windows"], ROOT, undefined, { LIMINALIA_MAC_SIGN_IDENTITY: "X" }).mac).toBeNull();
  });

  it.skipIf(process.platform !== "darwin")("偽の識別子はキーチェーンに無いので、組み立てる前に止める", () => {
    const mac = studioRelease(["mac"], ROOT, undefined, { LIMINALIA_MAC_SIGN_IDENTITY: "Developer ID Application: Fake (XXXXXXXXXX)" }).mac!;
    expect(checkMacSigning(mac)).toContain("キーチェーンに見つかりません");
  });

  it("Windows は PFX か外部のコマンドで署名する。足りなければ止める", () => {
    expect(() => studioRelease(["windows"], ROOT, undefined, { LIMINALIA_WIN_PFX: "/no/such.pfx" })).toThrow(/見つかりません/);
    const command = studioRelease(["windows"], ROOT, undefined, { LIMINALIA_WIN_SIGN_COMMAND: "jsign --alias a {file}" });
    expect(command.windows).toEqual({ kind: "command", command: ["jsign", "--alias", "a", "{file}"] });
    expect(distributionFields(command, "windows")).toEqual({ codeSigned: true });
    expect(distributionFields(command, "mac")).toEqual({});
    expect(() => studioRelease(["windows"], ROOT, undefined, { LIMINALIA_WIN_SIGN_COMMAND: "jsign --alias a" })).toThrow(/\{file\}/);
  });

  it("更新の配信先は環境変数が先。https（と http://127.0.0.1）でなければ止める", () => {
    const KEY = { LIMINALIA_STUDIO_UPDATE_PUBLIC_KEY: TEST_PUBLIC_KEY };
    expect(studioRelease([], ROOT, "https://config.example.com/u.json", KEY).updateUrl).toBe("https://config.example.com/u.json");
    const r = studioRelease(["mac"], ROOT, "https://config.example.com/u.json", { ...KEY, LIMINALIA_STUDIO_UPDATE_URL: "https://env.example.com/u.json" });
    expect(r.updateUrl).toBe("https://env.example.com/u.json");
    expect(distributionFields(r, "mac")).toEqual({ updateUrl: "https://env.example.com/u.json", updatePublicKey: TEST_PUBLIC_KEY });
    expect(studioRelease([], ROOT, undefined, { LIMINALIA_STUDIO_UPDATE_URL: "http://127.0.0.1:9/u.json" }).updateUrl).toBe("http://127.0.0.1:9/u.json");
    expect(() => studioRelease([], ROOT, undefined, { LIMINALIA_STUDIO_UPDATE_URL: "http://example.com/u.json" })).toThrow(/https/);
  });

  it("配信先があって公開鍵が無ければ止める（署名を確かめないアプリを作らない。確かめ用の 127.0.0.1 は除く）", () => {
    expect(() => studioRelease([], ROOT, "https://config.example.com/u.json", {})).toThrow(/LIMINALIA_STUDIO_UPDATE_PUBLIC_KEY/);
    expect(() => studioRelease([], ROOT, undefined, { LIMINALIA_STUDIO_UPDATE_URL: "https://env.example.com/u.json" })).toThrow(/LIMINALIA_STUDIO_UPDATE_PUBLIC_KEY/);
    expect(studioRelease([], ROOT, undefined, {}).updateUrl).toBeNull();
  });
});

describe("署名するファイル", () => {
  it.skipIf(process.platform !== "darwin")("Mach-O だけを署名する（画像や書体は osx-sign に渡さない）", () => {
    const dir = mkdtempSync(join(tmpdir(), "liminalia-sign-"));
    try {
      const webp = join(dir, "a.webp");
      writeFileSync(webp, Buffer.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0]));
      const empty = join(dir, "empty");
      writeFileSync(empty, "");
      expect(notMachO(webp)).toBe(true);
      expect(notMachO(empty)).toBe(true);
      expect(notMachO(dir)).toBe(false);
      expect(notMachO(process.execPath)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
