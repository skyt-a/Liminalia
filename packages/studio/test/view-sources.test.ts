import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Locator, type Page } from "playwright-core";
import { loadProject } from "@liminalia/project";
import { findChromium } from "../../cli/src/chromium.ts";
import { openGameSection } from "./game-section.ts";
import { STUDIO_EVENT, STUDIO_PAGE } from "../src/protocol.ts";
import { VIEW_SOURCES } from "../src/client/view-sources.ts";
import { applyReview } from "../src/server/reviews.ts";

/**
 * プロジェクトファイルの内容を表示する各ビュー（../src/client/view-sources.ts の VIEW_SOURCES）が、
 * 外部変更（別アプリ、AI、別ウィンドウでの保存）を受けて再描画されること、および古い表示状態からの保存で外部変更を上書きしないことを lim studio 上で検証する。
 *
 * - 新規の組み込みビューを追加して VIEW_SOURCES に未登録の場合は失敗させる（クライアントソースの StudioView ID と照合、ブラウザ不要）
 * - ファイルを表示する全ビューについて PROBES に検証手順を定義し、未定義があれば失敗させる
 * - 古い状態からの保存テストでは、開発サーバーからの変更通知（STUDIO_EVENT）を一時保留し、ビューが古い内容を表示したまま保存操作を行う
 *
 * ブラウザ検証は Chromium が必要なため、LIMINALIA_E2E_BROWSER=1 のときのみ実行する。
 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
const LIM = resolve(import.meta.dirname, "../../cli/bin/lim.mjs");
const CLIENT = resolve(import.meta.dirname, "../src/client");

const read = (dir: string, path: string) => readFileSync(join(dir, path), "utf8");
const readJson = (dir: string, path: string) => JSON.parse(read(dir, path)) as Record<string, unknown>;
const writeJson = (dir: string, path: string, value: unknown) => writeFileSync(join(dir, path), `${JSON.stringify(value, null, 2)}\n`);
const config = (dir: string) => readJson(dir, "liminalia.json") as { variables?: Record<string, unknown>; ui?: { text?: Record<string, unknown> }; title?: string; author?: string; version?: string; plugins?: string[] };
const changeConfig = (dir: string, change: (c: ReturnType<typeof config>) => void) => {
  const c = config(dir);
  change(c);
  writeJson(dir, "liminalia.json", c);
};
type CastJson = { cast: Record<string, { appearances: Record<string, { variants: Record<string, unknown> }> }> };
const addVariant = (dir: string, name: string) => {
  const c = readJson(dir, "cast.json") as unknown as CastJson;
  const variants = c.cast["アカリ"]!.appearances["default"]!.variants;
  variants[name] = structuredClone(variants["normal"]);
  writeJson(dir, "cast.json", c);
};
/** 入力欄に値を入力してフォーカスを外す（change イベントで保存を発火させる。フォーカス中は外部変更による再描画が保留されるため）。 */
const type = async (field: Locator, text: string) => {
  await field.fill(text);
  await field.evaluate((e) => (e as HTMLElement).blur());
};
const notice = (page: Page) => page.locator(".notice").textContent().then((t) => t ?? "");

/** ビューごとの外部変更・競合保存の検証定義。 */
interface Probe {
  /** 検証ケースの表示名。 */
  name: string;
  /** ビューを開いた後、検証対象セクションの展開や初期読み込み完了まで待機する。 */
  ready(view: Locator, dir: string): Promise<void>;
  /** ディスク上のファイルを直接書き換える処理と、その変更がビュー上に反映されたかの判定処理。 */
  external: { write(dir: string): void; shown(view: Locator): Promise<boolean> };
  /**
   * 古い表示状態からの保存テスト定義。
   * write は変更通知を保留している間に行う外部書き込み、save はビュー上での保存操作、done は保存完了（または競合拒否）の判定、
   * kept は保存後に外部変更がディスク上に保持されているかの判定。文字列の場合は読み取り専用等で競合保存が発生しない理由を表す。
   */
  stale: { write(dir: string): void; save(view: Locator, page: Page): Promise<void>; done(dir: string, page: Page): Promise<boolean> | boolean; kept(dir: string): boolean } | string;
}

