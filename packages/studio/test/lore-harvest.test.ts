import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadProject } from "@liminalia/project";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyLore, extractLore, parseLore, parseLoreEdits, parseLoreScope, readLore, setLoreIgnored } from "../src/server/lore-harvest.ts";
import { readStudioState, writeStudioState } from "../src/server/studio-state.ts";
import { StudioWorkspace } from "../src/server/workspace.ts";

const scope = { kind: "file", file: "facts" } as const;
const source = [{ file: "facts", line: 2, text: "町の北には星の見える宿がある。" }];
const basic = { kind: "world", file: "facts", line: 2, quote: "星の見える宿", text: "町の北に星が見える宿がある。", target: { kind: "reference", path: "lore-notes.md" } };
const answer = (candidates: unknown[]) => JSON.stringify({ candidates });
const context = { cast: ["アカリ"], references: ["notes/world.md"], glossary: [], glossaryEnabled: false };
const signal = () => new AbortController().signal;

describe("設定抽出の回答と入力", () => {
  it("本文の一行、キャラクター、追記先を照合して重複を一件にする", () => {
    const response = answer([
      basic, basic, { ...basic, file: "../facts" }, { ...basic, line: 1 }, { ...basic, quote: "存在しない引用" },
      { ...basic, target: { kind: "reference", path: "notes/arbitrary.md" } },
      { ...basic, kind: "character", target: { kind: "cast", character: "unknown" } },
    ]);
    const candidates = parseLore(response, source, context);
    expect(candidates?.map(({ text, status }) => ({ text, status }))).toEqual([{ text: basic.text, status: "pending" }]);
    expect(parseLore("回答なし", source, context)).toBeNull();
  });

  it("既存の用語や別表記は省き、用語集が無ければ参照資料の候補にする", () => {
    const term = { ...basic, kind: "term", target: { kind: "glossary", term: "星の宿" } };
    expect(parseLore(answer([term]), source, context)?.[0]?.target).toEqual({ kind: "reference", path: "notes/world.md" });
    const glossary = [{ id: "inn", term: "夜の宿", aliases: ["星の宿"], description: "宿屋。" }];
    expect(parseLore(answer([term]), source, { ...context, glossaryEnabled: true, glossary })).toEqual([]);
    expect(parseLore(answer([term]), source, { ...context, glossaryEnabled: true })?.[0]?.target).toEqual(term.target);
  });

  it("API の範囲と作者が選択した編集だけを読む", () => {
    expect(parseLoreScope({ kind: "scene", file: "facts", line: 2 })).toEqual({ kind: "scene", file: "facts", line: 2 });
    expect(() => parseLoreScope({ kind: "scene", file: "facts", line: 0 })).toThrow();
    expect(() => parseLoreEdits([{ id: "one", text: null }])).toThrow();
    expect(parseLoreEdits([{ id: "one", text: "追記", path: "lore-notes.md", target: "unknown" }])).toEqual([{ id: "one", text: "追記", path: "lore-notes.md" }]);
  });
});

