import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { alreadyPublished, distTag, publishAll, tarballName } from "../npm-publish.mjs";

/** npm 公開スクリプト（scripts/npm-publish.mjs、release.yml から実行）の単体テスト。npm コマンド呼び出しはモックで検証する。 */

const names = ["@liminalia/lang", "@liminalia/web", "@liminalia/cli"];
const notFound = { status: 1, stdout: '{"error":{"code":"E404"}}', stderr: "npm error code E404" };

/** npm CLI のモック。published に登録済みのパッケージ@バージョンは view で返し、publish 呼び出しは実行順に記録する。 */
function fakeNpm(published = new Set(), failOn = null) {
  const calls = [];
  const run = (args) => {
    calls.push(args);
    if (args[0] === "view") return published.has(args[1]) ? { status: 0, stdout: `"${args[1].split("@").pop()}"\n`, stderr: "" } : notFound;
    if (args[0] === "publish" && failOn && args[1].includes(failOn)) return { status: 1, stdout: "", stderr: "npm error code E403" };
    return { status: 0, stdout: "", stderr: "" };
  };
  return { run, calls, publishes: () => calls.filter((c) => c[0] === "publish" || (c[0] === "stage" && c[1] === "publish")) };
}

function withTarballs(version, list, fn) {
  const dir = mkdtempSync(join(tmpdir(), "liminalia-npm-publish-test-"));
  try {
    for (const name of list) writeFileSync(join(dir, tarballName(name, version)), "");
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("npm への公開", () => {
  it("tarball の名前は npm pack と同じ、版に - が入れば dist-tag は next", () => {
    expect(tarballName("@liminalia/ks-import", "1.2.3")).toBe("liminalia-ks-import-1.2.3.tgz");
    expect(distTag("1.2.3")).toBe("latest");
    expect(distTag("1.2.3-beta.1")).toBe("next");
  });

  it("依存の順に、公開で、dist-tag を付けて出す", () => {
    const npm = fakeNpm();
    const r = withTarballs("1.2.3", names, (dir) => publishAll({ dir, version: "1.2.3", names, run: npm.run, log: () => {} }));
    expect(r).toEqual({ published: names, skipped: [], tag: "latest" });
    expect(npm.publishes().map((c) => [c[1].split("/").pop(), ...c.slice(2)])).toEqual(names.map((n) => [tarballName(n, "1.2.3"), "--access", "public", "--tag", "latest"]));
  });

  it("tarball が一つでも足りなければ、一つも出さずに止める", () => {
    const npm = fakeNpm();
    withTarballs("1.2.3", names.slice(0, 2), (dir) => {
      expect(() => publishAll({ dir, version: "1.2.3", names, run: npm.run, log: () => {} })).toThrow("liminalia-cli-1.2.3.tgz");
    });
    expect(npm.calls).toEqual([]);
  });

  it("もう npm にある版は飛ばす（途中で落ちたあと、同じ版で動かし直すと続きから出す）", () => {
    const first = fakeNpm(new Set(), "liminalia-web");
    withTarballs("1.2.3", names, (dir) => {
      expect(() => publishAll({ dir, version: "1.2.3", names, run: first.run, log: () => {} })).toThrow("出したもの: @liminalia/lang");
      const again = fakeNpm(new Set(["@liminalia/lang@1.2.3"]));
      const r = publishAll({ dir, version: "1.2.3", names, run: again.run, log: () => {} });
      expect(r).toMatchObject({ published: ["@liminalia/web", "@liminalia/cli"], skipped: ["@liminalia/lang"] });
    });
  });

  it("--dry-run は npm publish --dry-run にする。版の形が違えば止める", () => {
    const npm = fakeNpm();
    withTarballs("1.2.3-rc.1", names, (dir) => publishAll({ dir, version: "1.2.3-rc.1", names, run: npm.run, dryRun: true, log: () => {} }));
    expect(npm.publishes().every((c) => c.includes("--dry-run") && c.includes("next"))).toBe(true);
    expect(() => publishAll({ dir: tmpdir(), version: "v1.2.3", names, run: npm.run })).toThrow("1.2.3 の形");
  });

  it("あるかを確かめられない（つながらないなど）ときは、無いことにせず止める", () => {
    expect(alreadyPublished("@liminalia/lang", "1.2.3", () => notFound)).toBe(false);
    expect(() => alreadyPublished("@liminalia/lang", "1.2.3", () => ({ status: 1, stdout: "", stderr: "npm error code ECONNRESET" }))).toThrow("確かめられません");
  });

  it("--stage は npm stage publish で承認待ちにし、--provenance を付けられる", () => {
    const npm = fakeNpm();
    withTarballs("1.2.3", names, (dir) => publishAll({ dir, version: "1.2.3", names, run: npm.run, stage: true, provenance: true, log: () => {} }));
    expect(npm.publishes().map((c) => [c[0], c[1], ...c.slice(3)])).toEqual(names.map(() => ["stage", "publish", "--access", "public", "--tag", "latest", "--provenance"]));
  });

  it("承認待ちを再提出したときも 409 は照合が必要なので停止する", () => {
    const run = (args) => args[0] === "view" ? notFound : { status: 1, stdout: "", stderr: "npm error code E409" };
    expect(() => withTarballs("1.2.3", names, (dir) => publishAll({ dir, version: "1.2.3", names, run, stage: true, log: () => {} }))).toThrow(/E409/);
  });

  it("--same-as は、比べる tarball と中身が一つでも違えば一つも出さずに止める", () => {
    const npm = fakeNpm();
    withTarballs("1.2.3", names, (dir) =>
      withTarballs("1.2.3", names, (other) => {
        const same = publishAll({ dir, version: "1.2.3", names, run: npm.run, sameAs: other, differences: () => [], log: () => {} });
        expect(same.published).toEqual(names);
        const again = fakeNpm();
        const differences = (a) => (a.includes("liminalia-web") ? ["package/dist/a.js の中身が違います"] : []);
        expect(() => publishAll({ dir, version: "1.2.3", names, run: again.run, sameAs: other, differences, log: () => {} })).toThrow("@liminalia/web: package/dist/a.js の中身が違います");
        expect(again.calls).toEqual([]);
      }),
    );
    withTarballs("1.2.3", names, (dir) =>
      withTarballs("1.2.3", names.slice(0, 1), (other) => {
        expect(() => publishAll({ dir, version: "1.2.3", names, run: npm.run, sameAs: other, differences: () => [], log: () => {} })).toThrow("比べる tarball が足りない");
      }),
    );
  });

  it("名前を渡さなければ、npm に出す二つ（sdk と cli）をこの順に出す", async () => {
    const npm = fakeNpm();
    const all = ["@liminalia/sdk", "@liminalia/cli"];
    const r = withTarballs("1.2.3", [...all, "@liminalia/web"], (dir) => publishAll({ dir, version: "1.2.3", run: npm.run, log: () => {} }));
    expect(r.published).toEqual(all);
  });
});
