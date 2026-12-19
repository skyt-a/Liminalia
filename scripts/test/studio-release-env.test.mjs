import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { it } from "vitest";
import { macSigning } from "../../packages/cli/src/sign/mac.ts";
import { windowsSigning } from "../../packages/cli/src/sign/windows.ts";
import { parseStudioSigningInput, runStudioPackage, SIGNING_ERRORS, studioPackageInvocation, studioSigningInput, studioToolEnv, studioWindowsSignEnv } from "../studio-release-env.mjs";

// ダミーの設定だけで確認する。署名・公証・配布や証明書の参照はしない。
const base = { PATH: "tools", HOME: "home", LANG: "ja_JP.UTF-8" };
const apple = { LIMINALIA_NOTARY_APPLE_ID: "author", LIMINALIA_NOTARY_PASSWORD: "apple-test", LIMINALIA_NOTARY_TEAM_ID: "team" };
const developer = { LIMINALIA_MAC_SIGN_IDENTITY: "developer" };
const pfx = { LIMINALIA_WIN_PFX: "win-test", LIMINALIA_WIN_PFX_PASSWORD: "win-pass", LIMINALIA_OSSLSIGNCODE: "sign-bin" };
const source = Object.freeze({
  ...base, ...apple, ...developer, ...pfx,
  GH_TOKEN: "gh-test", GITHUB_TOKEN: "fallback", NODE_OPTIONS: "ignored", OVSX_PAT: "vsix-test", NPM_TOKEN: "npm-test",
  LIMINALIA_STUDIO_UPDATE_SIGN_KEY: "key-path", LIMINALIA_STUDIO_UPDATE_SIGN_KEY_PEM: "pem-test",
  LIMINALIA_WIN_EXTRA: "extra", LIMINALIA_NOTARY_EXTRA: "other", LIMINALIA_WIN_WRAP_COMMAND: "wrap",
});
const invoke = (publish) => studioPackageInvocation(source, "1.2.3", publish, "https://example.invalid/update.json", "public", "");

it("gh だけに使う認証と、通常工程・署名入力を分ける", () => {
  for (const tool of ["build", "git", "tar", "curl", "other"]) assert.deepEqual(studioToolEnv(source, tool), base);
  assert.deepEqual(studioToolEnv(source, "gh"), { ...base, GH_TOKEN: "gh-test" });
  assert.deepEqual(studioToolEnv({ ...source, GH_TOKEN: "" }, "gh"), { ...base, GITHUB_TOKEN: "fallback" });
  assert.deepEqual(studioSigningInput(source), { ...apple, ...developer, ...pfx });
});

it("検証時は署名設定を取り出さず、pnpm でインストールせずに確かめる", () => {
  const { command, args, options } = invoke(false);
  assert.equal(command, "pnpm");
  assert.deepEqual(args, ["run", "studio:package", "all", "--version", "1.2.3", "--no-install"]);
  assert.equal(options.input, undefined);
  assert.equal(options.env.LIMINALIA_STUDIO_LOCAL_IDENTITY, "-");
  assert.equal(options.env.LIMINALIA_STUDIO_UPDATE_PUBLIC_KEY, "public");
  assert.deepEqual(studioSigningInput(options.env), {});
  assert.doesNotMatch(JSON.stringify(options), /apple-test|win-pass|pem-test|gh-test/);
});

it("公開ビルドの署名設定は packager の標準入力だけに渡し、引数や動作検証の環境に残さない", () => {
  const { command, args, options } = invoke(true);
  assert.equal(command, process.execPath);
  assert.deepEqual(args, ["--import", "tsx", "packages/studio-desktop/scripts/package.ts", "all", "--version", "1.2.3", "--no-install", "--release-signing-stdin"]);
  assert.deepEqual(options.stdio, ["pipe", "ignore", "ignore"]);
  assert.deepEqual(options.env, invoke(false).options.env);
  assert.deepEqual(parseStudioSigningInput(options.input), { ...apple, ...developer, ...pfx });
  assert.doesNotMatch(JSON.stringify([command, args, options.env]), /apple-test|win-pass|key-path|pem-test|gh-test/);
});

it("標準入力の値はビルドの子や読み取り失敗の出力に残らない", () => {
  const { command, args, options } = invoke(true);
  const helper = new URL("../studio-release-env.mjs", import.meta.url).href;
  // 実際のビルドを行わない代役。値を引数に埋め込まず、出力もしない。
  const child = `
    import { readFileSync } from "node:fs";
    import { execFileSync } from "node:child_process";
    const { parseStudioSigningInput } = await import(process.argv[1]);
    if (!process.argv.includes("--release-signing-stdin")) process.exit(1);
    try {
      const settings = parseStudioSigningInput(readFileSync(0, "utf8"));
      if (!settings.LIMINALIA_NOTARY_PASSWORD || !settings.LIMINALIA_WIN_PFX_PASSWORD) process.exit(2);
      if (Object.keys(settings).some((key) => key in process.env)) process.exit(3);
      execFileSync(process.execPath, ["-e", "if (Object.keys(process.env).some(k => /NOTARY|PFX|SIGN_KEY|GH_TOKEN/.test(k))) process.exit(1)"]);
    } catch (e) {
      console.error(e.message);
      process.exitCode = 4;
    }
  `;
  const check = (input) => spawnSync(command, ["--input-type=module", "-e", child, helper, ...args.slice(3)], {
    ...options, input, stdio: ["pipe", "pipe", "pipe"], encoding: "utf8",
  });
  const valid = check(options.input);
  assert.equal(valid.status, 0);
  assert.equal(valid.stdout + valid.stderr, "");
  const invalid = check(options.input.slice(0, -1));
  assert.equal(invalid.status, 4);
  assert.equal(invalid.stdout + invalid.stderr.trim(), "Studio の署名設定を読み込めませんでした");
});

