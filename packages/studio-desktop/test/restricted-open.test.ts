import { describe, expect, it, vi } from "vitest";
import { allowPlugins, decideRestricted, downloadMark, engineEnv, parseRestrictedRecord, rememberAllowed, rememberRestricted, serializeRestrictedRecord, type MarkReader } from "../src/shared/restricted-open.ts";

/**
 * 外部ダウンロードプロジェクトの制限モード判定ロジック（shared/restricted-open.ts）の単体テスト。
 * OS 検疫属性の判定、許可／制限リストの永続化、エンジン環境変数の構築、およびネイティブ確認経由のみの制限解除を検証する。
 */

const root = "/Users/a/Downloads/作品";

/** `xattr` コマンド出力をシミュレートする macOS 用モック MarkReader を生成する。 */
function macReader(names: Record<string, string | Error>): MarkReader & { calls: string[][] } {
  const calls: string[][] = [];
  return {
    platform: "darwin",
    calls,
    async run(command, args) {
      calls.push([command, ...args]);
      const r = names[args[0]!];
      if (r === undefined || r instanceof Error) return { ok: false };
      return { ok: true, stdout: r };
    },
    async readText() {
      throw new Error("Mac では読まない");
    },
  };
}

/** `Zone.Identifier` 代替データストリーム読み取りをシミュレートする Windows 用モック MarkReader を生成する。 */
function windowsReader(text: string | NodeJS.ErrnoException): MarkReader & { paths: string[] } {
  const paths: string[] = [];
  return {
    platform: "win32",
    paths,
    async run() {
      throw new Error("Windows では動かさない");
    },
    async readText(path) {
      paths.push(path);
      if (typeof text !== "string") throw text;
      return text;
    },
  };
}

const errno = (code: string) => Object.assign(new Error(code), { code });

describe("ダウンロードした印", () => {
  it("Mac: フォルダか liminalia.json に com.apple.quarantine があれば印あり", async () => {
    expect(await downloadMark(root, macReader({ [root]: "com.apple.provenance\ncom.apple.quarantine\n", [`${root}/liminalia.json`]: "" }))).toBe("marked");
    expect(await downloadMark(root, macReader({ [root]: "", [`${root}/liminalia.json`]: "com.apple.quarantine\n" }))).toBe("marked");
  });

  it("Mac: どちらにも無ければ印なし（ほかの拡張属性は見ない）", async () => {
    const reader = macReader({ [root]: "com.apple.provenance\n", [`${root}/liminalia.json`]: "com.apple.lastuseddate#PS\n" });
    expect(await downloadMark(root, reader)).toBe("none");
    // ネイティブアドオンを使わず `/usr/bin/xattr` で拡張属性名一覧のみを取得していることを検証
    expect(reader.calls).toEqual([
      ["/usr/bin/xattr", root],
      ["/usr/bin/xattr", `${root}/liminalia.json`],
    ]);
  });

  it("Mac: 読めなければ分からない（印のあるほうが見つかれば印あり）", async () => {
    expect(await downloadMark(root, macReader({ [root]: new Error("timeout"), [`${root}/liminalia.json`]: "" }))).toBe("unknown");
    expect(await downloadMark(root, macReader({ [root]: new Error("timeout"), [`${root}/liminalia.json`]: "com.apple.quarantine" }))).toBe("marked");
  });

  it("Windows: liminalia.json の Zone.Identifier の ZoneId が 3 以上なら印あり", async () => {
    const reader = windowsReader("[ZoneTransfer]\r\nZoneId=3\r\nReferrerUrl=https://example.com/\r\n");
    expect(await downloadMark("C:\\Users\\a\\作品", reader)).toBe("marked");
    expect(reader.paths).toEqual(["C:\\Users\\a\\作品\\liminalia.json:Zone.Identifier"]);
    expect(await downloadMark("C:\\p", windowsReader("[ZoneTransfer]\nZoneId=4\n"))).toBe("marked");
  });

  it("Windows: ストリームが無いか、ZoneId が 2 以下なら印なし", async () => {
    expect(await downloadMark("C:\\p", windowsReader(errno("ENOENT")))).toBe("none");
    expect(await downloadMark("C:\\p", windowsReader("[ZoneTransfer]\r\nZoneId=2\r\n"))).toBe("none");
    expect(await downloadMark("C:\\p", windowsReader("[ZoneTransfer]\r\nZoneId=0\r\n"))).toBe("none");
  });

  it("Windows: 読めないか、中身が分からなければ分からない", async () => {
    expect(await downloadMark("C:\\p", windowsReader(errno("EACCES")))).toBe("unknown");
    expect(await downloadMark("C:\\p", windowsReader("壊れた中身"))).toBe("unknown");
  });

  it("Linux: 印が無いので、いつも印なし（何も読まない）", async () => {
    const reader: MarkReader = { platform: "linux", run: vi.fn(), readText: vi.fn() };
    expect(await downloadMark(root, reader)).toBe("none");
    expect(reader.run).not.toHaveBeenCalled();
    expect(reader.readText).not.toHaveBeenCalled();
  });
});