/** プロジェクトファイルを表示する各ビュー（VIEW_SOURCES の shows が非空のもの）に対する検証定義テーブル。 */
const PROBES: Record<string, Probe[]> = {
  cast: [
    {
      name: "表情の一覧",
      ready: (view) => view.getByLabel("台詞のフォント").waitFor(),
      external: { write: (dir) => addVariant(dir, "e2e_external"), shown: async (view) => (await view.textContent())!.includes("e2e_external") },
      stale: {
        write: (dir) => addVariant(dir, "e2e_held"),
        save: (view) => type(view.getByLabel("台詞のフォント"), "e2e-font"),
        // cast.json のハッシュ不一致により開発サーバーが保存を拒否し、ビュー側が再読み込みして通知を表示する
        done: async (_dir, page) => (await notice(page)).includes("読み込み直しました"),
        kept: (dir) => read(dir, "cast.json").includes("e2e_held") && !read(dir, "cast.json").includes("e2e-font"),
      },
    },
  ],
  assets: [
    {
      name: "素材の一覧",
      ready: (view) => view.getByText("usk.webp").first().waitFor(),
      external: { write: (dir) => writeFileSync(join(dir, "assets/backgrounds/e2e_external.png"), ""), shown: async (view) => (await view.textContent())!.includes("e2e_external") },
      stale: "test/asset-upload.test.ts（同じ名前のファイルがあれば上書きせずに断る）と test/file-undo.test.ts（名前の変更とごみ箱は、今のファイルを動かす）",
    },
  ],
  map: [
    {
      name: "シーン",
      ready: (view) => view.getByText("#telescope").first().waitFor(),
      external: { write: (dir) => writeFileSync(join(dir, "scenario/start.lim"), `${read(dir, "scenario/start.lim")}\n# e2e_external\n外で足したシーン。\n`), shown: async (view) => (await view.textContent())!.includes("#e2e_external") },
      stale: "test/scene-move.test.ts と test/label-rename.test.ts（シーンの移動と名前の変更は、今のシナリオを読んで書き換える）",
    },
  ],
  variables: [
    {
      name: "変数の一覧と初期値",
      ready: (view) => view.getByLabel("game.affection 初期値").waitFor(),
      external: {
        write: (dir) => changeConfig(dir, (c) => (c.variables = { ...c.variables, "game.e2e_external": 1 })),
        shown: async (view) => (await view.textContent())!.includes("game.e2e_external"),
      },
      stale: {
        write: (dir) => changeConfig(dir, (c) => (c.variables = { ...c.variables, "game.e2e_held": 2 })),
        save: (view) => type(view.getByLabel("game.affection 初期値"), "5"),
        // 変更した変数キーのみを開発サーバーが最新の liminalia.json にマージして書き込む
        done: (dir) => config(dir).variables?.["game.affection"] === 5,
        kept: (dir) => config(dir).variables?.["game.e2e_held"] === 2,
      },
    },
  ],
  game: [
    {
      name: "ゲームの設定の欄",
      // 設定入力欄は選択したカテゴリ（text）のセクションのみ表示される
      ready: async (view) => {
        await openGameSection(view, "text");
        await view.locator('[data-field="text.size"] input.game-number').waitFor();
      },
      external: {
        write: (dir) => changeConfig(dir, (c) => (c.ui = { ...c.ui, text: { ...c.ui?.text, letterSpacing: "0.11em" } })),
        // 字間（letterSpacing）は em 単位の数値入力欄に反映される
        shown: async (view) => (await view.locator('[data-field="text.letterSpacing"] input[data-part="size"]').inputValue()) === "0.11",
      },
      stale: {
        write: (dir) => changeConfig(dir, (c) => (c.ui = { ...c.ui, text: { ...c.ui?.text, letterSpacing: "0.12em" } })),
        save: (view) => type(view.locator('[data-field="text.size"] input.game-number'), "31"),
        // 読み取り後に外部変更があったため、サーバー側で 3-way マージして両方変更を保存する
        done: (dir) => config(dir).ui?.text?.size === 31,
        kept: (dir) => config(dir).ui?.text?.letterSpacing === "0.12em",
      },
    },
  ],
  screens: [
    {
      name: "ゲームの画面のプレビュー",
      ready: async (view) => {
        await view.locator('.screens-modes .seg[data-mode="part"]').click();
        await view.locator(".screens-frame").waitFor();
        await expect.poll(() => view.getAttribute("data-preview"), { timeout: 30_000 }).toBe("ready");
      },
      external: {
        write: (dir) => changeConfig(dir, (c) => ((c as { ui?: Record<string, unknown> }).ui = { ...c.ui, system: { accent: "#123456" } })),
        // 画面プレビューのプレイヤーが開発サーバーからの通知を受けて CSS 変数を再適用する
        shown: async (view) => (await view.locator(".screens-frame").contentFrame().locator(".stage").evaluate((e) => getComputedStyle(e).getPropertyValue("--lm-accent").trim())) === "#123456",
      },
      stale: {
        write: (dir) => changeConfig(dir, (c) => ((c as { ui?: { system?: Record<string, unknown> } }).ui = { ...c.ui, system: { ...(c.ui as { system?: Record<string, unknown> } | undefined)?.system, border: "#222222" } })),
        // 要素スタイル編集欄でタイトル画面ボタンの角丸（system.radius）を変更して保存する
        save: async (view) => {
          await view.locator(".screens-part-select").selectOption(".lm-title-button");
          await type(view.locator('[data-field="system.radius"] input.game-number'), "9");
        },
        // 読み取り後に外部変更があったため、サーバー側で 3-way マージして両方変更を保存する
        done: (dir) => (config(dir).ui as { system?: { radius?: number } } | undefined)?.system?.radius === 9,
        kept: (dir) => (config(dir).ui as { system?: { border?: string } } | undefined)?.system?.border === "#222222",
      },
    },
  ],
  project: [
    {
      name: "プロジェクトの設定",
      ready: async (view) => {
        await view.getByRole("button", { name: "基本", exact: true }).click();
        await view.locator('[data-path="title"] input').waitFor();
      },
      external: { write: (dir) => changeConfig(dir, (c) => (c.title = "e2e 外の題")), shown: async (view) => (await view.locator('[data-path="title"] input').inputValue()) === "e2e 外の題" },
      stale: {
        write: (dir) => changeConfig(dir, (c) => (c.author = "e2e 外の作者")),
        save: (view) => type(view.locator('[data-path="version"] input'), "9.9.9"),
        done: (dir) => config(dir).version === "9.9.9",
        kept: (dir) => config(dir).author === "e2e 外の作者",
      },
    },
    {
      name: "翻訳",
      ready: async (view, dir) => {
        await view.locator(".segmented button", { hasText: "翻訳" }).click();
        // 翻訳済みの行も含めて一覧表示に切り替える（初期状態は未翻訳のみ）
        await view.locator(".segmented button", { hasText: "すべて" }).click();
        // まず UI 操作で翻訳ファイル（lang/en.json）を生成してから、外部変更テストを行う
        await type(line(view, "epilogue:10"), "e2e-ui-1");
        await expect.poll(() => existsSync(join(dir, "lang/en.json")) && read(dir, "lang/en.json").includes("e2e-ui-1"), { timeout: 10_000 }).toBe(true);
      },
      external: { write: (dir) => writeFileSync(join(dir, "lang/en.json"), read(dir, "lang/en.json").replace("e2e-ui-1", "e2e-external")), shown: async (view) => (await line(view, "epilogue:10").count()) > 0 && (await line(view, "epilogue:10").inputValue()) === "e2e-external" },
      stale: {
        write: (dir) => writeFileSync(join(dir, "lang/en.json"), read(dir, "lang/en.json").replace("e2e-external", "e2e-held")),
        save: (view) => type(line(view, "epilogue:11"), "e2e-ui-2"),
        done: (dir) => read(dir, "lang/en.json").includes("e2e-ui-2"),
        kept: (dir) => read(dir, "lang/en.json").includes("e2e-held"),
      },
    },
  ],
  plugins: [
    {
      name: "プロジェクトのプラグインの一覧",
      ready: (view) => view.getByText("既存のプラグインを追加").waitFor(),
      external: { write: (dir) => changeConfig(dir, (c) => (c.plugins = [...(c.plugins ?? []), "./plugins/e2e-external"])), shown: async (view) => (await view.textContent())!.includes("e2e-external") },
      stale: {
        write: (dir) => changeConfig(dir, (c) => (c.plugins = [...(c.plugins ?? []), "./plugins/e2e-held"])),
        save: async (view) => {
          await view.getByLabel("プラグインのフォルダパス、またはパッケージ名").fill("./plugins/e2e-ui");
          await view.getByRole("button", { name: "追加", exact: true }).click();
        },
        done: (dir) => (config(dir).plugins ?? []).includes("./plugins/e2e-ui"),
        kept: (dir) => (config(dir).plugins ?? []).includes("./plugins/e2e-held"),
      },
    },
  ],
  timeline: [
    {
      name: "開いているシナリオの演出",
      ready: (view) => view.getByText("小さな天文台がある。").first().waitFor(),
      external: {
        write: (dir) => writeFileSync(join(dir, "scenario/start.lim"), read(dir, "scenario/start.lim").replace("小さな天文台がある。", "小さな天文台がある。（外）")),
        shown: async (view) => (await view.textContent())!.includes("（外）"),
      },
      stale: "test/sync.test.ts（シナリオの欄と同じ合わせ直し。読んだあとに変わっていれば、行ごとに合わせてから書く）",
    },
  ],
  reviews: [
    {
      name: "コメントの一覧",
      ready: (view) => view.getByText("コメントはありません").waitFor(),
      external: {
        write: (dir) => void applyReview(loadProject(dir), { kind: "create", file: "start", line: 27, text: "アカリ「着いた……っ。この坂、こんなに長かったっけ」", body: "e2e 外のコメント" }),
        shown: async (view) => (await view.textContent())!.includes("e2e 外のコメント"),
      },
      stale: "test/reviews.test.ts（返信、解決、削除は、そのコメントのファイルだけを今の中身から書き換える）",
    },
  ],
  voices: [
    {
      name: "台詞とボイスの一覧",
      ready: (view) => view.locator(".voice-row", { hasText: "epilogue:18" }).waitFor(),
      external: {
        write: (dir) => writeFileSync(join(dir, "scenario/epilogue.lim"), read(dir, "scenario/epilogue.lim").replace("今度は、もっと早い時間に", "今度は、もっと早い時間に（外）")),
        shown: async (view) => (await view.textContent())!.includes("（外）"),
      },
      stale: {
        write: (dir) => writeFileSync(join(dir, "scenario/epilogue.lim"), read(dir, "scenario/epilogue.lim").replace("ほんとうに明けるんですね", "ほんとうに明けるんですね（外で直した）")),
        save: async (view) => {
          await view.locator(".voice-row", { hasText: "epilogue:18" }).locator(".voice-choose").click();
          await view.locator(".voice-pick-name", { hasText: "e2e.ogg" }).click();
        },
        // 一覧取得後にシナリオファイルが外部変更されていたため書き込みを中止し、再読み込みして通知する
        done: async (_dir, page) => (await notice(page)).includes("シナリオが変わっていたので読み込み直しました"),
        kept: (dir) => read(dir, "scenario/epilogue.lim").includes("（外で直した）") && !read(dir, "scenario/epilogue.lim").includes("@voice e2e"),
      },
    },
  ],
};