describe("設定候補の保存と承認", () => {
  let dir: string;
  let ws: StudioWorkspace;
  const generate = (raw: unknown[] = [basic], target = scope) => extractLore(ws, target, "test", async () => ({
    ask: async () => ({ reason: "done", text: answer(raw) }),
    close: async () => undefined,
  }), signal());

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "liminalia-lore-"));
    cpSync(resolve(import.meta.dirname, "../../../templates/default"), dir, { recursive: true });
    writeFileSync(join(dir, "scenario", "facts.lim"), "// @scene First\n町の北には星の見える宿がある。\n// @scene Second\n峠には古い牧場がある。\n");
    ws = await StudioWorkspace.open(loadProject(dir));
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("シーンの表示文だけを渡し、設定と資料は反映を選ぶまで書かない", async () => {
    const ask = vi.fn(async (_prompt: string) => ({ reason: "done" as const, text: answer([basic]) }));
    const close = vi.fn(async () => undefined);
    await extractLore(ws, { kind: "scene", file: "facts", line: 2 }, "test", async () => ({ ask, close }), signal());
    const prompt = JSON.parse(String(ask.mock.calls[0]?.[0])) as { source: { line: number }[] };
    expect(prompt.source.map((row) => row.line)).toEqual([2]);
    expect(close).toHaveBeenCalledOnce();
    expect(existsSync(join(dir, "lore-notes.md"))).toBe(false);
    expect(readLore(ws).candidates).toHaveLength(1);
  });

  it("無視した候補を残し、再抽出で複製せず、復帰できる", async () => {
    const found = (await generate()).candidates[0]!;
    setLoreIgnored(ws, found.id, true);
    expect((await generate()).candidates.map((c) => c.status)).toEqual(["ignored"]);
    expect(setLoreIgnored(ws, found.id, false).candidates[0]?.status).toBe("pending");
  });

  it("再抽出すると、同じ候補の出典を移動後の行番号へ更新する", async () => {
    const old = (await generate()).candidates[0]!;
    writeFileSync(join(dir, "scenario", "facts.lim"), "// @scene First\n\n町の北には星の見える宿がある。\n");
    const updated = (await generate([{ ...basic, line: 3 }])).candidates;
    expect(updated.map(({ id, line }) => ({ id, line }))).toEqual([{ id: old.id, line: 3 }]);
    expect(applyLore(ws, [{ id: old.id, text: old.text }]).undo).toBeTypeOf("string");
  });

  it("承認した文をキャラクターメモ、Markdown、既存の用語集に追記し、全て元に戻す", async () => {
    const config = join(dir, "liminalia.json");
    const current = JSON.parse(readFileSync(config, "utf8"));
    current.extra = { ...current.extra, glossary: [] };
    writeFileSync(config, JSON.stringify(current));
    writeStudioState(ws.project, { aiReferences: ["lore-notes.md"], castNotes: { アカリ: "以前のメモ" } });
    writeFileSync(join(dir, "lore-notes.md"), "# 既存の資料\n");
    const before = readFileSync(config, "utf8");
    const { candidates } = await generate([
      basic,
      { ...basic, kind: "character", text: "星の見える宿を知っている。", target: { kind: "cast", character: "アカリ" } },
      { ...basic, kind: "term", text: "北にある宿。", target: { kind: "glossary", term: "星の宿" } },
    ]);
    expect(candidates).toHaveLength(3);
    const applied = applyLore(ws, candidates.map(({ id, text }) => ({ id, text })));
    expect(readFileSync(join(dir, "lore-notes.md"), "utf8")).toContain(basic.text);
    expect(readStudioState(ws.project).castNotes?.アカリ).toContain("以前のメモ\n\n星の見える宿");
    expect(ws.readConfig().extra?.glossary?.map((e) => e.term)).toEqual(["星の宿"]);
    expect(ws.journals.apply(applied.undo!, "undone")).toEqual({ ok: true });
    expect(readFileSync(config, "utf8")).toEqual(before);
    expect(readFileSync(join(dir, "lore-notes.md"), "utf8")).toBe("# 既存の資料\n");
    expect(readStudioState(ws.project).castNotes?.アカリ).toBe("以前のメモ");
    expect(readLore(ws).candidates.map((c) => c.status)).toEqual(["pending", "pending", "pending"]);
  });

  it("親やファイルのリンク、隠しパス、別の候補の変更、出典の更新を反映前に拒否する", async () => {
    const outside = mkdtempSync(join(tmpdir(), "liminalia-lore-outside-"));
    try {
      const c = (await generate()).candidates[0]!;
      mkdirSync(join(dir, "docs"));
      symlinkSync(outside, join(dir, "linked"), "dir");
      writeFileSync(join(outside, "other.md"), "元の内容");
      symlinkSync(join(outside, "other.md"), join(dir, "docs", "other.md"), "file");
      for (const path of ["linked/new.md", "docs/other.md", "../escape.md", ".hidden/new.md"]) {
        expect(() => applyLore(ws, [{ id: c.id, text: c.text, path }])).toThrow();
      }
      expect(fsText(outside, "other.md")).toBe("元の内容");
      expect(() => applyLore(ws, [{ id: "unselected", text: c.text }])).toThrow();
      expect(readLore(ws).candidates[0]?.status).toBe("pending");
      writeFileSync(join(dir, "scenario", "facts.lim"), "別の本文。\n");
      expect(() => applyLore(ws, [{ id: c.id, text: c.text }])).toThrow(/出典/);
      expect(existsSync(join(dir, "lore-notes.md"))).toBe(false);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("複数バッチの抽出でも 1 つの会話を再利用し、レート制限時は 429 で即座に止める", async () => {
    const lines = Array.from({ length: 900 }, (_, i) => `旅人「北の宿の第${i + 1}話では古い井戸の言い伝えが残っているという長い台詞です。」`).join("\n");
    writeFileSync(join(dir, "scenario", "facts.lim"), `// @scene First\n${lines}\n`);
    ws = await StudioWorkspace.open(loadProject(dir));
    let opened = 0;
    let asks = 0;
    const t0 = Date.now();
    await extractLore(
      ws,
      { kind: "project" },
      "test",
      async () => {
        opened++;
        return {
          ask: async () => {
            asks++;
            return { reason: "done" as const, text: answer([]) };
          },
          close: async () => undefined,
        };
      },
      signal(),
      { batchGapMs: 30 },
    );
    expect(asks).toBeGreaterThan(1);
    expect(opened).toBe(1);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(25);

    await expect(
      extractLore(
        ws,
        { kind: "project" },
        "test",
        async () => ({
          ask: async () => ({ reason: "failed" as const, text: "", error: "429 rate_limit_error" }),
          close: async () => undefined,
        }),
        signal(),
      ),
    ).rejects.toMatchObject({ status: 429 });
  });
});

function fsText(directory: string, file: string): string {
  return readFileSync(join(directory, file), "utf8");
}
