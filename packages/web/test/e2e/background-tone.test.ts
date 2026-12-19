import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { findTone, toneMatrix } from "@liminalia/lang";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";

/**
 * 背景連動の色調補正（@bg の tone= および ui.backgroundTones）を実ブラウザで検証する。
 * - 色調付き背景の表示中は立ち絵に色調フィルターが適用され、色調なし背景への切り替えで解除される（優先順位は @bg の tone= > ui.backgroundTones）
 * - @tone による明示指定が最優先となり、@tone none で背景連動の色調に戻り、@tone plain で背景連動の色調も無効化する
 * - セーブ＆ロード、1 ページロールバック、バックログジャンプでその時点の色調が復元される
 * 検証は立ち絵の SVG カラーマトリクス（feColorMatrix）とスクリーンショット上のピクセル色で行う。
 * 環境変数 LIMINALIA_E2E_OUT 指定時は目視確認用のスクリーンショットを保存する。
 */

const OUT = process.env.LIMINALIA_E2E_OUT;
const BODY = resolve(import.meta.dirname, "fixtures/layer-body.png"); // 100×200 の赤色テスト画像

const cast = {
  speakers: ["ユイ"],
  cast: { ユイ: { appearances: { default: { variants: { normal: { image: "yui.png", frame: { width: 100, height: 200, positions: { left: { left: 100, top: 100 } } } } } } } } },
};

/** 各ページの本文テキストと、その時点で立ち絵に適用されているべき色調名（未適用時は null）の対応表。 */
const PAGES: [text: string, tone: string | null][] = [
  ["朝。", null],
  ["夜。", "night"],
  ["白黒の背景。", "mono"],
  ["朝に戻る。", null],
  ["夕方。", "evening"],
  ["決めた色調。", "sepia"],
  ["背景を替えても決めたまま。", "sepia"],
  ["背景の色調に戻る。", "night"],
  ["この人だけ掛けない。", null],
  ["この背景では掛けない。", null],
  ["最後。", "night"],
];

const SCENARIO = `@window show
@bg hill_morning.webp
@chara ユイ normal at=left
朝。
@bg hill_night.webp time=400ms
夜。
@bg hill_dusk.webp tone=mono
白黒の背景。
@bg hill_morning.webp time=300ms
朝に戻る。
@bg hill_dusk.webp
夕方。
@tone sepia
決めた色調。
@bg hill_night.webp
背景を替えても決めたまま。
@tone none
背景の色調に戻る。
@tone plain who=ユイ
この人だけ掛けない。
@tone none
@bg hill_night.webp tone=none
この背景では掛けない。
@bg hill_night.webp
最後。
`;

const BACKGROUND_TONES = { "hill_night.webp": "night", "hill_dusk.webp": "evening" };

/** 色調名からレンダラが feColorMatrix の values 属性に設定する行列文字列を返す（未適用時は null）。 */
const matrixOf = (tone: string | null) => (tone === null ? null : toneMatrix(findTone(tone)).map((v) => v.toFixed(4)).join(" "));

/** 指定キャラクターの立ち絵に現在適用されている feColorMatrix の行列文字列を取得する（未適用時は null）。 */
const spriteMatrix = (p: Page, who: string) =>
  p.evaluate(`(() => {
    const el = document.querySelector('.sprite[data-who="${who}"]');
    const f = el && el.style.getPropertyValue("--tone-filter");
    const id = f && /#([^)]+)/.exec(f)?.[1];
    return id ? document.getElementById(id).querySelector("feColorMatrix").getAttribute("values") : null;
  })()`) as Promise<string | null>;

/** スクリーンショットからステージ座標 (x, y) の RGB ピクセル値を取得する。 */
async function rgbAt(p: Page, x: number, y: number): Promise<number[]> {
  const png = await p.screenshot({ clip: { x, y, width: 1, height: 1 } });
  return p.evaluate(`(async () => {
    const img = new Image();
    img.src = "data:image/png;base64,${png.toString("base64")}";
    await img.decode();
    const c = document.createElement("canvas");
    c.width = c.height = 1;
    const g = c.getContext("2d");
    g.drawImage(img, 0, 0);
    return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3);
  })()`) as Promise<number[]>;
}

const text = (p: Page) => p.evaluate(`document.querySelector(".message .text")?.textContent.replace("▼", "") ?? ""`) as Promise<string>;
const waitText = async (p: Page, t: string) => {
  await p.waitForFunction(`document.querySelector(".message .text")?.textContent.includes(${JSON.stringify(t)})`, undefined, { timeout: 30_000 });
  // 背景と色調のフェード遷移完了を待つ
  await p.waitForTimeout(700);
};
/** 次のページへ進める（現在ページの文字送りは waitText 時点で完了済み）。 */
const advance = (p: Page) => p.evaluate("window.__liminalia.host.advance()");