/** 翻訳ビュー内の指定箇所（ファイル:行）に対応する翻訳テキストエリアを返す。 */
const line = (view: Locator, where: string) => view.locator(".proj-line", { hasText: where }).locator("textarea.proj-translation").first();

describe("作品のファイルを出す画面の一覧", () => {
  it("標準の画面（StudioView の id）は、すべて VIEW_SOURCES に書いてある", () => {
    const ids = new Set<string>();
    for (const name of readdirSync(CLIENT).filter((f) => /\.tsx?$/.test(f))) {
      const source = readFileSync(join(CLIENT, name), "utf8");
      // 組み込みビュー定義（const view: BuiltinView = { id: "…", title: … } または return { id: "…", title: S.… }、StudioView も同様）から ID を抽出する
      for (const m of source.matchAll(/(?:(?:StudioView|BuiltinView)(?: & [^=]+)? = \{|(?:StudioView|BuiltinView) \{\s*return \{)\s*id: "([a-z-]+)",\s*title:/g)) ids.add(m[1]!);
    }
    expect(ids.size).toBeGreaterThanOrEqual(10);
    expect([...ids].sort()).toEqual(Object.keys(VIEW_SOURCES).sort());
  });

  it("作品のファイルを出す画面は、外の変更と古い中身のままの保存の確かめ方を書いてある。描き直さない画面は理由を書いてある", () => {
    for (const [id, source] of Object.entries(VIEW_SOURCES)) {
      if (source.shows.length > 0) expect(PROBES[id], `${id} の確かめ方（PROBES）がありません`).toBeDefined();
      if (source.follows === "none") expect(source.why, `${id} が外の変更で描き直さない理由（why）がありません`).toBeTruthy();
      else expect(source.shows.length, `${id} は描き直すのに、出しているファイル（shows）がありません`).toBeGreaterThan(0);
    }
    expect(Object.keys(PROBES).filter((id) => !(id in VIEW_SOURCES))).toEqual([]);
  });
});

describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("作品のファイルを出す画面（lim studio）", { timeout: 240_000 }, () => {
  let dir: string;
  let server: ChildProcess;
  let browser: Browser;
  let page: Page;
  /** 外部変更イベントの配信を保留中かどうか。保留中のメッセージは held キューに蓄積する。 */
  let holding = false;
  const held: { send(): void }[] = [];
  const errors: string[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "liminalia-view-sources-"));
    cpSync(TEMPLATE, dir, { recursive: true });
    changeConfig(dir, (c) => {
      c.variables = { "game.affection": 0 };
      (c as Record<string, unknown>).languages = ["ja", "en"];
    });
    // ボイス割り当てテスト用の空音声ファイルと、プラグイン一覧テスト用のダミーディレクトリを作成する
    mkdirSync(join(dir, "assets/voice"), { recursive: true });
    writeFileSync(join(dir, "assets/voice/e2e.ogg"), "");
    for (const name of ["e2e-external", "e2e-held", "e2e-ui"]) {
      mkdirSync(join(dir, "plugins", name), { recursive: true });
      writeJson(dir, `plugins/${name}/package.json`, { name, version: "0.0.0", type: "module" });
    }
    server = spawn(process.execPath, [LIM, "studio", dir, "--port", "0"], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, LIMINALIA_EXIT_WITH_PARENT: "1" } });
    const url = await new Promise<string>((resolve, reject) => {
      let out = "";
      server.stdout!.on("data", (c: Buffer) => {
        out += c.toString();
        const m = /Studio: (\S+)/.exec(out);
        if (m) resolve(m[1]!);
      });
      server.on("exit", (code) => reject(new Error(`lim studio が終わりました（${code}）\n${out}`)));
    });
    browser = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio"] });
    const context = await browser.newContext({ locale: "ja-JP", viewport: { width: 1440, height: 900 } });
    await context.addInitScript('localStorage.setItem("liminalia.studio.tourDone", "1")');
    page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    // 開発サーバーとの WebSocket 通信を中継し、holding 中は外部変更イベントを保留してビューを古い表示状態に保つ
    await page.routeWebSocket(/.*/, (ws) => {
      const upstream = ws.connectToServer();
      ws.onMessage((m) => upstream.send(m));
      upstream.onMessage((m) => {
        if (holding && typeof m === "string" && m.includes(`"event":"${STUDIO_EVENT}"`)) held.push({ send: () => ws.send(m) });
        else ws.send(m);
      });
    });
    // CLI 標準出力の「Studio: 」URL が STUDIO_PAGE パスを指していることを確認する
    expect(new URL(url).pathname).toBe(STUDIO_PAGE);
    await page.goto(url);
    await page.waitForSelector(".cm-content", { state: "attached" });
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    server?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("制作画面の上の帯の画面は、VIEW_SOURCES の画面と同じ（つないだスマホだけの画面を除く）", async () => {
    const ids = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".view-surface[data-view]")].filter((e) => !e.closest(".plg-main")).map((e) => e.dataset.view!));
    expect(ids.sort()).toEqual(
      Object.entries(VIEW_SOURCES)
        .filter(([, source]) => !source.phoneOnly)
        .map(([id]) => id)
        .sort(),
    );
  });

  for (const [id, probes] of Object.entries(PROBES)) {
    for (const probe of probes) {
      it(`${id}（${probe.name}）: 外の変更で描き直し、古い中身のまま保存しても外の変更を上書きしない`, async () => {
        await page.evaluate((v) => (window as unknown as { __liminaliaStudio: { showView(id: string): void } }).__liminaliaStudio.showView(v), id);
        const view = page.locator(`.view-surface[data-view="${id}"]`);
        await probe.ready(view, dir);
        // ビューを開いた状態で外部からディスク上のファイルを直接書き換える
        probe.external.write(dir);
        await expect.poll(() => probe.external.shown(view), { timeout: 15_000, message: `${id}: 外の変更が画面に出ません` }).toBe(true);
        if (typeof probe.stale === "string") return;
        // 外部変更イベントの配信を保留し、古い内容を表示したままビューから保存操作を行う
        const stale = probe.stale;
        holding = true;
        try {
          stale.write(dir);
          await expect.poll(() => held.length, { timeout: 10_000, message: `${id}: 外の変更の知らせが届きません` }).toBeGreaterThan(0);
          await stale.save(view, page);
          await expect.poll(() => stale.done(dir, page), { timeout: 15_000, message: `${id}: 保存が終わりません` }).toBe(true);
          expect(stale.kept(dir), `${id}: 古い中身のまま保存して、外の変更を上書きしました`).toBe(true);
        } finally {
          holding = false;
          for (const m of held.splice(0)) m.send();
        }
      });
    }
  }

  it("画面の中で例外が出ていない", () => {
    expect(errors).toEqual([]);
  });
});
