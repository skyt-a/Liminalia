import { parseScenarioTests } from "@liminalia/lang";
import { describe, expect, it } from "vitest";
import {
  collectSaveFixtures,
  extractSaveFixtureEntries,
  runScenarioTest,
  unsealSaveText,
  verifySaveFixture,
  type SaveMigration,
} from "../src/index.ts";

function loader(files: Readonly<Record<string, string>>): (file: string) => Promise<string> {
  return async (file) => {
    const s = files[file];
    if (s === undefined) throw new Error(`missing scenario: ${file}`);
    return s;
  };
}

function sealForTest(json: string, projectId: string): string {
  const cyrb53 = (text: string, salt: string): string => {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (const s of [salt, "\u0000", text]) {
      for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 2654435761);
        h2 = Math.imul(h2 ^ c, 1597334677);
      }
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  };
  const rawBytes = new TextEncoder().encode(json);
  const out = new Uint8Array(rawBytes.length);
  let x = Number.parseInt(cyrb53(projectId, "liminalia").slice(0, 8), 36) >>> 0 || 0x9e3779b9;
  for (let i = 0; i < rawBytes.length; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out[i] = rawBytes[i]! ^ (x & 0xff);
  }
  let bin = "";
  for (let i = 0; i < out.length; i++) bin += String.fromCharCode(out[i]!);
  return `lm1:${cyrb53(json, projectId)}:${btoa(bin)}`;
}

describe("セーブ互換フィクスチャの一括生成と回帰検証", () => {
  it("全ルートの主要地点（各ラベル先頭・@choice・@call 内部）を一括採取し、ファイル分割・変数改名後の v1.1.0 で全件互換検証できる", async () => {
    const v1Files = {
      ch1: [
        "# opening",
        "@set game.oldScore = 10",
        "導入の一行目。 #line:op_1",
        "@call #sub_announce",
        "@choice",
        "- 東の広場へ -> #east",
        "- 西の路地へ -> #west",
        "@end",
        "# east",
        "@set game.oldScore = game.oldScore + 5",
        "東の広場に着いた。",
        "@jump #finale",
        "# west",
        "西の路地に入った。",
        "@jump #finale",
        "# finale",
        "スコアは {= game.oldScore} 点だった。",
        "@stop",
        "# sub_announce",
        "放送が流れている。",
        "@return",
      ].join("\n"),
    };

    const fixtures = await collectSaveFixtures({
      entry: "ch1",
      loadSource: loader(v1Files),
      runtime: { gameVersion: "1.0.0" },
    });

    const ids = fixtures.map((f) => f.id);
    expect(ids).toContain("ch1#opening");
    expect(ids).toContain("ch1#sub_announce@call");
    expect(ids.some((id) => id.startsWith("ch1#opening@choice-"))).toBe(true);
    expect(ids).toContain("ch1#east");
    expect(ids).toContain("ch1#west");
    expect(ids).toContain("ch1#finale");

    // 生成されたフィクスチャはそのまま .limtest の from-state でも使える
    const eastFixture = fixtures.find((f) => f.id === "ch1#east")!;
    const { tests } = parseScenarioTests(
      ['# 東ルート再開', 'from-state east.json', 'expect text "スコアは 15 点だった。"'].join("\n"),
      "compat.limtest",
    );
    const limtestResult = await runScenarioTest(tests[0]!, {
      entry: "ch1",
      loadSource: loader(v1Files),
      runtime: { gameVersion: "1.0.0" },
      readState: () => eastFixture,
    });
    expect(limtestResult.ok).toBe(true);

    // v1.1.0 で west シーンを別ファイルへ分割、opening の台詞を推敲、oldScore を score に改名
    const v2Files = {
      ch1: [
        "# opening",
        "@set game.score = 10",
        "前置きが増えた。",
        "全面改稿した導入の一行目！ #line:op_1",
        "@call #sub_announce",
        "@choice",
        "- 東の広場へ -> #east",
        "- 西の路地へ -> ch1_west#alley",
        "@end",
        "# east",
        "@set game.score = game.score + 5",
        "東の広場に着いた。",
        "@jump #finale",
        "# finale",
        "新しいスコアは {= game.score + game.bonus} 点だった。",
        "@stop",
        "# sub_announce",
        "新しい放送が流れている。",
        "@return",
      ].join("\n"),
      ch1_west: [
        "# alley",
        "分割後の西の路地に入った。",
        "@jump ch1#finale",
      ].join("\n"),
    };
    const migrations: SaveMigration[] = [
      {
        from: "1.0.0",
        to: "1.1.0",
        rename: { oldScore: "score" },
        defaults: { bonus: 1 },
        scenes: { "ch1#west": "ch1_west#alley" },
      },
    ];

    for (const f of fixtures) {
      const res = await verifySaveFixture(
        { id: f.id, save: f.save },
        {
          loadSource: loader(v2Files),
          runtime: { gameVersion: "1.1.0", saveMigrations: migrations },
        },
      );
      expect(res.ok, `${f.id}: ${JSON.stringify(res.failures)}`).toBe(true);
      expect(res.fromVersion).toBe("1.0.0");
      expect(res.toVersion).toBe("1.1.0");
    }
  });

  it("マイグレーション漏れによる実行時エラーや、saves.protect 封付き SaveBackup の復号検査を正しく扱う", async () => {
    const v1 = { a: ["# s", "@set game.denom = 0", "一行目。", "二行目。"].join("\n") };
    const [fixture] = await collectSaveFixtures({ entry: "a", loadSource: loader(v1), runtime: { gameVersion: "1.0.0" } });
    expect(fixture).toBeDefined();

    // v2 シナリオに 0 除算バグが混入した場合、セーブ互換チェックが実行時エラーとして検出する
    const brokenV2 = { a: ["# s", "一行目。", "@set game.bad = 10 / game.denom", "二行目。"].join("\n") };
    const failed = await verifySaveFixture({ id: fixture!.id, save: fixture!.save }, { loadSource: loader(brokenV2), runtime: { gameVersion: "1.1.0" } });
    expect(failed.ok).toBe(false);
    expect(failed.failures[0]?.ja).toMatch(/0 で割る/);

    // saves.protect (lm1:) で封をされた SaveBackup からも全スロットを復号して検証できる
    const slotJson = JSON.stringify({ version: 1, date: "2026-12-09T00:00:00Z", title: "テスト", save: fixture!.save });
    const sealedSlot = sealForTest(slotJson, "my_proj");
    expect(unsealSaveText(sealedSlot, "my_proj")).toBe(slotJson);
    const extracted = extractSaveFixtureEntries(
      {
        format: "liminalia-saves",
        version: 1,
        project: "my_proj",
        date: "2026-12-09T00:00:00Z",
        entries: {
          "slot:0": sealedSlot,
          system: sealForTest("{}", "my_proj"),
        },
      },
      "backup.json",
    );
    expect(extracted).toHaveLength(1);
    expect(extracted[0]?.id).toBe("backup.json#slot:0");
    const okRes = await verifySaveFixture(extracted[0]!, { loadSource: loader(v1), runtime: { gameVersion: "1.0.0" } });
    expect(okRes.ok).toBe(true);
  });
});
