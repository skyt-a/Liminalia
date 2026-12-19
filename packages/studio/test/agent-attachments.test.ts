import { existsSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AGENT_ATTACHMENT_IMAGE_MAX_BYTES,
  AGENT_ATTACHMENT_TEXT_MAX_BYTES,
  AGENT_ATTACHMENT_TEXT_MAX_CHARS,
  AGENT_ATTACHMENTS_MAX,
  AgentAttachmentStore,
  classifyAttachment,
} from "../src/server/agent-attachments.ts";

const dirs: string[] = [];
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "liminalia-att-store-"));
  dirs.push(d);
  return d;
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("AgentAttachmentStore", () => {
  it("classifies text, image, svg, and binary files cleanly", () => {
    expect(classifyAttachment("notes.txt", "text/plain", Buffer.from("hello"))).toEqual({ kind: "text", mimeType: "text/plain" });
    expect(classifyAttachment("shot.png", "image/png", Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toEqual({ kind: "image", mimeType: "image/png" });
    expect(classifyAttachment("icon.svg", "image/svg+xml", Buffer.from("<svg/>"))).toEqual({ kind: "text", mimeType: "image/svg+xml" });
    expect(classifyAttachment("spec.pdf", "application/pdf", Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0x01]))).toEqual({ kind: "file", mimeType: "application/pdf" });
    // 拡張子なしでも妥当な UTF-8 バイト列であれば text として分類されることを確認
    expect(classifyAttachment("README", "", Buffer.from("日本語テキスト"))).toEqual({ kind: "text", mimeType: "text/plain" });
  });

  it("saves and resolves text, image, and binary attachments outside the project", () => {
    const dir = tempDir();
    const store = new AgentAttachmentStore(dir);

    const manifest = store.save("meta.json", "application/json", Buffer.from('{"scene":2}'));
    expect(store.resolve([manifest.id], { allowBinary: false })[0]?.text).toBe('{"scene":2}');
    const txt = store.save("../secret/plot.md", "text/markdown", Buffer.from("# 第1話\nあらすじ"));
    const img = store.save("ref.png", "image/png", Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const pdf = store.save("brief.pdf", "application/pdf", Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00]));

    // パストラバーサル文字列を除去して単一セグメントの安全なファイル名に正規化することを確認
    expect(txt.name).toBe("plot.md");
    expect(txt.kind).toBe("text");
    expect(img.kind).toBe("image");
    expect(pdf.kind).toBe("file");

    // タスク依頼（`allowBinary: true`）ではテキスト・画像・PDF のすべてを解決できることを確認
    const forTask = store.resolve([txt.id, img.id, pdf.id], { allowBinary: true });
    expect(forTask).toHaveLength(3);
    expect(forTask[0]).toMatchObject({ name: "plot.md", kind: "text", text: "# 第1話\nあらすじ" });
    expect(forTask[0]!.path && existsSync(forTask[0]!.path)).toBe(true);
    expect(forTask[1]).toMatchObject({ name: "ref.png", kind: "image", mimeType: "image/png" });
    expect(forTask[2]).toMatchObject({ name: "brief.pdf", kind: "file", mimeType: "application/pdf" });

    // AI 相談（`allowBinary: false`）ではテキストと画像のみ許可し、PDF 等のバイナリを 400 で拒否することを確認
    const forConsult = store.resolve([txt.id, img.id], { allowBinary: false });
    expect(forConsult).toHaveLength(2);
    expect(() => store.resolve([pdf.id], { allowBinary: false })).toThrow(/相談ではテキストファイルと画像のみ/);
  });

  it("enforces empty, size, count, and text truncation limits", () => {
    const store = new AgentAttachmentStore(tempDir());
    expect(() => store.save("empty.txt", "text/plain", Buffer.alloc(0))).toThrow(/空のファイル/);
    expect(() => store.save("huge.txt", "text/plain", Buffer.alloc(AGENT_ATTACHMENT_TEXT_MAX_BYTES + 1, 0x61))).toThrow(/512 KB/);
    expect(() => store.save("huge.png", "image/png", Buffer.alloc(AGENT_ATTACHMENT_IMAGE_MAX_BYTES + 1))).toThrow(/10 MB/);

    const longText = "あ".repeat(AGENT_ATTACHMENT_TEXT_MAX_CHARS + 500);
    const savedLong = store.save("long.txt", "text/plain", Buffer.from(longText, "utf8"));
    const resolved = store.resolve([savedLong.id], { allowBinary: false });
    expect(resolved[0]!.truncated).toBe(true);
    expect(resolved[0]!.text!.length).toBe(AGENT_ATTACHMENT_TEXT_MAX_CHARS);

    const ids: string[] = [];
    for (let i = 0; i < AGENT_ATTACHMENTS_MAX + 1; i++) {
      ids.push(store.save(`f${i}.txt`, "text/plain", Buffer.from("ok")).id);
    }
    expect(() => store.resolve(ids, { allowBinary: true })).toThrow(/8 件まで/);
  });

  it("prunes expired temporary attachment folders", () => {
    const dir = tempDir();
    const store = new AgentAttachmentStore(dir);
    const old = store.save("old.txt", "text/plain", Buffer.from("old"));
    const folder = join(store.dir, old.id);
    const past = new Date(Date.now() - 25 * 60 * 60 * 1000);
    utimesSync(folder, past, past);

    store.pruneExpired();
    expect(existsSync(folder)).toBe(false);
    expect(() => store.resolve([old.id], { allowBinary: true })).toThrow(/見つかりません/);
  });
});
