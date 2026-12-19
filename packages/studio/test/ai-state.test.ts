import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadProject } from "@liminalia/project";
import { AI_INSTRUCTIONS_MAX, AI_REFERENCES_MAX, STUDIO_SHARED_KEYS } from "../src/protocol.ts";
import { LEGACY_AI_SETTINGS, readStudioState, STUDIO_SHARED_FILE, STUDIO_STATE_FILE, writeStudioState } from "../src/server/studio-state.ts";

/**
 * AI 相談設定の保存先分離と旧プラグイン設定からのマイグレーションテスト（docs/design/ai-mode.md 第12章）。
 * プロジェクト指示と参照資料一覧は共有設定（.liminalia/shared.json の aiInstructions / aiReferences）、
 * 最後に使用した相談エージェント設定はローカル設定（.liminalia/studio.json の aiConsult）に保存し、
 * 旧公式プラグイン「AI 相談」（.liminalia/plugins/ai/settings.json）の設定は初回オープン時に1度だけ移行する。
 */
const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "liminalia-ai-state-"));
  cpSync(TEMPLATE, dir, { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const legacy = (v: unknown) => {
  mkdirSync(join(dir, ".liminalia", "plugins", "ai"), { recursive: true });
  writeFileSync(join(dir, LEGACY_AI_SETTINGS), typeof v === "string" ? v : JSON.stringify(v));
};

describe("置き場", () => {
  it("指示と資料の一覧は共有し、最後に使ったエージェントは手元だけにする", () => {
    expect(STUDIO_SHARED_KEYS).toEqual(expect.arrayContaining(["aiInstructions", "aiReferences"]));
    expect(STUDIO_SHARED_KEYS as readonly string[]).not.toContain("aiConsult");
    const project = loadProject(dir);
    const shared = { aiInstructions: "台詞は短く。地の文は三人称。", aiReferences: ["docs/world.md", "data"] };
    const personal = { aiConsult: { agent: "codex", options: { model: "gpt-x", effort: "high" } } };
    writeStudioState(project, { ...shared, ...personal, lastOpen: { file: "start", line: 3 } });
    expect(readJson(join(dir, STUDIO_SHARED_FILE))).toEqual(shared);
    expect(readJson(join(dir, STUDIO_STATE_FILE))).toEqual({ ...personal, lastOpen: { file: "start", line: 3 } });
    expect(readStudioState(project)).toEqual({ ...shared, ...personal, lastOpen: { file: "start", line: 3 } });
  });

  it("資料の空の並びは「資料なし」の選びとして残す（無いのとは違う）", () => {
    const project = loadProject(dir);
    writeStudioState(project, { aiReferences: [] });
    expect(readJson(join(dir, STUDIO_SHARED_FILE))).toEqual({ aiReferences: [] });
    expect(readStudioState(project).aiReferences).toEqual([]);
    writeStudioState(project, {});
    expect(readStudioState(project).aiReferences).toBeUndefined();
  });

  it("書き直しても、AI を使う切り替えと、最後に使ったエージェントは互いを消さない", () => {
    const project = loadProject(dir);
    writeStudioState(project, { ai: { enabled: false }, aiConsult: { agent: "claude" } });
    expect(readStudioState(project)).toEqual({ ai: { enabled: false }, aiConsult: { agent: "claude" } });
    writeStudioState(project, { aiConsult: { agent: "claude" } });
    expect(readStudioState(project)).toEqual({ aiConsult: { agent: "claude" } });
  });
});

describe("書くものの確かめ", () => {
  it("指示は長さを区切り、空白だけなら書かない", () => {
    const project = loadProject(dir);
    writeStudioState(project, { aiInstructions: `  ${"あ".repeat(AI_INSTRUCTIONS_MAX + 50)}  ` });
    expect(readStudioState(project).aiInstructions).toHaveLength(AI_INSTRUCTIONS_MAX);
    writeStudioState(project, { aiInstructions: "  \n " });
    expect(readStudioState(project).aiInstructions).toBeUndefined();
    writeStudioState(project, { aiInstructions: 3 });
    expect(readStudioState(project).aiInstructions).toBeUndefined();
  });

  it("資料の一覧は、共同作者が Git で届けた値でも、プロジェクトの外や隠しフォルダを指すものを外す", () => {
    const project = loadProject(dir);
    const bad = ["../secret.md", "/etc/passwd", "C:\\Users\\a\\x.md", "docs/../../x", ".git/config", ".liminalia/plugins/x/settings.json", "docs/.env", "", "   ", "a\0b", 3, null, { a: 1 }];
    writeStudioState(project, { aiReferences: ["docs/world.md", ...bad, "./docs\\notes", "docs/world.md", "data/"] });
    // パス区切りを `/` に統一し、先頭の `./` と末尾の `/` を除去したうえで重複を排除する
    expect(readStudioState(project).aiReferences).toEqual(["docs/world.md", "docs/notes", "data"]);
  });

  it("資料の数と一つの長さを区切る", () => {
    const project = loadProject(dir);
    writeStudioState(project, { aiReferences: Array.from({ length: AI_REFERENCES_MAX + 10 }, (_, i) => `docs/n${i}.md`) });
    expect(readStudioState(project).aiReferences).toHaveLength(AI_REFERENCES_MAX);
    writeStudioState(project, { aiReferences: [`docs/${"x".repeat(400)}.md`, "docs/ok.md"] });
    expect(readStudioState(project).aiReferences).toEqual(["docs/ok.md"]);
  });

  it("最後に使ったエージェントは、名前が文字のものだけ残し、設定は文字の組だけ残す", () => {
    const project = loadProject(dir);
    writeStudioState(project, { aiConsult: { agent: "acp:antigravity", options: { model: "m", effort: 3, "": "x", mode: "" } } });
    expect(readStudioState(project).aiConsult).toEqual({ agent: "acp:antigravity", options: { model: "m" } });
    for (const aiConsult of [{ agent: "" }, { agent: 3 }, { options: { model: "m" } }, "codex", null, []]) {
      writeStudioState(project, { aiConsult });
      expect(readStudioState(project).aiConsult, JSON.stringify(aiConsult)).toBeUndefined();
    }
  });
});

describe("前の版の studio.json に、資料が配列で入っていたとき", () => {
  it("shared.json の値を先にして、配列を壊さない（オブジェクトに混ぜない）", () => {
    mkdirSync(join(dir, ".liminalia"), { recursive: true });
    writeFileSync(join(dir, STUDIO_STATE_FILE), JSON.stringify({ aiReferences: ["a.md", "b.md"], aiInstructions: "手元の指示", lastOpen: { file: "start", line: 1 } }));
    writeFileSync(join(dir, STUDIO_SHARED_FILE), JSON.stringify({ aiReferences: ["c.md"] }));
    const state = readStudioState(loadProject(dir));
    expect(state.aiReferences).toEqual(["c.md"]);
    expect(state.aiInstructions).toBe("手元の指示");
    expect(readJson(join(dir, STUDIO_SHARED_FILE))).toEqual({ aiReferences: ["c.md"], aiInstructions: "手元の指示" });
    expect(readJson(join(dir, STUDIO_STATE_FILE))).toEqual({ lastOpen: { file: "start", line: 1 } });
  });
});

describe("公式プラグイン「AI 相談」の設定からの移行", () => {
  it("資料の一覧とエージェントの選びを、開いたときに一度だけ移し、元のファイルは残す", () => {
    const old = { provider: "engine:codex", model: "gpt-x", effort: "high", serviceTier: "fast", references: ["data", "docs/world.md"] };
    legacy(old);
    const project = loadProject(dir);
    const state = readStudioState(project);
    expect(state.aiReferences).toEqual(["data", "docs/world.md"]);
    expect(state.aiConsult).toEqual({ agent: "codex", options: { model: "gpt-x", effort: "high", serviceTier: "fast" } });
    // 参照資料は共有設定ファイルへ、エージェント選択はローカル設定ファイルへ振り分けて移行される
    expect(readJson(join(dir, STUDIO_SHARED_FILE))).toEqual({ aiReferences: ["data", "docs/world.md"] });
    expect(readJson(join(dir, STUDIO_STATE_FILE))).toEqual({ aiConsult: state.aiConsult });
    // 旧プラグイン側が参照する可能性を残すため、移行元の旧設定ファイル自体は書き換えない
    expect(readJson(join(dir, LEGACY_AI_SETTINGS))).toEqual(old);
  });

  it("一度移したら、あとで変えた値（空にしたものも）を、元のファイルで上書きしない", () => {
    legacy({ provider: "engine:codex", model: "gpt-x", references: ["data"] });
    const project = loadProject(dir);
    readStudioState(project);
    writeStudioState(project, { ...readStudioState(project), aiReferences: [], aiConsult: { agent: "claude" } });
    expect(readStudioState(project)).toMatchObject({ aiReferences: [], aiConsult: { agent: "claude" } });
  });

  it("すでに本体の値があるものは、元のファイルで上書きしない", () => {
    legacy({ provider: "engine:codex", references: ["data"] });
    mkdirSync(join(dir, ".liminalia"), { recursive: true });
    writeFileSync(join(dir, STUDIO_SHARED_FILE), JSON.stringify({ aiReferences: ["docs"] }));
    const state = readStudioState(loadProject(dir));
    expect(state.aiReferences).toEqual(["docs"]);
    // ローカル設定側の aiConsult が未設定であれば旧設定から引き継ぐ
    expect(state.aiConsult).toEqual({ agent: "codex" });
  });

  it("読めないファイル、形の違う値、エンジンのエージェントではない接続先は、移さない", () => {
    const project = loadProject(dir);
    legacy("{ 壊れた");
    expect(readStudioState(project)).toEqual({});
    legacy({ provider: "codex", model: "m", effort: 3, references: "data" });
    expect(readStudioState(project)).toEqual({});
    legacy({ provider: "engine:", references: ["../x", "/abs"] });
    expect(readStudioState(project)).toEqual({ aiReferences: [] });
    expect(existsSync(join(dir, STUDIO_STATE_FILE))).toBe(false);
  });

  it("元のファイルが無ければ、何も書かない", () => {
    const project = loadProject(dir);
    expect(readStudioState(project)).toEqual({});
    expect(existsSync(join(dir, STUDIO_SHARED_FILE))).toBe(false);
    expect(existsSync(join(dir, STUDIO_STATE_FILE))).toBe(false);
  });
});

describe("AI スレッド整理状態（aiThreadMeta）の保存と正規化", () => {
  it("ピン留め・解決済み・未読・タイトルをローカル設定のみへ保存し共有設定へ出さない", () => {
    const project = loadProject(dir);
    const iso = new Date(2026, 10, 20, 18, 0, 0).toISOString();
    writeStudioState(project, {
      aiThreadMeta: {
        t1: { pinned: true, settledAt: iso, title: "  見出し  ", unread: true },
        t2: { settledAt: iso, reopened: true },
        "bad id!": { pinned: true },
      },
    });
    expect(readStudioState(project).aiThreadMeta).toEqual({
      t1: { pinned: true, unread: true, title: "見出し" },
      t2: { settledAt: iso },
    });
    expect(existsSync(join(dir, STUDIO_SHARED_FILE))).toBe(false);
    expect(readJson(join(dir, STUDIO_STATE_FILE))).toEqual({
      aiThreadMeta: {
        t1: { pinned: true, unread: true, title: "見出し" },
        t2: { settledAt: iso },
      },
    });
  });
});
