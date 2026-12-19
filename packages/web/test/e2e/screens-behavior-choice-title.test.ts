import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { browsers, e2e, startProject, type TestProject } from "./harness.ts";
import { dialogOf, focusedIs, focusedLabel, open, pad, screenNow, waitFocus, waitMode, waitScreen, waitText } from "./screens-behavior-shared.ts";

/**
 * 標準画面のアクセシビリティ・入力挙動（選択肢およびタイトル画面、縦長レイアウト含む）の回帰テスト。
 * 内部 DOM 構造に依存せず、ARIA ロール／ラベルによる操作と公開 CSS クラス契約（screen-catalog.ts の parts / classes）に基づいて検証する
 * （制限時間停止は choice-timer、既読判定詳細は read-marks、顔回避配置は choice-place、読み上げ全般は accessibility で個別に検証）。
 */

const LONG_OPTION = "とても長い選択肢の文で、舞台の幅に収まらないほど長く続けて、折り返して二行か三行になることを確かめるための文";

const CHOICE = `@window show
選ぶ前。
@choice
- 一つ目 -> #one
- 鍵の要る二つ目 -> #two locked=true
- 三つ目 -> #three
- ${LONG_OPTION} -> #four
@end
# one
一つ目を選んだ。
@stop
# two
二つ目を選んだ。
@stop
# three
三つ目を選んだ。
@stop
# four
四つ目を選んだ。
@stop
`;

const TIMED = `@window show
選ぶ前。
@choice timeout=60s default=0
- 待つ -> #wait
- 行く -> #go
@end
# wait
待った。
@stop
# go
行った。
@stop
`;

/** 遷移先を読了済みの選択肢に既読クラス（is-read）が付与されることを検証するシナリオ。 */
const READ = `@window show
# top
選ぶ前。
@choice
- 甲 -> #a
- 乙 -> #b
@end
# a
甲を読んだ。
@jump #top
# b
乙を読んだ。
@stop
`;

/** ARIA ロール（button）と表示名から選択肢ボタンを取得する。 */
const option = (p: Page, label: string) => p.getByRole("button", { name: label, exact: true });
const toChoice = async (p: Page) => {
  await waitText(p, "選ぶ前");
  await p.evaluate(() => window.__liminalia!.host.advance());
  await p.waitForFunction(() => window.__liminalia!.system.status!.choosing && !!document.querySelector(".choices button"), undefined, { timeout: 15_000 });
};