describe.skipIf(!e2e)("背景の色調（ブラウザ）", { timeout: 300_000 }, () => {
  let project: TestProject;
  let looks: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    list = await browsers();
    project = await startProject({
      scenario: { a: SCENARIO },
      config: { entry: "a", ui: { backgroundTones: BACKGROUND_TONES } },
      files: { "assets/characters/yui.png": BODY },
      before: (dir) => writeFileSync(join(dir, "cast.json"), JSON.stringify(cast)),
    });
    // 目視確認用のサンプル立ち絵・背景プロジェクト
    looks = await startProject({
      scenario: { a: "@window show\n@bg hill_morning.webp\n@chara アカリ normal at=left\n@chara ソウ normal at=right\n朝の丘。\n@bg hill_night.webp time=400ms\n夜の丘。\n@bg hill_dusk.webp time=400ms\n夕方の丘。\n@tone plain who=ソウ\n一人だけ掛けない。\n" },
      config: { entry: "a", ui: { backgroundTones: BACKGROUND_TONES } },
    });
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
    await looks?.close();
  });

  it("背景が出ている間は立ち絵に掛け、別の背景で外す。@tone が先で、none で背景の色調に戻る", async () => {
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await p.goto(`${project.url}?autostart=1&start=a`);
      for (const [i, [t, tone]] of PAGES.entries()) {
        if (i > 0) await advance(p);
        await waitText(p, t);
        expect(await spriteMatrix(p, "ユイ"), `${name} ${t}`).toBe(matrixOf(tone));
        // 実描画ピクセルでも色調なし時は赤色のまま、night 色調時は暗く変化していることを確認する
        const [r, g, b] = await rgbAt(p, 150, 200);
        if (tone === null) expect(r! > 180 && g! < 60 && b! < 60, `${name} ${t} ${r},${g},${b}`).toBe(true);
        if (tone === "night") expect(r! < 140, `${name} ${t} ${r},${g},${b}`).toBe(true);
        if (tone === "mono") expect(Math.abs(r! - g!) < 24 && Math.abs(g! - b!) < 24, `${name} ${t} ${r},${g},${b}`).toBe(true);
      }
      await p.close();
    }
  });

  it("セーブとロード、一ページ戻る、ログから読み直すで、その時の色調に戻る", async () => {
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await p.goto(`${project.url}?autostart=1&start=a`);
      await waitText(p, "朝。");
      await advance(p);
      await waitText(p, "夜。");
      const saved = await p.evaluate("JSON.stringify(window.__liminalia.system.runtime.save())");
      await advance(p);
      await waitText(p, "白黒の背景。");
      await advance(p);
      await waitText(p, "朝に戻る。");
      expect(await spriteMatrix(p, "ユイ"), `${name} 朝に戻る`).toBeNull();
      // 1 ページロールバックして色調付き背景のページへ戻る
      await p.evaluate(`void window.__liminalia.system.perform("rollback")`);
      await p.waitForTimeout(600);
      expect([await text(p), await spriteMatrix(p, "ユイ")], `${name} 戻る`).toEqual(["白黒の背景。", matrixOf("mono")]);
      // ロールフォワードで色調なし背景のページへ進め直す
      await p.evaluate(`void window.__liminalia.system.perform("rollforward")`);
      await p.waitForTimeout(600);
      expect([await text(p), await spriteMatrix(p, "ユイ")], `${name} 進め直す`).toEqual(["朝に戻る。", null]);
      // バックログから「夜。」のページへジャンプする
      const index = (await p.evaluate(`window.__liminalia.system.backlog.findIndex((e) => e.parts.map((x) => x.text ?? "").join("").includes("夜。"))`)) as number;
      expect(index, name).toBeGreaterThanOrEqual(0);
      await p.evaluate(`void window.__liminalia.system.jumpToBacklog(${index})`);
      // バックログジャンプの確認ダイアログで「はい」を選択する
      await p.click(".lm-dialog .lm-primary");
      await waitText(p, "夜。");
      expect(await spriteMatrix(p, "ユイ"), `${name} ログから`).toBe(matrixOf("night"));
      // 先へ進めて色調を解除したあと、セーブしておいた状態をロードして色調が復元されることを確認する
      await advance(p);
      await waitText(p, "白黒の背景。");
      await advance(p);
      await waitText(p, "朝に戻る。");
      expect(await spriteMatrix(p, "ユイ"), `${name} ロードの前`).toBeNull();
      await p.evaluate(`window.__liminalia.system.loadSave(JSON.parse(${JSON.stringify(saved)}))`);
      await waitText(p, "夜。");
      expect(await spriteMatrix(p, "ユイ"), `${name} ロード`).toBe(matrixOf("night"));
      await p.close();
    }
  });

  it("ひな形の人物と背景で撮る（目で見る）", async () => {
    if (!OUT) return;
    for (const { name, browser } of list) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await p.goto(`${looks.url}?autostart=1&start=a`);
      for (const [i, [t, file]] of ([["朝の丘。", "morning"], ["夜の丘。", "night"], ["夕方の丘。", "dusk"], ["一人だけ掛けない。", "plain"]] as const).entries()) {
        if (i > 0) await advance(p);
        await waitText(p, t);
        await p.screenshot({ path: `${OUT}/background-tone-${file}-${name}.png` });
      }
      await p.close();
    }
    expect(readFileSync(`${OUT}/background-tone-night-${list[0]!.name}.png`).length).toBeGreaterThan(0);
  });
});
