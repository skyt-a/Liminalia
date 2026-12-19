import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { encodingDiagnostic, isDraftSource, parse, scenarioEncoding, shownImages, type Diagnostic, type Statement } from "@liminalia/lang";
import { listScenarioFiles, loadProject, loadScenarioSource, projectScripts, projectShownImages, readScenarioFile, scenarioFileEncoding } from "@liminalia/project";
import * as sharedLook from "@liminalia/studio/project-look";
import { LimProject } from "../../vscode/src/model.ts";
import { buildInput, listAssets, loadCommands, readCastFile, readProjectInfo, listScenarioFiles as vscodeListScenarioFiles } from "../../vscode/src/project.ts";
import { labelLineOf } from "../src/seed.ts";

/**
 * シナリオ読み込み処理の共通化前後で結果が一致することを検証する互換性テスト。
 * 共通化前に各呼び出し元へ個別実装されていた旧ロジックを本テスト内に保持し、共通化後の関数と結果を突き合わせる。
 * テンプレート、サンプル（examples/）、公式サイトのチュートリアル・ガイド用シナリオ、テストフィクスチャ、エッジケース集の全データで検証する。
 * 大規模プロジェクトで追加検証する場合は環境変数 LIMINALIA_READING_PARITY にパス区切りでディレクトリを指定する（対象プロジェクトは変更しない）。
 */

const REPO = resolve(import.meta.dirname, "../../..");
const CORPORA = ["templates/default", "examples/lighthouse", "examples/lighthouse-en", "site/tutorial", "site/guide", "packages/runtime/test/fixtures/branching", "packages/vscode/test/fixture"].map((p) => join(REPO, p));
const EXTRA = (process.env.LIMINALIA_READING_PARITY ?? "").split(delimiter).filter((p) => p !== "");
/** プロジェクト構成を持たない単体シナリオファイル（サイトの試遊ページ用サンプル）。行単位の解析のみ比較する。 */
const LOOSE = ["site/try/sample.lim", "site/try/sample.en.lim"].map((p) => join(REPO, p));

const work = mkdtempSync(join(tmpdir(), "liminalia-reading-parity-"));
/** エッジケースを集めたテスト用プロジェクト（サブディレクトリ、ドット始まりディレクトリ、Shift_JIS、UTF-16、CRLF、下書き、数値ファイル名、空セリフ、先頭 BOM）。 */
const EDGE = join(work, "edge");
afterAll(() => rmSync(work, { recursive: true, force: true }));

beforeAll(() => {
  cpSync(join(REPO, "templates/default"), EDGE, { recursive: true });
  const put = (name: string, data: string | Buffer) => {
    mkdirSync(join(EDGE, "scenario", name, ".."), { recursive: true });
    writeFileSync(join(EDGE, "scenario", name), data);
  };
  put("part1/chapter2.lim", "# chapter2\n@bg hill_night.webp\nアカリ「」\nアカリ「続きです」\n@jump start#night\n");
  put(".trash/old.lim", "# old\n捨てたもの\n");
  put("part1/.draft.lim", "# hidden\n");
  put("9.lim", "# nine\n@bg cg/star.webp\n九\n");
  put("10.lim", "// lim: draft\n# ten\n@bg cg/dawn.webp\n十\n");
  put("macro.lim", "@define pose()\n# in_macro\n@return\n@end\n# after\n@html\n# not_a_label\n<p>x</p>\n@end\n# not_a_label\n");
  put("replacement.lim", "# replacement\n\uFFFD は UTF-8 の置き換えの字\n");
  put("crlf.lim", "// 改行が CRLF の台本\r\n# crlf\r\n@bg hill_dusk.webp\r\nソウ「……」\r\n  # indented\r\n　地の文。\r\n");
  // Shift_JIS（「# sjis」「あい」「@stop」）と BOM 付き UTF-16LE のファイル
  put("sjis.lim", Buffer.concat([Buffer.from("# sjis\n"), Buffer.from([0x82, 0xa0, 0x82, 0xa2]), Buffer.from("\n@stop\n")]));
  put("utf16.lim", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("# utf16\nあ\n", "utf16le")]));
  // 先頭 BOM 付き UTF-8 の下書きシナリオと、1 行目がコマンドから始まるシナリオ
  put("bom-draft.lim", "\uFEFF// lim: draft\n# bomdraft\n　下書き。\n");
  put("bom-command.lim", "\uFEFF@bg hill_dusk.webp\n# bomcommand\n　一つめ。\n");
});