describe("制限付きで開くかの判断", () => {
  const empty = parseRestrictedRecord(undefined);

  const version = "a".repeat(64);
  it("未承認で実行コードがない作品だけを通常で開き、手動制限と検疫を維持する", async () => {
    const review = vi.fn(async () => version);
    const normal = await decideRestricted(empty, root, async () => "none", undefined, review);
    expect(normal.restricted).toBe(false);
    expect(normal.record).toEqual(rememberAllowed(empty, root, version));
    for (const mark of ["unknown", "marked"] as const) {
      expect((await decideRestricted(empty, root, async () => mark, undefined, review)).restricted).toBe(true);
    }
    expect((await decideRestricted(rememberRestricted(empty, root), root, async () => "none", undefined, review)).restricted).toBe(true);
    expect(review).toHaveBeenCalledTimes(1);
    expect((await decideRestricted(empty, root, async () => "none", undefined, async () => undefined)).restricted).toBe(true);
  });

  it("初回は印がなくても制限付きで開き、記録は変えない", async () => {
    const r = await decideRestricted(empty, root, async () => "none");
    expect(r.restricted).toBe(true);
    expect(r.record).toBe(empty);
  });

  it("印のある作品は制限付きで開き、覚える", async () => {
    const r = await decideRestricted(empty, root, async () => "marked");
    expect(r.restricted).toBe(true);
    expect(r.record.restricted).toEqual([root]);
  });

  it("印を読めない作品は、そのときだけ制限付きで開き、覚えない（一度の失敗で自分の作品をずっと制限付きにしない）", async () => {
    const r = await decideRestricted(empty, root, async () => "unknown");
    expect(r.restricted).toBe(true);
    expect(r.record).toBe(empty);
  });

  it("一度制限付きにした作品は、印が消えても制限付きのまま（Windows の書き直しで印が落ちる、メニューの制限付きで開く）", async () => {
    const record = rememberRestricted(empty, root);
    const mark = vi.fn(async () => "none" as const);
    const r = await decideRestricted(record, `${root}/`, mark);
    expect(r.restricted).toBe(true);
    expect(mark).not.toHaveBeenCalled();
  });

  it("プラグインを読み込むと決めた作品は、印があっても今までどおり開く", async () => {
    const record = rememberAllowed(rememberRestricted(empty, root), root, version);
    expect(record.restricted).toEqual([]);
    const mark = vi.fn(async () => "marked" as const);
    const r = await decideRestricted(record, root, mark, async (digest) => digest === version);
    expect(r.restricted).toBe(false);
    expect(mark).not.toHaveBeenCalled();
  });

  it("パスだけの旧許可・重複版・明示的な拒否からは自動許可しない", async () => {
    const row = { root, digest: version };
    for (const record of [
      { allowed: [root] },
      { allowed: [root], versions: [row, row] },
      { allowed: [root], versions: [row], restricted: [root] },
      { allowed: [root], versions: [{ root, digest: "old" }] },
    ]) {
      const r = await decideRestricted(parseRestrictedRecord(record), root, async () => "none", async () => true);
      expect(r.restricted).toBe(true);
      expect(r.record.versions).toBeUndefined();
    }
  });

  it("異なる版や読み取り不能で失効した許可は、再起動して内容が戻っても使わない", async () => {
    const old = rememberAllowed(empty, root, version);
    const r = await decideRestricted(old, root, async () => "none", async () => false);
    expect(r.restricted).toBe(true);
    const next = parseRestrictedRecord(JSON.parse(serializeRestrictedRecord(r.record)));
    expect((await decideRestricted(next, root, async () => "none", async () => true)).restricted).toBe(true);
    expect((await decideRestricted(rememberAllowed(next, root, version), root, async () => "none", async () => true)).restricted).toBe(false);
  });

  it("メニューの制限付きで開くは、読み込むと決めた作品も制限付きに戻す", () => {
    const record = rememberRestricted(rememberAllowed(empty, root, version), root);
    expect(record).toEqual({ allowed: [], restricted: [root] });
  });

  it("記録の読み取りと書き込み（壊れていれば空、同じフォルダは一つ）", () => {
    expect(parseRestrictedRecord("壊れた")).toEqual({ allowed: [], restricted: [] });
    expect(parseRestrictedRecord({ allowed: ["/a", "/A/", 3], restricted: "x" })).toEqual({ allowed: ["/a"], restricted: [] });
    const record = rememberAllowed(rememberRestricted(empty, "/b"), "/a", version);
    expect(parseRestrictedRecord(JSON.parse(serializeRestrictedRecord(record)))).toEqual(record);
  });
});