describe.skipIf(!e2e)("標準の画面の今の動き: 選択肢、タイトル、縦長（ブラウザ）", { timeout: 300_000 }, () => {
  let project: TestProject;
  let noNumbers: TestProject;
  let title: TestProject;
  let portrait: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    list = await browsers();
    const scenario = { c: CHOICE, timed: TIMED, read: READ };
    project = await startProject({ scenario, config: { entry: "c" } });
    noNumbers = await startProject({ scenario, config: { entry: "c", ui: { input: { numberKeys: false } } } });
    title = await startProject({ scenario: { c: CHOICE }, config: { entry: "c", title: "中立の題", ui: { help: { title: true } } } });
    portrait = await startProject({ scenario: { c: CHOICE }, config: { entry: "c", title: "中立の題", screen: { width: 720, height: 1280 } } });
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    for (const t of [project, noNumbers, title, portrait]) await t?.close();
  });

  it("選択肢: 最初の押せるものを選び、押せないものは無効で読み上げに入れない。矢印とパッドの十字キーで押せるものだけを動き、Enter とパッドの A で選ぶ", async () => {
    for (const { name, browser } of list) {
      const p = await open(browser, project.url, { start: "c", speech: true });
      await p.evaluate(() => window.__liminalia!.system.updateSettings!({ selfVoicing: true }));
      await toChoice(p);
      expect(await p.locator(".choices > button").allTextContents(), name).toEqual(["一つ目", "鍵の要る二つ目", "三つ目", LONG_OPTION]);
      expect(await option(p, "鍵の要る二つ目").isDisabled(), name).toBe(true);
      expect(await option(p, "鍵の要る二つ目").evaluate((b) => b.classList.contains("is-locked")), name).toBe(true);
      expect(await p.locator(".choices .is-locked").count(), name).toBe(1);
      await waitFocus(p, ".choices");
      expect(await focusedLabel(p), name).toBe("一つ目");
      // スクリーンリーダー領域および音声読み上げには選択可能な選択肢のみが出力される（無効な選択肢は除外）
      await p.waitForFunction(() => document.querySelector(".lm-sr-only")?.textContent?.startsWith("選択肢:"));
      expect(await p.evaluate(() => document.querySelector(".lm-sr-only")!.textContent), name).toBe(`選択肢: 一つ目、三つ目、${LONG_OPTION}`);
      expect(await p.evaluate(() => (window as unknown as { __said: string[] }).__said.at(-1)), name).toBe(`選択肢。一つ目。三つ目。${LONG_OPTION}`);
      // 自動録画向けの選択候補 API（offered）では無効な選択肢の位置が null になる
      const offered = (await p.evaluate(() => window.__liminalia!.host.offered())) as { options: (string | null)[] } | null;
      expect(offered?.options, name).toEqual(["一つ目", null, "三つ目", LONG_OPTION]);
      // 長文の選択肢テキストは複数行に折り返され、ステージ横幅からはみ出さない
      const short = (await option(p, "一つ目").boundingBox())!;
      const fit = await option(p, LONG_OPTION).evaluate((b, shortHeight) => {
        const r = b.getBoundingClientRect();
        const s = document.querySelector(".stage")!.getBoundingClientRect();
        return { inside: r.left >= s.left - 1 && r.right <= s.right + 1, wrapped: r.height > shortHeight * 1.3 };
      }, short.height);
      expect(fit, name).toEqual({ inside: true, wrapped: true });
      // 上下矢印キーでのフォーカス移動では無効な選択肢をスキップし、上下端では循環せず停止する
      await p.keyboard.press("ArrowDown");
      expect(await focusedLabel(p), name).toBe("三つ目");
      await p.keyboard.press("ArrowDown");
      expect(await focusedLabel(p), name).toBe(LONG_OPTION);
      await p.keyboard.press("ArrowDown");
      expect(await focusedLabel(p), name).toBe(LONG_OPTION);
      await p.keyboard.press("ArrowUp");
      expect(await focusedLabel(p), name).toBe("三つ目");
      // ゲームパッドの十字キー上下でも同様に移動する
      await pad(p, "up");
      expect(await focusedLabel(p), name).toBe("一つ目");
      await pad(p, "down");
      expect(await focusedLabel(p), name).toBe("三つ目");
      // キー操作でフォーカス移動した際、現在選択中の選択肢テキストが読み上げられる
      await p.keyboard.press("ArrowDown");
      await p.keyboard.press("ArrowUp");
      expect(await p.evaluate(() => (window as unknown as { __said: string[] }).__said.at(-1)), name).toBe("三つ目");
      // Enter キーでフォーカス中の選択肢を決定する
      await p.keyboard.press("Enter");
      await waitText(p, "三つ目を選んだ");
      expect(await p.locator(".choices button").count(), name).toBe(0);
      await p.close();

      // ゲームパッドの A ボタンでフォーカス中の選択肢を決定する
      const q = await open(browser, project.url, { start: "c" });
      await toChoice(q);
      await waitFocus(q, ".choices");
      await pad(q, "a");
      await waitText(q, "一つ目を選んだ");
      await q.close();
    }
  });

  it("選択肢: 数字のキーは押せるものを上から数えて選ぶ（押せないものは数えない）。ui.input.numberKeys が false なら選ばない", async () => {
    for (const { name, browser } of list) {
      const p = await open(browser, project.url, { start: "c" });
      await toChoice(p);
      // 数字キー選択は有効な選択肢のみの連番（1: 一つ目, 2: 三つ目, 3: 長文）に対応し、範囲外の 9 キーでは反応しない
      await p.keyboard.press("9");
      expect(await p.locator(".choices button").count(), name).toBe(4);
      await p.keyboard.press("2");
      await waitText(p, "三つ目を選んだ");
      await p.close();

      const q = await open(browser, noNumbers.url, { start: "c" });
      await toChoice(q);
      await q.keyboard.press("1");
      expect([await q.locator(".choices button").count(), (await screenNow(q)).screen], name).toEqual([4, null]);
      await q.close();
    }
  });

  it("選択肢: 出している間、Esc と右クリックとパッドの START・B はメニュー、B キーとパッドの Y は履歴を開き、閉じたら選択肢へフォーカスを戻す", async () => {
    for (const { name, browser } of list) {
      const p = await open(browser, project.url, { start: "c" });
      await toChoice(p);
      await waitFocus(p, ".choices");
      await p.keyboard.press("ArrowDown");
      expect(await focusedLabel(p), name).toBe("三つ目");
      await p.keyboard.press("Escape");
      await waitScreen(p, "menu");
      await p.keyboard.press("Escape");
      await waitScreen(p, null);
      expect(await focusedLabel(p), name).toBe("三つ目");
      await p.keyboard.press("b");
      await waitScreen(p, "backlog");
      await p.keyboard.press("Escape");
      await waitScreen(p, null);
      expect(await focusedLabel(p), name).toBe("三つ目");
      await p.mouse.click(30, 30, { button: "right" });
      await waitScreen(p, "menu");
      await p.mouse.click(30, 30, { button: "right" });
      await waitScreen(p, null);
      // ゲームパッド操作でも操作説明の記載どおり、選択肢表示中にシステムメニュー（START / B）やバックログ（Y）を開閉でき、
      // 同じボタンで閉じた後は選択肢にフォーカスが戻る（右クリック後は一度フォーカスを当て直してから検証）
      await option(p, "三つ目").focus();
      for (const [b, screen] of [["start", "menu"], ["b", "menu"], ["y", "backlog"]] as const) {
        await pad(p, b);
        await waitScreen(p, screen);
        await pad(p, b);
        await waitScreen(p, null);
        expect(await focusedLabel(p), `${name} ${b}`).toBe("三つ目");
      }
      expect(await p.locator(".choices button").count(), name).toBe(4);
      await p.close();
    }
  });

  it("選択肢: 制限時間のバーは progressbar で、選んだ先を読んだことのあるものには既読の印", async () => {
    for (const { name, browser } of list) {
      const p = await open(browser, project.url, { start: "timed" });
      await toChoice(p);
      expect(await p.locator(".choices .choice-timer").count(), name).toBe(1);
      expect(await p.locator(".choices").getByRole("progressbar").count(), name).toBe(1);
      await option(p, "行く").click();
      await waitText(p, "行った");
      expect(await p.locator(".choices .choice-timer").count(), name).toBe(0);
      await p.close();

      const q = await open(browser, project.url, { start: "read" });
      await toChoice(q);
      expect(await q.locator(".choices > button.is-read").count(), name).toBe(0);
      await option(q, "甲").click();
      await waitText(q, "甲を読んだ");
      // 既読ルートから同じ選択肢へループして戻ると、通過済みの「甲」のみに is-read が付く
      await q.evaluate(() => window.__liminalia!.host.advance());
      await toChoice(q);
      expect([await option(q, "甲").evaluate((b) => b.classList.contains("is-read")), await option(q, "乙").evaluate((b) => b.classList.contains("is-read"))], name).toEqual([true, false]);
      await q.close();
    }
  });

  it("タイトル: 題を見出しにしてボタンを並べる。開いたときはどこも選ばず、矢印とパッドの十字キーで押せるボタンを選び、Enter とパッドの A で押す。開いた画面を閉じたら押したボタンへ戻る", async () => {
    for (const { name, browser } of list) {
      const p = await open(browser, title.url);
      for (const cls of [".lm-title", ".lm-title-name", ".lm-title-menu", ".lm-title-button"]) expect(await p.locator(cls).count(), `${name} ${cls}`).toBeGreaterThan(0);
      expect(await p.getByRole("heading", { name: "中立の題" }).count(), name).toBe(1);
      expect(await p.locator(".lm-title-button").allTextContents(), name).toEqual(["はじめから", "つづきから", "コンフィグ", "操作説明"]);
      expect(await p.getByRole("button", { name: "つづきから" }).isDisabled(), name).toBe(true);
      expect(await p.evaluate(() => document.activeElement === document.body), name).toBe(true);
      // タイトル画面ではゲーム本編用のショートカットキー（Esc, B, S, Enter）やパッド操作、右クリックメニューは無効となる
      for (const k of ["Escape", "b", "s", "Enter"]) await p.keyboard.press(k);
      for (const b of ["start", "y", "b", "a"]) await pad(p, b);
      await p.mouse.click(640, 360, { button: "right" });
      expect(await screenNow(p), name).toEqual({ mode: "title", screen: null });
      // 矢印キー操作時は無効化されている「つづきから」をスキップしてフォーカスが移動する
      await p.keyboard.press("ArrowDown");
      expect(await focusedLabel(p), name).toBe("はじめから");
      await p.keyboard.press("ArrowDown");
      expect(await focusedLabel(p), name).toBe("コンフィグ");
      // Enter キーでコンフィグを開き、Esc で閉じると元の「コンフィグ」ボタンにフォーカスが復帰する
      await p.keyboard.press("Enter");
      await waitScreen(p, "config");
      expect((await dialogOf(p, "config"))?.label, name).toBe("コンフィグ");
      await p.keyboard.press("Escape");
      await waitScreen(p, null);
      expect(await focusedLabel(p), name).toBe("コンフィグ");
      // ゲームパッド: 十字キー下で「操作説明」へ移動し、A で開き、B で閉じて「操作説明」へフォーカスが戻る
      await pad(p, "down");
      expect(await focusedLabel(p), name).toBe("操作説明");
      await pad(p, "a");
      await waitScreen(p, "help");
      await pad(p, "b");
      await waitScreen(p, null);
      expect(await focusedLabel(p), name).toBe("操作説明");
      // 十字キー上で「はじめから」へ戻り、A ボタンでゲームを開始する
      await pad(p, "up");
      await pad(p, "up");
      expect(await focusedLabel(p), name).toBe("はじめから");
      await pad(p, "a");
      await waitMode(p, "game");
      await waitText(p, "選ぶ前");
      expect(await p.locator(".lm-title").count(), name).toBe(0);
      await p.close();
    }
  });

  it("縦長の画面: 選択肢、メニュー、セーブ、確認が舞台に収まり、キーとパッドで同じに動く", async () => {
    for (const { name, browser } of list) {
      const p = await open(browser, portrait.url, { start: "c", viewport: { width: 540, height: 960 } });
      expect(await p.evaluate(() => document.querySelector(".stage")!.classList.contains("lm-portrait")), name).toBe(true);
      const inStage = (sel: string) =>
        p.evaluate((s) => {
          const st = document.querySelector(".stage")!.getBoundingClientRect();
          return [...document.querySelectorAll(s)].every((e) => {
            const r = e.getBoundingClientRect();
            return r.width === 0 || (r.left >= st.left - 1 && r.right <= st.right + 1 && r.top >= st.top - 1 && r.bottom <= st.bottom + 1);
          });
        }, sel) as Promise<boolean>;
      await toChoice(p);
      expect(await inStage(".choices > button"), name).toBe(true);
      await waitFocus(p, ".choices");
      await p.keyboard.press("ArrowDown");
      expect(await focusedLabel(p), name).toBe("三つ目");
      // 縦長画面でのシステムメニュー: 先頭の「ゲームに戻る」に初期フォーカスした状態で開く
      await p.keyboard.press("Escape");
      await waitScreen(p, "menu");
      await waitFocus(p, "[data-lm-screen=menu]");
      expect(await focusedLabel(p), name).toBe("ゲームに戻る");
      expect(await inStage(".lm-menu-panel .lm-button"), name).toBe(true);
      await p.locator(".lm-menu-list button", { hasText: /^セーブ$/ }).click();
      await waitScreen(p, "save");
      expect(await inStage(".lm-slot"), name).toBe(true);
      await p.locator(".lm-slot", { hasText: "No.01" }).click();
      await p.waitForFunction(() => window.__liminalia!.system.slot!(0).empty === false);
      await p.locator(".lm-slot", { hasText: "No.01" }).click();
      await waitScreen(p, "confirm");
      expect(await inStage(".lm-dialog"), name).toBe(true);
      await waitFocus(p, ".lm-dialog-buttons");
      expect(await focusedLabel(p), name).toBe("はい");
      await pad(p, "b");
      await waitScreen(p, "save");
      await pad(p, "b");
      await waitScreen(p, null);
      expect(await focusedIs(p, ".choices"), name).toBe(true);
      await p.close();
    }
  });
});
