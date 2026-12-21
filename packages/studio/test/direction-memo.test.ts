import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { folderWriter, TaskManager, type AgentDefinition, type ConsultSession } from "@liminalia/agents";
import { directionMemoAt, formatDirectionMemo, isDirectionMemoLine, parseDirectionMemos, sceneSpanAt } from "@liminalia/editor/direction-memos";
import { loadProject } from "@liminalia/project";
import { DEFAULT_TODO_WORDS, todoItems, todoSearch, withDirectionMemoWords } from "../src/client/model/todos.ts";
import { selectionError } from "../src/server/consult-request.ts";
import { consultProject } from "../src/server/consult/project.ts";
import { ConsultService, type ConsultHost, type ConsultPick } from "../src/server/consult/service.ts";
import { computeStageSnapshot, formatStageSnapshot } from "../src/server/consult/stage-context.ts";
import { englishServerText } from "../src/server/errors-en.ts";
import { searchProject } from "../src/server/search.ts";
import { StudioWorkspace } from "../src/server/workspace.ts";

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const DEF: AgentDefinition = { id: "local:fake", name: "Fake", protocol: "acp", command: "/nonexistent", args: [], source: "local" };
const PICK: ConsultPick = { def: DEF };

describe("ト書きメモ（// @memo, // @dir）の解析", () => {
  it("連続するメモ行を 1 ブロックにまとめ、空メモや @script 内や別語（@memorandum）は除外する", () => {
    const src = [
      "// @scene 丘の上",
      "@bg hill_dusk.webp",
      "// @memo アカリに少し寄る",
      "// @dir: 遠くで風の効果音",
      "アカリ「……もうすぐ夜だね」",
      "// @memo   ",
      "// @memorandum 対象外のコメント",
      "@script",
      "// @memo スクリプト内のコメントは無視",
      "@end",
      "// @scene 帰り道",
      "  // @memo 暗転して BGM を止める",
      "　二人は坂を下りた。",
    ].join("\n");

    expect(isDirectionMemoLine("// @memo テスト")).toBe(true);
    expect(isDirectionMemoLine("  // @dir: テスト")).toBe(true);
    expect(isDirectionMemoLine("// @memorandum テスト")).toBe(false);

    const blocks = parseDirectionMemos(src);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toEqual({
      from: 3,
      to: 4,
      text: "アカリに少し寄る\n遠くで風の効果音",
      raw: "// @memo アカリに少し寄る\n// @dir: 遠くで風の効果音",
      scene: { from: 1, to: 10, title: "丘の上" },
      nextLine: { line: 5, text: "アカリ「……もうすぐ夜だね」" },
    });
    expect(blocks[1]).toEqual({
      from: 12,
      to: 12,
      text: "暗転して BGM を止める",
      raw: "  // @memo 暗転して BGM を止める",
      scene: { from: 11, to: 13, title: "帰り道" },
      nextLine: { line: 13, text: "　二人は坂を下りた。" },
    });

    expect(directionMemoAt(src, 3)?.from).toBe(3);
    expect(directionMemoAt(src, 4)?.to).toBe(4);
    expect(directionMemoAt(src, 6)).toBeNull();
    expect(parseDirectionMemos(src, { includeEmpty: true })).toHaveLength(3);
  });

  it("// @scene が無いファイルでは # ラベルでシーン範囲を区切る", () => {
    const src = ["# intro", "// @memo オープニング演出", "　始まり。", "# second", "// @memo 場面転換"].join("\n");
    expect(sceneSpanAt(src, 2)).toEqual({ from: 1, to: 3, title: "intro" });
    expect(sceneSpanAt(src, 5)).toEqual({ from: 4, to: 5, title: "second" });
    expect(formatDirectionMemo("一行目\n二行目", "  ")).toBe("  // @memo 一行目\n  // @memo 二行目");
  });

  it("チェック画面の TODO 検索に @memo と @dir を合流できる", async () => {
    const dir = mkdtempSync(join(tmpdir(), "liminalia-memo-todos-"));
    try {
      cpSync(TEMPLATE, dir, { recursive: true });
      writeFileSync(join(dir, "scenario/start.lim"), ["// TODO: 誤字確認", "// @memo アカリに寄る", "// @dir 画面を揺らす"].join("\n"));
      const ws = await StudioWorkspace.open(loadProject(dir));
      const items = todoItems(searchProject(ws, todoSearch(withDirectionMemoWords(DEFAULT_TODO_WORDS))));
      expect(items.filter((x) => x.file === "start").map((x) => [x.line, x.word, x.text])).toEqual([
        [1, "TODO", "誤字確認"],
        [2, "@memo", "アカリに寄る"],
        [3, "@dir", "画面を揺らす"],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("直前ステージ状態の畳み込み（stage-context）", () => {
  it("背景、立ち絵の位置と差し替え、カメラ、BGM、ループ効果音、場面転換を正しく追跡する", () => {
    const lines = [
      "@bg hill_dusk.webp grade=dusk",
      "@bgm night_sky.ogg",
      "@se wind.ogg loop=true channel=1",
      "@chara アカリ normal at=left",
      "@chara ソウ smile at=right",
      "@camera zoom=1.25 x=-140 time=500ms",
      "@camera zoom=1.6 yoyo=true time=300ms",
      "アカリ「……{@chara アカリ surprised}あっ」",
      "// @memo ここでソウに寄る",
    ];
    const snap = computeStageSnapshot(lines, 8);
    expect(snap.bg).toEqual({ image: "hill_dusk.webp", grade: "dusk" });
    expect(snap.bgm).toBe("night_sky.ogg");
    expect(snap.loopSe).toEqual([{ channel: "1", file: "wind.ogg" }]);
    expect(snap.camera).toEqual({ zoom: "1.25", x: "-140" });
    expect(snap.characters).toEqual([
      { who: "アカリ", variant: "surprised", at: "left" },
      { who: "ソウ", variant: "smile", at: "right" },
    ]);
    const text = formatStageSnapshot(snap);
    expect(text).toContain("背景: hill_dusk.webp（grade=dusk）");
    expect(text).toContain("アカリ（差分=surprised、位置=left）");
    expect(text).toContain("カメラ: zoom=1.25 x=-140");
    expect(text).toContain("再生中の BGM: night_sky.ogg");

    const afterReset = computeStageSnapshot([...lines, "@scene-change room.webp stop-bgm=true", "@reset-camera", "@stop-se channel=1"], 12);
    expect(afterReset.bg).toEqual({ image: "room.webp" });
    expect(afterReset.characters).toEqual([]);
    expect(afterReset.bgm).toBeNull();
    expect(afterReset.camera).toBeNull();
    expect(afterReset.loopSe).toEqual([]);
  });
});

describe("ConsultService の expandMemo アクション", () => {
  it("コメントを含まない行への expandMemo は 400 で断り、英語訳も存在する", () => {
    const msg = selectionError("expandMemo", ["dialogue"]);
    expect(msg).toBe("演出メモのコメント行を選んでください");
    expect(englishServerText(msg!)).not.toMatch(/[ぁ-んァ-ヶ一-龠]/);
    expect(selectionError("expandMemo", ["comment"])).toBeNull();
  });

  it("直前ステージ状態と演出コマンド仕様を渡し、未登録素材があれば 1 回自動修正して TODO コメントへ落とす", async () => {
    const dir = mkdtempSync(join(tmpdir(), "liminalia-expand-memo-"));
    try {
      cpSync(TEMPLATE, dir, { recursive: true });
      writeFileSync(
        join(dir, "scenario/start.lim"),
        [
          "# start",
          "@bg hill_dusk.webp",
          "@chara アカリ normal at=left",
          "// @memo アカリに寄って、未登録の雷鳴を鳴らす",
          "アカリ「雨が来そう」",
        ].join("\n"),
      );
      const ws = await StudioWorkspace.open(loadProject(dir));
      const store = join(dir, ".store");
      const manager = new TaskManager({
        root: dir,
        title: "星を待つ丘",
        store,
        env: process.env,
        gate: async () => ({ ok: true, check: { errors: 0, warnings: 0, items: [] }, tests: { files: 0, passed: 0, failed: 0, items: [] }, unreachable: [] }),
        writer: folderWriter(dir),
        changed: () => undefined,
      });

      const prompts: string[] = [];
      const answers = [
        // 1 回目: 存在しない効果音ファイル nonexistent_thunder.ogg を出力させ、自動修正ループが走ることを確認する
        "カメラを寄せます。\n\n```lim\n@camera zoom=1.3 x=-120 time=500ms\n@se nonexistent_thunder.ogg\n```",
        // 2 回目（fixing）: 指摘を受けて TODO コメントへ置き換えた正しいコマンド案を返す
        "未登録の雷鳴は TODO コメントにしました。\n\n```lim\n@camera zoom=1.3 x=-120 time=500ms\n// TODO: 素材を追加（効果音: 遠くの雷鳴）\n```",
      ];
      const host: ConsultHost = {
        manager: () => manager,
        open: async () => {
          const session: ConsultSession = {
            ask: async (p) => {
              prompts.push(p);
              return { text: answers.shift() ?? "", reason: "done" };
            },
            close: async () => undefined,
          };
          return session;
        },
        project: async () => consultProject(ws.project, ws),
        settings: () => ({ instructions: "", references: [] }),
      };
      const service = new ConsultService(host);
      const [record] = await service.start({
        mode: "action",
        action: "expandMemo",
        file: "start",
        from: 4,
        to: 4,
        picks: [PICK],
      });
      const end = Date.now() + 5000;
      while (record!.status !== "ready" && record!.status !== "failed" && Date.now() < end) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(record!.status).toBe("ready");
      // 1 回目のプロンプトに直前ステージ状態と @camera 仕様が含まれている
      expect(prompts[0]).toContain("## この行の直前のプレビュー状態");
      expect(prompts[0]).toContain("アカリ（差分=normal、位置=left）");
      expect(prompts[0]).toContain("### @camera");
      // 2 回目のプロンプトで未登録素材の修正を促している
      expect(prompts).toHaveLength(2);
      expect(prompts[1]).toContain("nonexistent_thunder.ogg");
      expect(record!.consult?.result?.kind).toBe("lim");
      expect(record!.consult?.result?.lim).toBe("@camera zoom=1.3 x=-120 time=500ms\n// TODO: 素材を追加（効果音: 遠くの雷鳴）");
      expect(record!.consult?.result?.warnings).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

it("相談の背景は遷移元から継承し、通らない分岐や次の命令を含めない", async () => {
  const dir = mkdtempSync(join(tmpdir(), "liminalia-stage-"));
  try {
    cpSync(TEMPLATE, dir, { recursive: true });
    writeFileSync(join(dir, "scenario/start.lim"), "@bg hill_dusk.webp\n@jump other");
    const text = "@if (false)\n@bg wrong.webp\n@end\n// @memo ここ\n@bg hill_night.webp\n次。";
    writeFileSync(join(dir, "scenario/other.lim"), text);
    const ws = await StudioWorkspace.open(loadProject(dir));
    const project = consultProject(ws.project, ws);
    const before = await project.stageBefore!("other", text, 4);
    expect(before).toContain("hill_dusk.webp");
    expect(before).not.toMatch(/wrong|hill_night/);
    expect(await project.stageBefore!("other", text, 2)).toBe("");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
