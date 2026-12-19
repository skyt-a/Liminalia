import { cpSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadProject } from "@liminalia/project";
import type { ViteDevServer } from "vite";
import { Api } from "../src/client/api.ts";
import { suggestionPrompt } from "../src/client/agents-suggest.tsx";
import { parseImportReport } from "../src/model/import-report.ts";
import { STUDIO_API } from "../src/protocol.ts";
import { readImportReport } from "../src/server/import-report.ts";
import { studioServer } from "../src/server/index.ts";

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");

describe("parseImportReport", () => {
  it("TyranoScript の報告から手作業、エラー、不一致、不足素材を集計する（チェックエラーがあるときは汎用タグを二重に数えない）", () => {
    const md = [
      "# インポートの報告（3 ファイル）",
      "",
      "| 結果 | 件数 | 割合 |",
      "|---|---:|---:|",
      "| mapped | 40 | 88.89% |",
      "| dropped | 2 | 4.44% |",
      "| generic | 2 | 4.44% |",
      "| manual | 1 | 2.22% |",
      "",
      "## 未対応のタグ（汎用の形で書き出したもの）",
      "",
      "- shake_custom: 2",
      "",
      "## 手作業が必要な箇所",
      "",
      "- scene1.ks:18 [manual-expression] [emb] の式を変換できません: f.point + 1",
      "",
      "## コマンドのチェックエラー",
      "",
      "- scene1.lim:22 [unknown-command] 未定義のコマンド @shake_custom",
      "- scene1.lim:30 [unknown-command] 未定義のコマンド @shake_custom",
      "",
      "## 本文の不一致（各ファイル最初の一件）",
      "",
      "- scene2: 14 行目の本文が一致しません",
      "",
      "## 素材",
      "",
      "- 素材 10 件をコピーしました（1.2 MB）、インポート元に見つからなかった 4 件",
      "",
      "### インポート元に見つからなかった素材",
      "",
      "- bgimage/forest.png",
      "- ほか 3 件",
      "",
    ].join("\n");

    const r = parseImportReport("import-report.md", "tyrano", md, 10);
    // 手作業 1 + チェックエラー 2 + 不一致 1 + 不足素材 (1 + ほか 3) = 8
    expect(r.count).toBe(8);
    expect(r.file).toBe("import-report.md");
    expect(r.kind).toBe("tyrano");
    expect(r.items).toEqual([
      "scene1.ks:18 [manual-expression] [emb] の式を変換できません: f.point + 1",
      "scene1.lim:22 [unknown-command] 未定義のコマンド @shake_custom",
      "scene1.lim:30 [unknown-command] 未定義のコマンド @shake_custom",
      "本文の不一致: scene2: 14 行目の本文が一致しません",
      "未対応タグ: shake_custom: 2",
      "不足素材: bgimage/forest.png",
    ]);
  });

  it("Ren'Py / Ink / Yarn の報告では対応表に無いタグ・コマンドの件数と手作業を合算する", () => {
    const md = [
      "# 取り込みの報告（renpy、2 ファイル）",
      "",
      "| 結果 | 件数 | 割合 |",
      "|---|---:|---:|",
      "| mapped | 120 | 96.00% |",
      "| dropped | 0 | 0.00% |",
      "| generic | 3 | 2.40% |",
      "| manual | 2 | 1.60% |",
      "",
      "## 対応表に無いタグとコマンド（コメントにしたもの）",
      "",
      "- camera_pan: 3",
      "",
      "## 変換しない構文",
      "",
      "- renpy-python: 2",
      "",
      "## 手作業が必要な箇所",
      "",
      "- script.rpy:12 [renpy-python] python ブロックは変換していません",
      "- script.rpy:48 [renpy-python] python ブロックは変換していません",
      "",
      "## 情報",
      "",
      "- script.rpy:5 [renpy-undeclared] score は default で宣言されていないので、初期値を 0 にしました",
      "",
    ].join("\n");

    const r = parseImportReport("renpy-import-report.md", "renpy", md, 10);
    // 対応表に無いタグ 3 + 手作業 2 = 5（変換しない構文は手作業に明細があるため二重に足さない、情報は足さない）
    expect(r.count).toBe(5);
    expect(r.items).toEqual([
      "script.rpy:12 [renpy-python] python ブロックは変換していません",
      "script.rpy:48 [renpy-python] python ブロックは変換していません",
      "未対応: camera_pan: 3",
    ]);
  });

  it("AI が対応済み項目を各節から消したあとは先頭の集計表が残っていても残件 0 になる", () => {
    const md = [
      "# 取り込みの報告（ink、1 ファイル）",
      "",
      "| 結果 | 件数 | 割合 |",
      "|---|---:|---:|",
      "| mapped | 10 | 83.33% |",
      "| manual | 2 | 16.67% |",
      "",
      "## 対応表に無いタグとコマンド（コメントにしたもの）",
      "",
      "## 手作業が必要な箇所",
      "",
    ].join("\n");

    const r = parseImportReport("ink-import-report.md", "ink", md);
    expect(r.count).toBe(0);
    expect(r.items).toEqual([]);
  });
});

describe("readImportReport と GET /import-report", () => {
  const dirs: string[] = [];
  const servers: Server[] = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("報告が無ければ null、複数あれば新しい報告を返し、API からも取得できる", async () => {
    const dir = mkdtempSync(join(tmpdir(), "liminalia-import-report-"));
    dirs.push(dir);
    cpSync(TEMPLATE, dir, { recursive: true });

    expect(readImportReport(loadProject(dir))).toBeNull();

    const oldFile = join(dir, "import-report.md");
    writeFileSync(oldFile, "# インポートの報告（1 ファイル）\n\n## 手作業が必要な箇所\n\n- a.ks:1 [manual-cond] 式\n");
    utimesSync(oldFile, 1_000_000, 1_000_000);

    const newFile = join(dir, "renpy-import-report.md");
    writeFileSync(newFile, "# 取り込みの報告（renpy、1 ファイル）\n\n## 手作業が必要な箇所\n\n- script.rpy:9 [renpy-screen] screen は変換していません\n");
    utimesSync(newFile, 2_000_000, 2_000_000);

    type Middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;
    let middleware: Middleware | null = null;
    const fake = {
      watcher: { add: () => {}, on: () => {} },
      middlewares: { use: (fn: Middleware) => (middleware = fn) },
      ws: { send: () => {} },
      transformIndexHtml: async (_url: string, html: string) => html,
      config: { logger: { error: () => {} } },
    };
    const plugin = studioServer(loadProject(dir), dir);
    (plugin.configureServer as (s: ViteDevServer) => void)(fake as unknown as ViteDevServer);
    const http = createServer((req, res) =>
      middleware!(req, res, () => {
        res.statusCode = 404;
        res.end();
      }),
    );
    servers.push(http);
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    const api = new Api(`http://127.0.0.1:${(http.address() as AddressInfo).port}${STUDIO_API}`);

    const summary = await api.importReport();
    expect(summary).toEqual({
      file: "renpy-import-report.md",
      kind: "renpy",
      count: 1,
      items: ["script.rpy:9 [renpy-screen] screen は変換していません"],
    });

    const prompt = suggestionPrompt({ kind: "import", count: summary!.count, items: summary!.items, file: summary!.file });
    expect(prompt).toContain("renpy-import-report.md");
    expect(prompt).toContain("plugins/");
    expect(prompt).toContain("ui/");
    expect(prompt).toContain("cast.json");
    expect(prompt).toContain("liminalia.json");
    expect(prompt).toContain("- script.rpy:9 [renpy-screen] screen は変換していません");
  });
});
