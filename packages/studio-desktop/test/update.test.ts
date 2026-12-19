import { spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import update from "../../desktop/update.cjs";
import { zipFolder } from "../../cli/src/zip.ts";
import { appLocation, canReplaceApp, canWriteInto, foreignEntries, MAC_SWAP_SCRIPT, manifestPlatform, parseDistribution, readManifest, redirectProblem, REDIRECT_LIMIT, START_WAIT_SECONDS, studioUrlAllowed, swapCommand, swapPlan, teamIdentifier, teamProblem, unsafeZipEntries, updateOutcome, waitForPendingOutcome, WINDOWS_SWAP_SCRIPT, zipAppEntries } from "../src/main/app-update.ts";
import { makeStudioManifest } from "../scripts/update-manifest.ts";

const SHA = "a".repeat(64);
const URL_BASE = "https://example.com/studio/update.json";
const manifest = (app: Record<string, unknown>) => ({ format: "liminalia-update", formatVersion: 1, app });
const on = (o: Partial<Parameters<typeof readManifest>[2]> = {}) => ({ version: "1.0.0", platform: "darwin" as const, arch: "arm64", language: "ja", ...o });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "liminalia-studio-update-"));
});
afterEach(() => {
  // Windows では実行中プロセスのディレクトリや開いているファイルの削除が EBUSY になるためリトライする
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe("更新の配信先", () => {
  it("https と http://127.0.0.1 だけを受ける", () => {
    expect(studioUrlAllowed("https://example.com/update.json")).toBe(true);
    expect(studioUrlAllowed("http://127.0.0.1:8080/update.json")).toBe(true);
    for (const url of ["http://example.com/update.json", "http://localhost:8080/a", "http://[::1]/a", "http://127.0.0.1.example.com/a", "file:///etc/hosts", "ftp://example.com/a", "javascript:alert(1)", "update.json", ""]) {
      expect(studioUrlAllowed(url), url).toBe(false);
    }
  });

  it("リダイレクトの各段に同じ制限をかけ、回数に上限を置く", () => {
    expect(redirectProblem("https://cdn.example.com/a.zip", 1)).toBeNull();
    expect(redirectProblem("http://127.0.0.1:8080/a.zip", REDIRECT_LIMIT)).toBeNull();
    expect(redirectProblem("http://cdn.example.com/a.zip", 1)).toMatch(/安全でない通信先/);
    expect(redirectProblem("file:///etc/hosts", 1)).toMatch(/安全でない通信先/);
    expect(redirectProblem("https://cdn.example.com/a.zip", REDIRECT_LIMIT + 1)).toMatch(/多すぎ/);
  });

  it("package.json の liminaliaStudio を読む（無ければ更新を確かめない。使えない URL も無いものとする）", () => {
    expect(parseDistribution({})).toEqual({ updateUrl: null, notarized: false, codeSigned: false, updatePublicKey: null, reportUrl: null });
    expect(parseDistribution(null)).toEqual({ updateUrl: null, notarized: false, codeSigned: false, updatePublicKey: null, reportUrl: null });
    expect(parseDistribution({ liminaliaStudio: { updateUrl: "https://example.com/u.json", notarized: true } })).toEqual({ updateUrl: "https://example.com/u.json", notarized: true, codeSigned: false, updatePublicKey: null, reportUrl: null });
    expect(parseDistribution({ liminaliaStudio: { updateUrl: "http://example.com/u.json", codeSigned: true } })).toEqual({ updateUrl: null, notarized: false, codeSigned: true, updatePublicKey: null, reportUrl: null });
    expect(parseDistribution({ liminaliaStudio: { notarized: "yes" } }).notarized).toBe(false);
  });
});

describe("マニフェストを読む", () => {
  it("版を数として比べ、新しいときだけ知らせる", () => {
    const m = (version: string) => manifest({ version, files: { mac: { url: "a.zip", sha256: SHA } } });
    expect(readManifest(m("1.0.0"), URL_BASE, on()).kind).toBe("none");
    expect(readManifest(m("0.9.9"), URL_BASE, on()).kind).toBe("none");
    expect(readManifest(m("1.0.10"), URL_BASE, on({ version: "1.0.9" })).kind).toBe("available");
    expect(readManifest(m("1.0.9"), URL_BASE, on({ version: "1.0.10" })).kind).toBe("none");
    // アプリ本体の更新を含まないパックのみのマニフェストでは更新通知を出さない
    expect(readManifest({ format: "liminalia-update", formatVersion: 1, packs: [] }, URL_BASE, on()).kind).toBe("none");
  });

  it("zip の URL は update.json の場所からの相対で解き、言語に合う変更点を出す", () => {
    const r = readManifest(manifest({ version: "1.1.0", notes: { ja: "直しました", en: "Fixed" }, files: { mac: { url: "Liminalia%20Studio.zip", sha256: SHA, size: 5 } } }), URL_BASE, on());
    expect(r).toEqual({ kind: "available", version: "1.1.0", notes: "直しました", file: { url: "https://example.com/studio/Liminalia%20Studio.zip", sha256: SHA, size: 5 }, page: null });
    expect(readManifest(manifest({ version: "1.1.0", notes: { ja: "直しました", en: "Fixed" }, files: { mac: { url: "a.zip", sha256: SHA } } }), URL_BASE, on({ language: "en" }))).toMatchObject({ notes: "Fixed" });
  });

  it("CPU ごとのファイルを先に探し、無ければ OS のファイルを使う（Windows は windows）", () => {
    const files = { "mac-arm64": { url: "arm.zip", sha256: SHA }, "mac-x64": { url: "intel.zip", sha256: SHA }, windows: { url: "win.zip", sha256: SHA } };
    expect(readManifest(manifest({ version: "2.0.0", files }), URL_BASE, on())).toMatchObject({ file: { url: "https://example.com/studio/arm.zip" } });
    expect(readManifest(manifest({ version: "2.0.0", files }), URL_BASE, on({ arch: "x64" }))).toMatchObject({ file: { url: "https://example.com/studio/intel.zip" } });
    expect(readManifest(manifest({ version: "2.0.0", files }), URL_BASE, on({ platform: "win32", arch: "x64" }))).toMatchObject({ file: { url: "https://example.com/studio/win.zip" } });
    expect(readManifest(manifest({ version: "2.0.0", files: { mac: { url: "universal.zip", sha256: SHA } } }), URL_BASE, on())).toMatchObject({ file: { url: "https://example.com/studio/universal.zip" } });
    expect(manifestPlatform("win32")).toBe("windows");
  });

  it("https でない URL と形の違うものは受けない（ゲームの部品が許す localhost の http も）", () => {
    expect(readManifest(manifest({ version: "2.0.0", files: { mac: { url: "http://example.com/a.zip", sha256: SHA } } }), URL_BASE, on()).kind).toBe("invalid");
    expect(readManifest(manifest({ version: "2.0.0", files: { mac: { url: "http://localhost:1234/a.zip", sha256: SHA } } }), URL_BASE, on()).kind).toBe("invalid");
    expect(readManifest(manifest({ version: "2.0.0", files: { mac: { url: "a.zip" } } }), URL_BASE, on())).toMatchObject({ kind: "invalid", problems: [expect.stringContaining("sha256")] });
    expect(readManifest({ format: "other" }, URL_BASE, on()).kind).toBe("invalid");
    // テスト用: マニフェストの取得元が 127.0.0.1 の場合は相対 URL も許可する
    expect(readManifest(manifest({ version: "2.0.0", files: { mac: { url: "a.zip", sha256: SHA } } }), "http://127.0.0.1:9/update.json", on()).kind).toBe("available");
  });

  it("この OS のファイルが無くページがあれば、ページだけを知らせる。どちらも無ければ知らせない", () => {
    expect(readManifest(manifest({ version: "2.0.0", page: "https://example.com/dl", files: { windows: { url: "a.zip", sha256: SHA } } }), URL_BASE, on())).toMatchObject({ kind: "available", file: null, page: "https://example.com/dl" });
    expect(readManifest(manifest({ version: "2.0.0", files: { windows: { url: "a.zip", sha256: SHA } } }), URL_BASE, on()).kind).toBe("none");
  });
});

describe("取り寄せたものの確かめ（ゲームと同じ update.download）", () => {
  const body = Buffer.from("zip の中身");
  const fetchBody = async () => new Response(body);
  const sha = () => {
    const f = join(dir, "x");
    writeFileSync(f, body);
    return update.sha256File(f);
  };

  it("ハッシュが合えば置き、合わなければ何も残さない", async () => {
    const dest = join(dir, "updates/a.zip");
    await expect(update.download(fetchBody, "https://example.com/a.zip", dest, { sha256: SHA })).rejects.toThrow(/sha256/);
    expect(existsSync(dest)).toBe(false);
    expect(existsSync(`${dest}.part`)).toBe(false);
    await update.download(fetchBody, "https://example.com/a.zip", dest, { sha256: sha(), size: body.length });
    expect(readFileSync(dest)).toEqual(body);
  });

  it("書かれた大きさより大きいものは途中でやめる", async () => {
    const dest = join(dir, "a.zip");
    await expect(update.download(fetchBody, "https://example.com/a.zip", dest, { sha256: sha(), size: 1 })).rejects.toThrow(/大きい/);
    expect(existsSync(dest)).toBe(false);
  });
});

describe("アプリの場所", () => {
  it("Mac は .app、Windows はアプリのフォルダを置き換える", () => {
    expect(appLocation("/Applications/Liminalia Studio.app/Contents/MacOS/Liminalia Studio", "darwin")).toEqual({ target: "/Applications/Liminalia Studio.app", parent: "/Applications" });
    expect(appLocation("/usr/local/bin/electron", "darwin")).toBeNull();
    expect(appLocation("C:\\Users\\佐藤\\Liminalia Studio\\Liminalia Studio.exe", "win32")).toEqual({ target: "C:\\Users\\佐藤\\Liminalia Studio", parent: "C:\\Users\\佐藤" });
    expect(appLocation("/opt/liminalia/studio", "linux")).toBeNull();
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("書き込めないフォルダでは入れ替えない", () => {
    const parent = join(dir, "parent");
    const target = join(parent, "App.app");
    mkdirSync(target, { recursive: true });
    expect(canWriteInto(parent)).toBe(true);
    expect(canReplaceApp({ target, parent }, "darwin")).toBe(true);
    chmodSync(parent, 0o555);
    try {
      expect(canWriteInto(parent)).toBe(false);
      expect(canReplaceApp({ target, parent }, "darwin")).toBe(false);
    } finally {
      chmodSync(parent, 0o755);
    }
    chmodSync(target, 0o555);
    try {
      expect(canReplaceApp({ target, parent }, "darwin")).toBe(false);
    } finally {
      chmodSync(target, 0o755);
    }
    expect(existsSync(join(parent, `.liminalia-write-check-${process.pid}`))).toBe(false);
  });

  describe("Windows のアプリのフォルダ（exe の親をそのまま入れ替えるので、ほかのものがあれば入れ替えない）", () => {
    const folder = (...names: string[]) => {
      const target = join(dir, "app");
      mkdirSync(target, { recursive: true });
      for (const n of names) {
        if (n.endsWith("/")) mkdirSync(join(target, n), { recursive: true });
        else writeFileSync(join(target, n), "");
      }
      return { target, parent: dir };
    };
    const APP = ["Liminalia Studio.exe", "resources/", "locales/", "ffmpeg.dll", "chrome_100_percent.pak", "LICENSE", "version"];

    it("アプリの項目だけなら何も挙げない（大文字と小文字は区別しない）", () => {
      expect(foreignEntries(folder(...APP, "RESOURCES.PAK"), "win32")).toEqual([]);
    });

    it("インストーラーで入れたアプリのアンインストーラーはアプリのものとし、入れ替えで新しい版へ写す", () => {
      expect(foreignEntries(folder(...APP, "Uninstall.exe"), "win32")).toEqual([]);
      expect(WINDOWS_SWAP_SCRIPT).toContain('[IO.Path]::Combine($Target, "Uninstall.exe")');
      expect(WINDOWS_SWAP_SCRIPT.indexOf("Uninstall.exe")).toBeLessThan(WINDOWS_SWAP_SCRIPT.indexOf("Move-WithRetry $Target $Backup"));
    });

    it("知らないファイルやフォルダを一つでも見つける", () => {
      const loc = folder(...APP, "レポート.docx", "作品/");
      expect(foreignEntries(loc, "win32").sort()).toEqual(["レポート.docx", "作品"].sort());
      expect(canReplaceApp(loc, "win32")).toBe(false);
    });

    it("新しい zip の直下の項目は知っているものとして扱う", () => {
      const loc = folder(...APP, "new_engine.dll");
      expect(foreignEntries(loc, "win32")).toEqual(["new_engine.dll"]);
      const known = zipAppEntries(["Liminalia Studio/new_engine.dll", "Liminalia Studio/resources/app/package.json", "Liminalia Studio/locales/ja.pak", "other/x"]);
      expect(known.sort()).toEqual(["locales", "new_engine.dll", "resources"]);
      expect(foreignEntries(loc, "win32", known)).toEqual([]);
    });

    it("書き込みの確かめの残りは数えない。読めないフォルダは入れ替えない", () => {
      expect(foreignEntries(folder(...APP, ".liminalia-write-check-99"), "win32")).toEqual([]);
      expect(foreignEntries({ target: join(dir, "無い"), parent: dir }, "win32")).toEqual([join(dir, "無い")]);
    });

    it("Mac は .app が丸ごとアプリなので見ない", () => {
      expect(foreignEntries(folder("anything"), "darwin")).toEqual([]);
    });
  });

  it("開発時と、Gatekeeper が移して動かしているアプリは入れ替えない", () => {
    expect(canReplaceApp(null, "darwin")).toBe(false);
    expect(canReplaceApp({ target: `${dir}/AppTranslocation/x/d/App.app`, parent: dir }, "darwin")).toBe(false);
  });

  it("zip の外を指す名前を見つける", () => {
    expect(unsafeZipEntries(["Liminalia Studio.app/Contents/Info.plist", "a/./b"])).toEqual([]);
    expect(unsafeZipEntries(["../evil", "/abs", "C:\\x", "a/../../b", "ok"])).toEqual(["../evil", "/abs", "C:\\x", "a/../../b"]);
  });

  it("署名の持ち主が変わる入れ替えを止める", () => {
    expect(teamIdentifier("Identifier=x\nTeamIdentifier=ABCDE12345\nSealed")).toBe("ABCDE12345");
    expect(teamIdentifier("Identifier=x\nTeamIdentifier=not set\n")).toBeNull();
    expect(teamProblem(null, null)).toBeNull();
    expect(teamProblem(null, "ABCDE12345")).toBeNull();
    expect(teamProblem("ABCDE12345", "ABCDE12345")).toBeNull();
    expect(teamProblem("ABCDE12345", null)).toContain("一致しない");
    expect(teamProblem("ABCDE12345", "ZZZZZ99999")).toContain("一致しない");
  });
});

describe("入れ替えの処理の組み立て", () => {
  it("Windows はアプリの隣に展開し、PowerShell に引数で渡す", () => {
    const loc = appLocation("D:\\Apps\\Liminalia Studio\\Liminalia Studio.exe", "win32")!;
    const plan = swapPlan(loc, "C:\\Users\\a\\AppData\\Roaming\\Liminalia Studio\\updates", "win32");
    expect(plan.incoming).toBe("D:\\Apps\\.liminalia-studio-update\\Liminalia Studio");
    expect(plan.backup).toBe("D:\\Apps\\.liminalia-studio-old");
    expect(plan.result).toBe("C:\\Users\\a\\AppData\\Roaming\\Liminalia Studio\\updates\\result.json");
    const c = swapCommand(plan, 42, "C:\\u\\swap.ps1", "win32");
    expect(c.cmd).toBe("powershell.exe");
    expect(c.args.slice(c.args.indexOf("-File"))).toEqual(["-File", "C:\\u\\swap.ps1", "-AppPid", "42", "-Target", "D:\\Apps\\Liminalia Studio", "-Incoming", plan.incoming, "-Backup", plan.backup, "-Result", plan.result, "-ExeName", "Liminalia Studio.exe", "-Started", plan.started, "-WaitSeconds", String(START_WAIT_SECONDS)]);
    expect(START_WAIT_SECONDS).toBe(60);
    // PowerShell スクリプトの param 定義と引数名が一致することを確認する
    for (const name of ["AppPid", "Target", "Incoming", "Backup", "Result", "ExeName", "Started", "WaitSeconds"]) expect(WINDOWS_SWAP_SCRIPT).toContain(`$${name}`);
  });

  it("Mac は sh に引数で渡し、open へ環境変数を引き継ぐ", () => {
    const plan = swapPlan({ target: "/A/Liminalia Studio.app", parent: "/A" }, "/U/updates", "darwin");
    expect(plan.incoming).toBe("/A/.liminalia-studio-update/Liminalia Studio.app");
    expect(plan.backup.endsWith(".app")).toBe(true);
    expect(swapCommand(plan, 7, "/U/swap.sh", "darwin", { LIMINALIA_STUDIO_USER_DATA: "/tmp/ud" }).args).toEqual(["/U/swap.sh", "7", "/A/Liminalia Studio.app", plan.incoming, plan.backup, "/U/updates/result.json", "/U/updates/started", "60", "--env", "LIMINALIA_STUDIO_USER_DATA=/tmp/ud"]);
  });

  it("スクリプトは英数字だけで書く（Windows の PowerShell は BOM の無い UTF-8 を読み違える）", () => {
    for (const script of [MAC_SWAP_SCRIPT, WINDOWS_SWAP_SCRIPT]) expect(script).toMatch(/^[\x09\x0a\x20-\x7e]*$/);
  });

  it("Windows の処理は Mac と同じ順で進む（PowerShell は Windows の CI でだけ動かす）", () => {
    // 起動完了マーカーの確認前に旧バージョンを削除せず、タイムアウト時は停止してロールバックし、起動確認後に旧バージョンを削除して done を書き込む
    const order = (script: string, ...marks: string[]) => marks.map((m) => script.indexOf(m));
    const win = order(WINDOWS_SWAP_SCRIPT, "$err = Launch $Target", "[IO.File]::Exists($Started)", "Stop-NewApp\n", 'Report $false "no-start"', "[void](Remove-WithRetry $Backup)", 'Report $true "done"');
    const mac = order(MAC_SWAP_SCRIPT, 'if ! launch "$target"', '[ ! -e "$started" ]', "stop_new TERM", "report false no-start", 'rm -rf "$backup"\nreport', "report true done");
    for (const list of [win, mac]) {
      expect(list.every((at) => at >= 0), list.join()).toBe(true);
      expect([...list].sort((a, b) => a - b)).toEqual(list);
    }
  });

  it("前の入れ替えの結果を読む（正は今の版）", () => {
    const result = join(dir, "result.json");
    const pending = { from: "1.0.0", to: "1.1.0", zip: "z", staging: "s", result };
    expect(updateOutcome(pending, "1.1.0")).toEqual({ kind: "updated" });
    expect(updateOutcome(pending, "1.0.0")).toEqual({ kind: "failed", code: "unknown", detail: "" });
    writeFileSync(result, '{"ok":false,"code":"replace","detail":"busy"}');
    expect(updateOutcome(pending, "1.0.0")).toEqual({ kind: "failed", code: "replace", detail: "busy" });
  });

  it("旧版が先に起動されても入れ替えの結果を待ち、結果が無ければ不明のまま残す", async () => {
    const result = join(dir, "result.json");
    const pending = { from: "1.0.0", to: "1.1.0", zip: "z", staging: "s", result };
    setTimeout(() => writeFileSync(result, '{"ok":false,"code":"backup","detail":"busy"}'), 20);
    expect(await waitForPendingOutcome(pending, "1.0.0", 1000, 5)).toEqual({ kind: "failed", code: "backup", detail: "busy" });
    rmSync(result);
    expect(await waitForPendingOutcome(pending, "1.0.0", 20, 5)).toEqual({ kind: "failed", code: "unknown", detail: "" });
  });
});

/** アップデート差し替えテスト用のフィクスチャ（旧アプリ、新アプリ、終了済み PID）。 */
function swapFixture(root: string) {
  const parent = join(root, "apps");
  const target = join(parent, "Liminalia Studio.app");
  const staging = join(parent, ".liminalia-studio-update");
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, "version"), "old");
  mkdirSync(join(staging, "Liminalia Studio.app"), { recursive: true });
  writeFileSync(join(staging, "Liminalia Studio.app/version"), "new");
  const plan = swapPlan({ target, parent }, root, "darwin");
  const ended = spawnSync(process.execPath, ["-e", "0"]).pid;
  return { plan, target, ended };
}

describe.skipIf(process.platform === "win32")("Mac の入れ替えの処理（sh を実際に動かす）", () => {
  /**
   * open コマンドのモックで起動履歴を記録する。fails 回失敗させ、start が true（既定）なら起動完了マーカーを作成する。
   * start が "stuck" の場合はマーカーを作成せず、target 内の実行ファイルが存在すればバックグラウンドで起動したままにする。
   */
  function run(plan: ReturnType<typeof swapPlan>, pid: number, fails = 0, start: true | "stuck" = true) {
    const bin = join(dir, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(dir, "open-fails"), String(fails));
    const marker = start === true ? `: > "${plan.started}"\n` : `if [ -x "${plan.target}/Contents/MacOS/app" ]; then "${plan.target}/Contents/MacOS/app" 600 >/dev/null 2>&1 & echo $! > "${dir}/stuck-pid"; fi\n`;
    // 旧バージョンへのロールバック後に呼ばれる open のモック
    writeFileSync(join(bin, "open"), `#!/bin/sh\nn=$(cat "${dir}/open-fails")\nif [ "$n" -gt 0 ]; then echo $((n - 1)) > "${dir}/open-fails"; exit 1; fi\necho "$*" >> "${dir}/opened"\n${marker}`, { mode: 0o755 });
    const script = join(dir, "swap.sh");
    writeFileSync(script, MAC_SWAP_SCRIPT);
    const { cmd, args } = swapCommand(plan, pid, script, "darwin", { LIMINALIA_STUDIO_USER_DATA: "/tmp/ud" }, 1);
    return spawnSync(cmd, args, { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: "utf8" });
  }
  const opened = () => readFileSync(join(dir, "opened"), "utf8");
  const code = (plan: ReturnType<typeof swapPlan>) => JSON.parse(readFileSync(plan.result, "utf8")) as { ok: boolean; code: string };

  it("終わるのを待ってから置き換えて開く", () => {
    const { plan, target, ended } = swapFixture(dir);
    const r = run(plan, ended);
    expect(r.status).toBe(0);
    expect(readFileSync(join(target, "version"), "utf8")).toBe("new");
    expect(existsSync(plan.backup)).toBe(false);
    expect(code(plan)).toEqual({ ok: true, code: "done" });
    expect(opened()).toBe(`-n --env LIMINALIA_STUDIO_USER_DATA=/tmp/ud ${target}\n`);
  });

  it("新しいアプリが起動できた目印が来なければ、前のアプリを戻して開く", () => {
    const { plan, target, ended } = swapFixture(dir);
    const r = run(plan, ended, 0, "stuck");
    expect(r.status).toBe(1);
    expect(readFileSync(join(target, "version"), "utf8")).toBe("old");
    expect(existsSync(plan.backup)).toBe(false);
    expect(code(plan)).toEqual({ ok: false, code: "no-start" });
    expect(opened().trim().split("\n")).toHaveLength(2);
  });

  it("目印が来なければ、動いたままの新しいアプリを止める", () => {
    const { plan, target, ended } = swapFixture(dir);
    // 新アプリの実行ファイルとして sleep バイナリを配置する
    const exe = join(plan.incoming, "Contents/MacOS");
    mkdirSync(exe, { recursive: true });
    cpSync(spawnSync("which", ["sleep"], { encoding: "utf8" }).stdout.trim(), join(exe, "app"));
    const r = run(plan, ended, 0, "stuck");
    expect(r.status).toBe(1);
    expect(readFileSync(join(target, "version"), "utf8")).toBe("old");
    const stuck = Number(readFileSync(join(dir, "stuck-pid"), "utf8"));
    expect(stuck).toBeGreaterThan(0);
    expect(() => process.kill(stuck, 0)).toThrow();
    expect(code(plan).code).toBe("no-start");
  });

  it("目印を待つ間は前のアプリを消さない", async () => {
    const { plan, ended } = swapFixture(dir);
    const bin = join(dir, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "open"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const script = join(dir, "swap.sh");
    writeFileSync(script, MAC_SWAP_SCRIPT);
    const { cmd, args } = swapCommand(plan, ended, script, "darwin", {}, 30);
    const child = spawn(cmd, args, { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, stdio: "ignore" });
    const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
    try {
      await expect.poll(() => readFileSync(join(plan.target, "version"), "utf8").trim(), { timeout: 10_000 }).toBe("new");
      await new Promise((r) => setTimeout(r, 800));
      expect(existsSync(plan.backup)).toBe(true);
      expect(existsSync(plan.result)).toBe(false);
      writeFileSync(plan.started, "");
      expect(await exited).toBe(0);
      expect(existsSync(plan.backup)).toBe(false);
      expect(JSON.parse(readFileSync(plan.result, "utf8"))).toEqual({ ok: true, code: "done" });
    } finally {
      child.kill();
    }
  });

  it("新しいアプリを置けなければ、前のアプリを戻して開く", () => {
    const { plan, target, ended } = swapFixture(dir);
    rmSync(plan.incoming, { recursive: true });
    const r = run(plan, ended);
    expect(r.status).toBe(1);
    expect(readFileSync(join(target, "version"), "utf8")).toBe("old");
    expect(existsSync(plan.backup)).toBe(false);
    expect(code(plan)).toEqual({ ok: false, code: "replace" });
    expect(opened()).toContain(target);
  });

  it("新しいアプリを開けなければ、前のアプリを戻して開く", () => {
    const { plan, target, ended } = swapFixture(dir);
    const r = run(plan, ended, 1);
    expect(r.status).toBe(1);
    expect(readFileSync(join(target, "version"), "utf8")).toBe("old");
    expect(code(plan)).toEqual({ ok: false, code: "launch" });
    expect(opened()).toContain(target);
  });

  it("前のアプリをよけられなければ、何も変えずに開く", () => {
    const { plan, target, ended } = swapFixture(dir);
    // インストール先親ディレクトリの書き込み権限を外し、リネームを失敗させる
    const parent = join(dir, "apps");
    chmodSync(parent, 0o555);
    try {
      const r = run(plan, ended);
      expect(r.status).toBe(1);
    } finally {
      chmodSync(parent, 0o755);
    }
    expect(readFileSync(join(target, "version"), "utf8")).toBe("old");
    expect(code(plan)).toEqual({ ok: false, code: "backup" });
  });
});

/** パスに \<folder>\ を含むプロセスを停止し、最大 10 秒間終了を待機する PowerShell ワンライナーを返す。 */
function stopLaunched(folder: string): string {
  const needle = `\\${folder}\\`.replace(/'/g, "''");
  const running = `@(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.IndexOf('${needle}', [StringComparison]::OrdinalIgnoreCase) -ge 0 })`;
  return `for ($i = 0; $i -lt 40; $i++) { $p = ${running}; if ($p.Count -eq 0) { break }; $p | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 250 }`;
}

describe.runIf(process.platform === "win32")("Windows の入れ替えの処理（PowerShell を実際に動かす。Windows の CI で流れる）", () => {
  // 差し替えスクリプトは最後にアプリ（テストではコピーした whoami.exe）を起動してすぐ終了するため、起動プロセスが残存する場合がある。
  // プロセス実行中は作業ディレクトリを兼ねる対象フォルダの削除が EBUSY で失敗するため、プロセス停止を待ってからクリーンアップする。
  // TEMP 環境変数が RUNNER~1 のような 8.3 短縮名でもプロセスの実パスは長形式になることがあるため、一時ディレクトリ名で照合する。
  afterEach(() => {
    spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", stopLaunched(basename(dir))], { encoding: "utf8" });
  });

  function fixture() {
    const parent = join(dir, "apps");
    const target = join(parent, "Liminalia Studio");
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "version"), "old");
    cpSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "whoami.exe"), join(target, "Liminalia Studio.exe"));
    const plan = swapPlan({ target, parent }, dir, "win32");
    mkdirSync(plan.incoming, { recursive: true });
    writeFileSync(join(plan.incoming, "version"), "new");
    cpSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "whoami.exe"), join(plan.incoming, "Liminalia Studio.exe"));
    const ended = spawnSync(process.execPath, ["-e", "0"]).pid;
    const script = join(dir, "swap.ps1");
    writeFileSync(script, WINDOWS_SWAP_SCRIPT);
    return { plan, target, ended, script };
  }

  it("置き換えて開く", () => {
    const { plan, target, ended, script } = fixture();
    // whoami.exe は起動完了マーカーを出力しないため、あらかじめマーカーファイルを作成しておく
    writeFileSync(plan.started, "");
    const { cmd, args } = swapCommand(plan, ended, script, "win32");
    const r = spawnSync(cmd, args, { encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(join(target, "version"), "utf8")).toBe("new");
    expect(existsSync(plan.backup)).toBe(false);
    expect(JSON.parse(readFileSync(plan.result, "utf8"))).toMatchObject({ ok: true, code: "done" });
  }, 60_000);

  it("新しいアプリが起動できた目印が来なければ、前のアプリを戻す", () => {
    const { plan, target, ended, script } = fixture();
    const { cmd, args } = swapCommand(plan, ended, script, "win32", {}, 1);
    const r = spawnSync(cmd, args, { encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(readFileSync(join(target, "version"), "utf8")).toBe("old");
    expect(existsSync(plan.backup)).toBe(false);
    expect(JSON.parse(readFileSync(plan.result, "utf8"))).toMatchObject({ ok: false, code: "no-start" });
  }, 120_000);

  it("新しいアプリを置けなければ、前のアプリを戻す", () => {
    const { plan, target, ended, script } = fixture();
    rmSync(plan.incoming, { recursive: true });
    const { cmd, args } = swapCommand(plan, ended, script, "win32");
    const r = spawnSync(cmd, args, { encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(readFileSync(join(target, "version"), "utf8")).toBe("old");
    expect(JSON.parse(readFileSync(plan.result, "utf8"))).toMatchObject({ ok: false, code: "replace" });
  }, 120_000);
});

describe("Windows 版の zip を展開する（ワーカーが使う update.extractZip）", () => {
  it("zipFolder で作った zip から、日本語の名前のまま展開する", async () => {
    const src = join(dir, "src");
    mkdirSync(join(src, "Liminalia Studio/resources/app/素材"), { recursive: true });
    writeFileSync(join(src, "Liminalia Studio/Liminalia Studio.exe"), "exe");
    writeFileSync(join(src, "Liminalia Studio/resources/app/素材/絵.txt"), "絵");
    const zip = join(dir, "a.zip");
    await zipFolder(src, "Liminalia Studio", zip);
    expect(update.listZip(zip).map((e) => e.name)).toContain("Liminalia Studio/Liminalia Studio.exe");
    expect(update.extractZip(zip, join(dir, "out"))).toBe(2);
    expect(readFileSync(join(dir, "out/Liminalia Studio/resources/app/素材/絵.txt"), "utf8")).toBe("絵");
  });
});

describe("配信物を作る", () => {
  it("out/<版>/ の zip を写し、相対の URL の update.json を作る", () => {
    const from = join(dir, "1.2.0");
    mkdirSync(from);
    writeFileSync(join(from, "Liminalia-Studio-1.2.0-mac-arm64.zip"), "mac");
    writeFileSync(join(from, "Liminalia-Studio-1.2.0-windows-x64.zip"), "windows");
    writeFileSync(join(from, "Liminalia-Studio-1.1.0-mac-arm64.zip"), "old");
    const out = join(from, "update");
    const m = makeStudioManifest({ version: "1.2.0", from, out, notes: { ja: "直しました" } });
    expect(Object.keys(m.app?.files ?? {}).sort()).toEqual(["mac-arm64", "windows"]);
    expect(existsSync(join(out, "Liminalia-Studio-1.2.0-mac-arm64.zip"))).toBe(true);
    expect(existsSync(join(out, "Liminalia-Studio-1.1.0-mac-arm64.zip"))).toBe(false);
    const written = JSON.parse(readFileSync(join(out, "update.json"), "utf8")) as unknown;
    expect(readManifest(written, "https://example.com/d/update.json", on())).toMatchObject({ version: "1.2.0", notes: "直しました", file: { url: "https://example.com/d/Liminalia-Studio-1.2.0-mac-arm64.zip", size: 3 } });
    expect(readManifest(written, "https://example.com/d/update.json", on({ platform: "win32", arch: "x64" }))).toMatchObject({ file: { url: "https://example.com/d/Liminalia-Studio-1.2.0-windows-x64.zip" } });
  });

  it("zip が無ければ止める", () => {
    expect(() => makeStudioManifest({ version: "9.9.9", from: dir, out: join(dir, "update") })).toThrow(/studio:package/);
  });
});
