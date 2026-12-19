import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileNameProblems, exportFileNames } from "@liminalia/project/file-names";
import { macSigning } from "../../cli/src/sign/mac.ts";
import { windowsSigning } from "../../cli/src/sign/windows.ts";
import { exportWarnings, macSigningState, releaseInfo, windowsSigningState } from "../src/shared/release.ts";
import { nameProblemEn, nameWhatEn } from "../src/shared/name-problems-en.ts";

/** エクスポート画面の配布前チェック情報（バージョン・アイコン・署名）、ビルド警告集計、およびファイル名エラー英語変換の単体テスト。 */

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "liminalia-release-"));
  mkdirSync(join(root, "certs"));
  writeFileSync(join(root, "certs/code.pfx"), "x");
  writeFileSync(join(root, "icon.png"), "x");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("署名の状態は lim build の決め方と同じ", () => {
  const macCases: [string, Record<string, unknown> | undefined, Record<string, string>][] = [
    ["設定なし", undefined, {}],
    ["アドホック（-）", { signIdentity: "-" }, {}],
    ["名前だけ（公証の資格なし）", { signIdentity: "Developer ID Application: A (T)" }, {}],
    ["公証しない", { signIdentity: "Developer ID Application: A (T)", notarize: false, notaryProfile: "p" }, {}],
    ["プロファイルで公証", { signIdentity: "Developer ID Application: A (T)", notaryProfile: "p" }, {}],
    ["環境変数の名前と API キー", undefined, { LIMINALIA_MAC_SIGN_IDENTITY: "X", LIMINALIA_NOTARY_KEY: "k", LIMINALIA_NOTARY_KEY_ID: "i", LIMINALIA_NOTARY_ISSUER: "s" }],
  ];
  for (const [name, mac, env] of macCases) {
    it(`Mac: ${name}`, () => {
      const cli = macSigning(mac as never, root, env);
      const ours = macSigningState({ mac } as never, env);
      if (!cli) expect(ours).toEqual({ state: "off" });
      else expect(ours).toEqual({ state: "on", notarize: cli.notary !== null, via: "identity" });
    });
  }
  it("Mac: 公証の資格が半端なら、lim build は止まり、画面は足りないものを出す", () => {
    const env = { LIMINALIA_MAC_SIGN_IDENTITY: "X", LIMINALIA_NOTARY_KEY: "k" };
    expect(() => macSigning(undefined, root, env)).toThrow();
    expect(macSigningState(undefined, env)).toEqual({ state: "problem", detail: "LIMINALIA_NOTARY_KEY_ID, LIMINALIA_NOTARY_ISSUER" });
  });

  const winCases: [string, Record<string, unknown> | undefined, Record<string, string>][] = [
    ["設定なし", undefined, {}],
    ["証明書とパスワード", { pfx: "certs/code.pfx" }, { LIMINALIA_WIN_PFX_PASSWORD: "x" }],
    ["パスワードが無い", { pfx: "certs/code.pfx" }, {}],
    ["証明書が無い", { pfx: "certs/missing.pfx" }, { LIMINALIA_WIN_PFX_PASSWORD: "x" }],
    ["外部のコマンド", { command: ["jsign", "{file}"] }, {}],
    ["環境変数のコマンド", undefined, { LIMINALIA_WIN_SIGN_COMMAND: "jsign {file}" }],
  ];
  for (const [name, sign, env] of winCases) {
    it(`Windows: ${name}`, () => {
      const cli = windowsSigning(sign as never, root, { env, platform: "darwin", findTool: () => "/usr/bin/osslsigncode" });
      const ours = windowsSigningState({ windows: { sign } } as never, root, env, existsSync);
      if (!cli) expect(ours.state).toBe("off");
      else if (cli.problem) expect(ours.state).toBe("problem");
      else expect(ours).toEqual({ state: "on", notarize: false, via: cli.signer!.kind === "command" ? "command" : "pfx" });
    });
  }
  it("Windows: {file} の無いコマンドは、lim build が止めるので問題として出す", () => {
    expect(() => windowsSigning({ command: ["jsign"] }, root, { env: {} })).toThrow();
    expect(windowsSigningState({ windows: { sign: { command: ["jsign"] } } }, root, {}, existsSync)).toEqual({ state: "problem", detail: "{file}" });
  });
});

describe("バージョンとアイコン", () => {
  it("書いてあるものと、アイコンのファイルがあるか", () => {
    expect(releaseInfo({ version: "1.2.0", build: { icon: "icon.png" } }, root, { env: {}, mac: true, exists: existsSync })).toEqual({ version: "1.2.0", icon: { path: "icon.png", found: true }, mac: { state: "off" }, windows: { state: "off" } });
    const none = releaseInfo({}, root, { env: {}, mac: false, exists: existsSync });
    expect(none).toEqual({ version: null, icon: { path: null, found: false }, windows: { state: "off" } });
    expect(releaseInfo({ build: { icon: "missing.png" } }, root, { env: {}, mac: false, exists: existsSync }).icon).toEqual({ path: "missing.png", found: false });
  });
});

describe("警告の数え方", () => {
  it("lim check の warning の行と、書き出しの「警告: 」の行を数え、「ほか N 件」は N 件として数える", () => {
    const lines = [
      "● チェック（lim check）",
      "start:12 warning [missing-voice] ボイスがありません",
      "    → lim voice-lock で作れます",
      "start:13:4 error [x] これはエラー",
      "",
      "  警告: アイコン icon.png が見つかりません",
      "  警告: build.bundleId がないため com.example.g を使います",
      "  警告: ほか 7 件",
      "書き出しました:",
    ];
    const w = exportWarnings(lines);
    expect(w.count).toBe(10);
    expect(w.items).toEqual(["start:12 warning [missing-voice] ボイスがありません", "警告: アイコン icon.png が見つかりません", "警告: build.bundleId がないため com.example.g を使います"]);
    expect(exportWarnings(["書き出しました:"])).toEqual({ count: 0, items: [] });
  });
});

describe("英語の表示のファイル名の問題", () => {
  it("名前の種類と問題の文を英語にし、全角の括弧と「」を残さない", () => {
    const names = exportFileNames({ id: "g", title: 'A:B/C?"' }, ["windows", "mac", "linux"], "mac");
    const texts = names.flatMap((n) => n.problems.map((p) => `${nameWhatEn(n.what)}: ${nameProblemEn(p.message)}`));
    expect(texts.length).toBeGreaterThan(0);
    for (const t of texts) expect(t).not.toMatch(/[　-ヿ＀-￯一-鿿]/);
    expect(nameProblemEn(fileNameProblems("a:b", "mac")[0]!.message)).toBe('":" can\'t be used in Mac file names');
    expect(nameProblemEn(fileNameProblems("con", "windows")[0]!.message)).toBe('"con" is a reserved name on Windows');
    expect(nameProblemEn(fileNameProblems("", "linux")[0]!.message)).toBe("The name is empty");
    expect(nameProblemEn(fileNameProblems("あ".repeat(86), "linux")[0]!.message)).toBe("The name is too long (200 UTF-8 bytes at most)");
    expect(nameProblemEn("表に無い文")).toBe("表に無い文");
  });
});