/** 比較対象のプロジェクトディレクトリ一覧（実在するもののみ）。 */
function projects(): string[] {
  return [...CORPORA, EDGE, ...EXTRA].filter((d) => existsSync(join(d, "liminalia.json")));
}

/** プロジェクト内の全シナリオを UTF-8 文字列として読み込む（非 UTF-8 ファイルも置換文字を含むまま返す）。 */
function sources(dir: string): { name: string; path: string; text: string }[] {
  return listScenarioFiles(loadProject(dir).paths.scenario).map((f) => ({ ...f, text: readFileSync(f.path).toString("utf8") }));
}

// ---- 共通化前の旧実装（比較基準） ----

/** 共通化前の VS Code 拡張におけるシナリオ一覧取得ロジック（packages/vscode/src/project.ts の旧 listScenarioFiles）。 */
function vscodeListBefore(dir: string): Map<string, string> {
  const out: [string, string][] = [];
  const walk = (folder: string, prefix: string) => {
    for (const e of readdirSync(folder, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue;
      const path = join(folder, e.name);
      if (e.isDirectory()) walk(path, `${prefix}${e.name}/`);
      else if (e.name.endsWith(".lim")) out.push([`${prefix}${e.name.slice(0, -".lim".length)}`, path]);
    }
  };
  if (existsSync(dir)) walk(dir, "");
  return new Map(out.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** 共通化前の lim check におけるファイル読み込みと文字コード判定ロジック（packages/cli/src/commands/check.ts）。 */
function checkReadBefore(path: string): { text: string; encoding: string | null } {
  const bytes = readFileSync(path);
  const encoding = scenarioEncoding(bytes);
  return { text: bytes.toString("utf8"), encoding };
}

/** 共通化前の Studio における置換文字（U+FFFD）検出時のみ文字コードを判定するロジック（packages/studio/src/server/workspace.ts）。 */
function studioEncodingBefore(path: string, text: string | null): string | null {
  return text?.includes("\uFFFD") ? scenarioEncoding(readFileSync(path)) : null;
}

/** 共通化前の lim coverage における実行前シナリオ読み込みロジック（packages/cli/src/commands/coverage.ts）。 */
function coverageReadBefore(scenario: string, f: string): string {
  const bytes = readFileSync(join(scenario, `${f}.lim`));
  const encoding = scenarioEncoding(bytes);
  if (encoding) throw new Error(`${f}.lim: ${encodingDiagnostic(f, encoding).message}`);
  return bytes.toString("utf8");
}

/** 共通化前のテスト用セーブ生成におけるラベル行番号（1 始まり、未検出時は 0）の検索ロジック（packages/cli/src/seed.ts）。 */
function seedLabelLineBefore(source: string, label: string): number {
  return source.split("\n").findIndex((l) => l.trim() === `# ${label}`) + 1;
}

/** 共通化前のシナリオ内参照画像の収集ロジック（packages/project/src/index.ts の旧 projectShownImages。speakers 未指定でパースしていた実装）。 */
function shownImagesBefore(scenario: string): string[] {
  const files = listScenarioFiles(scenario).sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
  const out = new Set<string>();
  for (const { name, path } of files) {
    const script = parse(readScenarioFile(path).text, name);
    for (const image of script.draft ? [] : shownImages([[name, script]])) out.add(image);
  }
  return [...out];
}

/** 共通化前のデスクトップ版 Studio 起動画面におけるプロジェクト概要抽出ロジック（packages/studio-desktop/src/shared/project-look.ts）。 */
const desktopLook = (() => {
  const QUOTE_LIMIT = 120;
  const COVER_NAME = /(^|[\\/_.-])(title|cover|kv|key_?visual|タイトル)/i;
  const NOT_COVER = /(button|btn|logo|icon|thumb)/i;
  const chooseCover = (files: readonly string[]): string | null => {
    const usable = files.filter((f) => /\.(png|jpe?g|webp|avif)$/i.test(f) && !NOT_COVER.test(f));
    const depth = (f: string) => f.split(/[\\/]/).length;
    const named = usable.filter((f) => COVER_NAME.test(f)).sort((a, b) => depth(a) - depth(b));
    return named[0] ?? usable[0] ?? null;
  };
  const storyText = (raw: string): { speaker: string | null; text: string } | null => {
    const line = raw.trim();
    if (line === "" || /^(@|#|\/\/|- )/.test(line)) return null;
    const plain = line
      .replace(/\{r ([^|}]*)\|[^}]*\}/g, "$1")
      .replace(/\{[^}]*\}/g, "")
      .replace(/\\(.)/g, "$1")
      .trim();
    if (plain === "") return null;
    const said = /^([^「」"“”:：\s]{1,20})(?:(「.*)| ?(["“].*))$/.exec(plain);
    const [speaker, text] = said ? [said[1] ?? null, said[2] ?? said[3] ?? plain] : [null, plain];
    return { speaker, text: text.length > QUOTE_LIMIT ? `${text.slice(0, QUOTE_LIMIT)}…` : text };
  };
  const storyLineAt = (source: string, line: number, file: string, resume: boolean) => {
    const lines = source.split(/\r?\n/);
    const at = Math.min(Math.max(line, 1), lines.length) - 1;
    const order = [...Array(at + 1).keys()].reverse().slice(0, 40).concat([...Array(lines.length - at - 1).keys()].map((i) => at + 1 + i).slice(0, 200));
    for (const i of order) {
      const found = storyText(lines[i] ?? "");
      if (found) return { ...found, file: file.replace(/\.lim$/, ""), line: i + 1, resume };
    }
    return null;
  };
  const titleHue = (title: string): number => {
    let h = 0;
    for (const c of title) h = (h * 31 + (c.codePointAt(0) ?? 0)) % 360;
    return h;
  };
  return { chooseCover, storyText, storyLineAt, titleHue };
})();

/** 関数の戻り値またはスローされた例外メッセージを結果オブジェクトとして返す。 */
function outcome<T>(f: () => T): { ok: T } | { error: string } {
  try {
    return { ok: f() };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

describe("台本を読む処理をまとめても同じ結果になる", () => {
  it("比べる作品がある", () => {
    expect(projects().length).toBeGreaterThanOrEqual(CORPORA.length);
  });

  it("台本の一覧（VS Code の拡張と @liminalia/project の listScenarioFiles）", () => {
    for (const dir of projects()) {
      const scenario = loadProject(dir).paths.scenario;
      const shared = listScenarioFiles(scenario);
      expect(new Map(shared.map((f) => [f.name, f.path])), dir).toEqual(vscodeListBefore(scenario));
      expect(vscodeListScenarioFiles(scenario), dir).toEqual(vscodeListBefore(scenario));
    }
    // エッジケース確認: サブディレクトリは "/" 区切り、ドット始まりは除外、キーは辞書順ソート
    expect([...vscodeListScenarioFiles(join(EDGE, "scenario")).keys()]).toEqual(["10", "9", "bom-command", "bom-draft", "crlf", "epilogue", "macro", "part1/chapter2", "replacement", "sjis", "start", "utf16"]);
  });

  it("台本の字面と文字コード（lim check の読み方と readScenarioFile）", () => {
    for (const dir of projects()) {
      for (const { path } of listScenarioFiles(loadProject(dir).paths.scenario)) expect(readScenarioFile(path), path).toEqual(checkReadBefore(path));
    }
    // 置換文字（U+FFFD）の有無を起点とする文字コード判定（Studio / VS Code 拡張）でも結果が一致する
    for (const dir of projects()) {
      for (const { path } of listScenarioFiles(loadProject(dir).paths.scenario)) {
        const text = readFileSync(path, "utf8");
        expect(scenarioFileEncoding(path, text), path).toBe(studioEncodingBefore(path, text));
        expect(scenarioFileEncoding(path), path).toBe(checkReadBefore(path).encoding);
      }
    }
    expect(scenarioFileEncoding(join(EDGE, "scenario/replacement.lim"), readFileSync(join(EDGE, "scenario/replacement.lim"), "utf8"))).toBeNull();
    expect(scenarioFileEncoding(join(EDGE, "scenario/nowhere.lim"), null)).toBeNull();
    expect(scenarioFileEncoding(join(EDGE, "scenario/nowhere.lim"))).toBeNull();
    expect(readScenarioFile(join(EDGE, "scenario/sjis.lim")).encoding).toBe("Shift_JIS");
    expect(readScenarioFile(join(EDGE, "scenario/utf16.lim")).encoding).toBe("UTF-16");
  });

  it("流すための読み込み（lim coverage の読み方と loadScenarioSource）", () => {
    for (const dir of projects()) {
      const scenario = loadProject(dir).paths.scenario;
      for (const { name } of listScenarioFiles(scenario)) {
        expect(outcome(() => loadScenarioSource(scenario, name)), `${dir} ${name}`).toEqual(outcome(() => coverageReadBefore(scenario, name)));
      }
    }
    expect(outcome(() => loadScenarioSource(join(EDGE, "scenario"), "sjis"))).toEqual({ error: "sjis.lim: このファイルは UTF-8 で読めません（Shift_JIS で保存されているようです）" });
    // 存在しないファイルは生の ENOENT ではなくファイル未検出のエラーメッセージを返す
    expect(outcome(() => loadScenarioSource(join(EDGE, "scenario"), "nowhere"))).toEqual({ error: "ファイル nowhere.lim が見つかりません" });
  });

  it("下書きの見分け（lim build の書き出しの読み方と、解析した Script.draft）", () => {
    for (const dir of projects()) {
      for (const { name, path, text } of sources(dir)) {
        expect(isDraftSource(readScenarioFile(path).text), path).toBe(isDraftSource(readFileSync(path, "utf8")));
        expect(isDraftSource(text), path).toBe(parse(text, name).draft === true);
      }
    }
    expect(isDraftSource(readScenarioFile(join(EDGE, "scenario/10.lim")).text)).toBe(true);
    // 先頭 BOM 付きの下書きファイルも、isDraftSource とパーサーの双方で下書きとして認識される
    const bom = readScenarioFile(join(EDGE, "scenario/bom-draft.lim")).text;
    expect([isDraftSource(bom), parse(bom, "bom-draft").draft]).toEqual([true, true]);
    expect(parse(readScenarioFile(join(EDGE, "scenario/bom-command.lim")).text, "bom-command").body[0]).toMatchObject({ kind: "command", name: "bg" });
  });

  it("ラベルの行（テスト用セーブの字面での探し方と、解析したラベル）", () => {
    let labels = 0;
    const files = projects().flatMap((dir) => sources(dir).filter((f) => !readScenarioFile(f.path).encoding));
    for (const path of LOOSE) files.push({ name: "sample", path, text: readFileSync(path, "utf8") });
    for (const { name, path, text } of files) {
      const script = parse(text, name);
      const names = new Set<string>();
      const collect = (body: readonly Statement[]) => {
        for (const s of body) {
          if (s.kind === "label") names.add(s.name);
          else if (s.kind === "if") for (const b of s.branches) collect(b.body);
          else if (s.kind === "define") collect(s.body);
        }
      };
      collect(script.body);
      for (const label of names) {
        // @html ブロック内のラベル風テキストは旧実装から意図的に改善した箇所のため、後続のアサーションで個別確認する
        if (path.endsWith("macro.lim") && label === "not_a_label") continue;
        labels++;
        expect(labelLineOf(script, label), `${path} #${label}`).toBe(seedLabelLineBefore(text, label));
      }
      expect(labelLineOf(script, "no-such-label-here"), path).toBe(seedLabelLineBefore(text, "no-such-label-here"));
    }
    expect(labels).toBeGreaterThan(20);
    // CRLF 改行のシナリオやインデント付きラベルでも同じ行番号を返す
    const crlf = readFileSync(join(EDGE, "scenario/crlf.lim"), "utf8");
    expect(labelLineOf(parse(crlf, "crlf"), "indented")).toBe(5);
    expect(seedLabelLineBefore(crlf, "indented")).toBe(5);
    // @define 内のラベルは旧実装と同じ行番号を返し、@html ブロック内のラベル風テキストは無視して後続の本物のラベル行を返す
    const macro = readFileSync(join(EDGE, "scenario/macro.lim"), "utf8");
    expect(labelLineOf(parse(macro, "macro"), "in_macro")).toBe(seedLabelLineBefore(macro, "in_macro"));
    expect(seedLabelLineBefore(macro, "not_a_label")).toBe(7);
    expect(labelLineOf(parse(macro, "macro"), "not_a_label")).toBe(10);
  });

  it("シナリオが出す画像（話者なしで読む projectShownImages と、projectScripts の台本）", () => {
    for (const dir of projects()) {
      const project = loadProject(dir);
      const before = shownImagesBefore(project.paths.scenario);
      expect(projectShownImages(project), dir).toEqual(before);
      const fromScripts = new Set<string>();
      for (const [name, { script }] of projectScripts(project)) if (!script.draft) for (const image of shownImages([[name, script]])) fromScripts.add(image);
      expect([...fromScripts], dir).toEqual(before);
    }
    expect(projectShownImages(loadProject(EDGE))).toContain("cg/star.webp");
    expect(projectShownImages(loadProject(EDGE))).not.toContain("cg/dawn.webp");
  });
});

describe("UTF-8 で読めない台本の検査", { timeout: 180_000 }, () => {
  /** 診断結果の比較用フォーマット（ソートして順序非依存にする）。 */
  const brief = (list: readonly Diagnostic[]) => list.map((d) => `${d.file}:${d.line} ${d.severity} ${d.code}`).sort();

  it("VS Code の拡張でも、lim check と同じく bad-encoding だけにする（化けた中身からの診断を出さない）", async () => {
    const r = spawnSync(process.execPath, [join(REPO, "packages/cli/bin/lim.mjs"), "check", EDGE, "--json"], { cwd: REPO, encoding: "utf8", timeout: 120_000 });
    const cli = (JSON.parse(r.stdout) as { diagnostics: Diagnostic[] }).diagnostics;
    const info = readProjectInfo(EDGE);
    const commands = await loadCommands(info, { trusted: true, workspaceFolders: [EDGE], node: process.execPath });
    const { speakers, cast } = readCastFile(info.paths.cast);
    const textOf = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : null);
    const vscode = new LimProject(buildInput(info, { commands, speakers, cast }, textOf, (folder) => listAssets(join(info.paths.assets, folder)))).diagnostics();
    for (const file of ["sjis", "utf16"]) {
      expect(brief(cli.filter((d) => d.file === file)), file).toEqual([`${file}:1 error bad-encoding`]);
      expect(brief(vscode.filter((d) => d.file === file)), file).toEqual([`${file}:1 error bad-encoding`]);
    }
    expect(brief(vscode)).toEqual(brief(cli));
  });
});

describe("作品の顔（制作アプリの起動画面とスマホ版の入口）の読み方", () => {
  /** 比較対象の全シナリオ行（各プロジェクトのシナリオと試遊ページ用サンプル）。 */
  const lines = () => {
    const out: { where: string; text: string; source: string; line: number }[] = [];
    const add = (where: string, source: string) => source.split(/\r?\n/).forEach((text, i) => out.push({ where: `${where}:${i + 1}`, text, source, line: i + 1 }));
    for (const dir of projects()) for (const f of sources(dir)) add(f.path, f.text);
    for (const path of LOOSE) add(path, readFileSync(path, "utf8"));
    return out;
  };
  /** 本文が空のセリフ行（旧実装ではモバイル版のみ除外していたケース）か判定する。 */
  const emptySpeech = (raw: string) => {
    const r = desktopLook.storyText(raw);
    return r !== null && /^[「」"“”\s]*$/.test(r.text);
  };

  it("本文の一行の読み方は、中身の無い台詞を見せないことだけが違う", () => {
    let empties = 0;
    for (const l of lines()) {
      const before = desktopLook.storyText(l.text);
      if (emptySpeech(l.text)) {
        empties++;
        expect(sharedLook.storyText(l.text), l.where).toBeNull();
      } else expect(sharedLook.storyText(l.text), l.where).toEqual(before);
    }
    expect(empties).toBeGreaterThan(0);
  });

  it("その場所の一行の引き方も同じ（中身の無い台詞は飛ばす）", () => {
    // 各行から前後を走査するため、実行時間を抑えて 7 行おきにサンプリング比較する
    for (const l of lines()) {
      if (l.line % 7 !== 1) continue;
      const shared = sharedLook.storyLineAt(l.source, l.line, "f.lim", false);
      const before = desktopLook.storyLineAt(l.source, l.line, "f.lim", false);
      // 旧実装が空のセリフ行を拾っていたケースのみ差分を許容する
      if (before && emptySpeech(l.source.split(/\r?\n/)[before.line - 1] ?? "")) continue;
      expect(shared, l.where).toEqual(before);
    }
  });

  it("表紙の選び方は、最初の背景を渡さなければ同じ", () => {
    for (const dir of projects()) {
      const bg = join(loadProject(dir).paths.assets, "backgrounds");
      if (!existsSync(bg)) continue;
      const files: string[] = [];
      const walk = (folder: string, prefix: string) => {
        for (const name of readdirSync(folder).sort()) {
          if (name.startsWith(".")) continue;
          const path = join(folder, name);
          if (statSync(path).isDirectory()) walk(path, `${prefix}${name}/`);
          else files.push(`${prefix}${name}`);
        }
      };
      walk(bg, "");
      expect(sharedLook.chooseCover(files), dir).toBe(desktopLook.chooseCover(files));
    }
    expect(sharedLook.titleHue("星を待つ丘")).toBe(desktopLook.titleHue("星を待つ丘"));
  });
});