describe("プラグインを読み込む（制限を外す）", () => {
  const steps = () => ({ remember: vi.fn(), restart: vi.fn(async () => undefined) });

  it("メインの確認で読み込むと選んだときだけ、覚えて起動し直す", async () => {
    const s = steps();
    expect(await allowPlugins({ restricted: true, busy: false, confirm: async () => true, ...s })).toBe("allowed");
    expect(s.remember).toHaveBeenCalledTimes(1);
    expect(s.restart).toHaveBeenCalledTimes(1);
  });

  it("確認した版を保存できなかった場合は再起動しない", async () => {
    const s = steps();
    expect(await allowPlugins({ restricted: true, busy: false, confirm: async () => true, ...s, remember: () => false })).toBe("cancelled");
    expect(s.restart).not.toHaveBeenCalled();
  });

  it("ページから頼まれただけでは外さない（確認でやめたら、覚えず起動し直さない）", async () => {
    const s = steps();
    expect(await allowPlugins({ restricted: true, busy: false, confirm: async () => false, ...s })).toBe("cancelled");
    expect(s.remember).not.toHaveBeenCalled();
    expect(s.restart).not.toHaveBeenCalled();
  });

  it("制限付きでない作品と、確認を出している途中は、確認を出さない", async () => {
    for (const o of [{ restricted: false, busy: false }, { restricted: true, busy: true }]) {
      const s = steps();
      const confirm = vi.fn(async () => true);
      expect(await allowPlugins({ ...o, confirm, ...s })).not.toBe("allowed");
      expect(confirm).not.toHaveBeenCalled();
      expect(s.remember).not.toHaveBeenCalled();
    }
  });
});

describe("エンジンのプロセスの環境変数", () => {
  const base = { PATH: "/usr/bin", HOME: "/Users/a", LIMINALIA_PLUGIN_CATALOG: "/mine" };

  it("制限付きなら LIMINALIA_RESTRICTED=1 を渡す（外から渡した 0 より優先）", () => {
    expect(engineEnv({ ...base, LIMINALIA_RESTRICTED: "0" }, { restricted: true, platform: "darwin" }).LIMINALIA_RESTRICTED).toBe("1");
  });

  it("制限付きでなければ足さない（ほかは今までどおり）", () => {
    const env = engineEnv(base, { restricted: false, platform: "darwin" });
    expect(env.LIMINALIA_RESTRICTED).toBeUndefined();
    expect(env).toMatchObject({ HOME: "/Users/a", NO_COLOR: "1", FORCE_COLOR: "0", LIMINALIA_PLUGIN_CATALOG: "/mine", PATH: "/usr/bin:/opt/homebrew/bin:/usr/local/bin" });
    expect(engineEnv(base, { restricted: false, platform: "win32" }).PATH).toBe("/usr/bin");
  });
});
