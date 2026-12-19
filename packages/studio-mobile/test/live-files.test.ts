import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadProject } from "@liminalia/project";
import { touchesLiveConfig } from "../src/sw/live-files.ts";

/**
 * モバイル / ブラウザ版でのファイル保存時に、起動中のテストプレイ画面へ設定更新（liveConfig）を再送する対象判定のテスト。
 * カスタム画面テンプレート（ui.templates）編集時もデスクトップ版開発サーバーと同様に更新通知されることを検証する。
 */
const dir = mkdtempSync(join(tmpdir(), "liminalia-mobile-live-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("スマホ版の設定の送り直し", () => {
  cpSync(resolve(import.meta.dirname, "../../../templates/default"), dir, { recursive: true });
  const config = JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as { ui?: Record<string, unknown> };
  writeFileSync(join(dir, "liminalia.json"), JSON.stringify({ ...config, ui: { ...config.ui, templates: { confirm: "ui/screens/confirm/confirm.html" } } }));
  const project = loadProject(dir);

  it("登録した画面のテンプレート、liminalia.json、台本を書いたら送り直す", () => {
    expect(touchesLiveConfig(project, join(dir, "ui/screens/confirm/confirm.html"))).toBe(true);
    expect(touchesLiveConfig(project, join(dir, "liminalia.json"))).toBe(true);
    expect(touchesLiveConfig(project, join(project.paths.scenario, "start.lim"))).toBe(true);
  });

  it("登録していないテンプレートと、ほかのファイルでは送らない", () => {
    expect(touchesLiveConfig(project, join(dir, "ui/screens/menu/menu.html"))).toBe(false);
    expect(touchesLiveConfig(project, join(dir, "cast.json"))).toBe(false);
  });
});