it("公証ではプロファイル、API キー、Apple ID の順に一組だけを渡し、設定不足はエラーにする", () => {
  const api = { LIMINALIA_NOTARY_KEY: "key", LIMINALIA_NOTARY_KEY_ID: "id", LIMINALIA_NOTARY_ISSUER: "issuer" };
  const profile = { LIMINALIA_NOTARY_PROFILE: "profile" };
  const all = { ...developer, ...apple, ...api, ...profile };
  for (const [env, expected] of [[all, profile], [{ ...developer, ...api, ...apple }, api], [{ ...developer, ...apple }, apple]]) {
    assert.deepEqual(studioSigningInput(env), { ...developer, ...expected });
    assert.deepEqual(macSigning(undefined, ".", studioSigningInput(env)), macSigning(undefined, ".", env));
  }
  const partial = studioSigningInput({ ...developer, ...apple, LIMINALIA_NOTARY_KEY: "key" });
  assert.throws(() => macSigning(undefined, ".", partial), /LIMINALIA_NOTARY_ISSUER/);
  assert.deepEqual(studioSigningInput(apple), {});
  assert.deepEqual(studioSigningInput({ ...all, LIMINALIA_NOTARIZE: "off" }), { ...developer, LIMINALIA_NOTARIZE: "off" });
  assert.deepEqual(studioSigningInput({ ...all, LIMINALIA_MAC_SIGN_IDENTITY: "-" }), {});
});

it("Windows コマンド指定は PFX より優先し、コマンドの環境に他の署名情報を渡さない", () => {
  const custom = { LIMINALIA_WIN_SIGN_COMMAND: "sign {file}" };
  const input = studioSigningInput({ ...source, ...custom });
  assert.deepEqual(input, { ...apple, ...developer, ...custom });
  const signer = windowsSigning(undefined, ".", { env: input, platform: "darwin" }).signer;
  assert.equal(signer.kind, "command");
  assert.deepEqual(studioWindowsSignEnv(source, input, signer), base);
  assert.equal(studioWindowsSignEnv(source, undefined, signer), source);
});

it("組み込みの Windows 署名は指定された値だけを参照し、空のパスワードも保持する", () => {
  const signer = { kind: "osslsigncode", passwordEnv: "LIMINALIA_WIN_PFX_PASSWORD" };
  for (const password of ["", "win-pass"]) {
    const settings = studioSigningInput({ ...source, LIMINALIA_WIN_PFX_PASSWORD: password });
    assert.deepEqual(studioWindowsSignEnv(source, settings, signer), { LIMINALIA_WIN_PFX_PASSWORD: password });
  }
});

it("壊れた署名入力や許可外のキーは内容を出さず止める", () => {
  for (const raw of ["", "invalid input", "[]", "null", '{"LIMINALIA_NOTARY_PASSWORD":"sample"}', '{"GH_TOKEN":"sample"}', '{"PATH":5}']) {
    assert.throws(() => parseStudioSigningInput(raw), { message: "Studio の署名設定を読み込めませんでした" });
  }
});

it("公開時は終了コードから固定文だけを選び、元の例外や出力を引き継がない", () => {
  const pack = invoke(true);
  const cwd = ".";
  const stages = Object.values(SIGNING_ERRORS);
  assert.equal(new Set(stages.map((s) => s.status)).size, stages.length);
  for (const { status, message } of [...stages, { status: 1 }, { status: null }]) {
    const error = Object.assign(new Error("tool-output"), { status, stdout: "out-test", stderr: "error-test", input: pack.options.input });
    assert.throws(() => runStudioPackage(pack, cwd, () => { throw error; }), (e) => {
      if (message) assert.equal(e.message, message);
      else assert.match(e.message, /dry-run/);
      assert.doesNotMatch(e.stack, /tool-output|out-test|error-test|win-pass|apple-test/);
      assert.equal(e.cause, undefined);
      assert.deepEqual(Object.keys(e), []);
      return true;
    });
  }
});

it("署名の代役が標準出力・標準エラーに直接書いても公開ログに出さない", () => {
  const helper = new URL("../studio-release-env.mjs", import.meta.url).href;
  // 公開スクリプトの代わりに、親と子の入出力だけを使う。
  const outer = `
    const { runStudioPackage, studioPackageInvocation, SIGNING_ERRORS } = await import(process.argv[1]);
    const pack = studioPackageInvocation({}, "1.2.3", true, "", "", "");
    pack.args = ["-e", "console.log('out-test'); console.error('error-test'); process.exitCode = " + SIGNING_ERRORS.notary.status];
    try {
      runStudioPackage(pack, ".");
    } catch (e) {
      console.error(e.message);
      process.exitCode = 1;
    }
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", outer, helper], { env: base, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr.trim(), SIGNING_ERRORS.notary.message);
});

it("手元での検証は詳細な診断と標準出力を維持する", () => {
  const pack = invoke(false);
  const original = new Error("local diagnostic");
  assert.equal(pack.options.stdio, "inherit");
  assert.throws(() => runStudioPackage(pack, ".", () => { throw original; }), (e) => e === original);
});
