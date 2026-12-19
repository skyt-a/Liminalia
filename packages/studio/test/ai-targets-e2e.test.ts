import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Locator, Page } from "playwright-core";
import { fakeAcp, openAiSide, openAiTab, pickAgents, send, setKind, startStudio, waitStatus, type StudioRun } from "./ai-e2e.ts";

/**
 * 複数固定ターゲット指定（docs/design/ai-mode.md 第7章）のブラウザ E2E テスト。
 * コンポーザー上で行範囲・シーン・キャラクター・アセットを実線の固定ターゲットチップとして複数追加して送信し、
 * タスク履歴の targets 記録順、会話ヘッダーのチップ表示、追加依頼時のターゲット非自動追従、複数行範囲指定時のクイック操作制限を検証する。
 */
type Target = { kind: string; file?: string; line?: number; to?: number; label?: string; id?: string; path?: string; text?: string };
type Record = { id: string; prompt: string; status: string; target?: { file: string; line?: number; label?: string }; targets?: Target[]; events: { type: string; text?: string; targets?: Target[] }[]; consult?: { source?: unknown; result?: { kind: string; lim: string } } };

describe.skipIf(!process.env.LIMINALIA_E2E_BROWSER)("複数の固定した対象（ブラウザ）", { timeout: 240_000 }, () => {
  let run: StudioRun;
  beforeAll(async () => {
    run = await startStudio({ tag: "ai-targets-e2e", agents: [fakeAcp("alpha", "Alpha", "fake-acp.mjs"), fakeAcp("consult", "Consult", "fake-acp-consult.mjs")] });
  }, 120_000);
  afterAll(async () => {
    await run?.close();
  });

  const records = async () => ((await (await run.get("agents")).json()) as { tasks: Record[] }).tasks;
  const tags = (cmp: Locator) => cmp.locator(".agents-cmp-chips .agents-tgt").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.target ?? ""));
  /** 「@ 対象を追加」ポップオーバーから data-mention が前方一致する候補を1つ選択して追加する。 */
  const addTarget = async (page: Page, cmp: Locator, mention: string) => {
    await cmp.locator(".agents-mention-chip").click();
    const pop = page.locator(".agents-mention-pop");
    await pop.waitFor();
    await pop.locator(`.agents-pop-item[data-mention^="${mention}"]`).first().click();
    await pop.waitFor({ state: "detached" });
  };

  it("行、シーン、キャラクター、素材を固定して依頼を送信すると、記録に対象の並びが残り、会話の見出しに札が並ぶ。追加で依頼にも対象を渡せる", async () => {
    const { page, errors } = await run.open();
    try {
      const mid = await openAiTab(page);
      const cmp = mid.locator(".agents-new-request .agents-cmp");
      await cmp.locator(".agents-prompt").waitFor();
      await setKind(mid, "task");
      await pickAgents(mid, ["local:alpha"]);
      // 初期状態では現在のカーソル選択を追従する破線チップ（live）が1つ表示され、クリックすると実線の固定チップ（fixed）に変わり破線チップは消える
      expect(await tags(cmp)).toEqual(["live"]);
      await cmp.locator('.agents-tgt[data-target="live"] .agents-tgt-body').click();
      await cmp.locator('.agents-tgt[data-target="fixed"]').waitFor();
      expect(await tags(cmp)).toEqual(["fixed"]);
      // 「@ 対象を追加」からシーン・キャラクター・アセットを順に追加すると、追加順にチップが並ぶ
      await addTarget(page, cmp, "#night");
      await addTarget(page, cmp, "アカリ");
      await addTarget(page, cmp, "backgrounds/");
      expect(await tags(cmp)).toEqual(["fixed", "fixed", "thing", "thing"]);
      expect(await cmp.locator('.agents-tgt[data-target="thing"]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.thing))).toEqual(["character", "asset"]);
      // 固定された行範囲チップやシーンチップをクリックすると、チップを維持したままエディタが該当位置（開始行またはラベル行）へジャンプする
      const cursorLine = () => page.evaluate(() => (window as any).__liminaliaStudioApp.debug.editor.cursorLine() as number);
      const fixedBodies = cmp.locator('.agents-tgt[data-target="fixed"] .agents-tgt-body');
      const night = readFileSync(join(run.root, "scenario/start.lim"), "utf8").split(/\r?\n/).findIndex((l) => l.trim() === "# night") + 1;
      expect(night).toBeGreaterThan(0);
      await fixedBodies.nth(1).click();
      await expect.poll(cursorLine).toBe(night);
      const from = Number(/\.lim (\d+)/.exec(await fixedBodies.nth(0).innerText())![1]);
      expect(from).not.toBe(night);
      await fixedBodies.nth(0).click();
      await expect.poll(cursorLine).toBe(from);
      expect(await page.locator(".desk.ai-wide .agents-pane.mid").count()).toBe(1);
      expect(await tags(cmp)).toEqual(["fixed", "fixed", "thing", "thing"]);
      // 同一ターゲットの重複追加は無視され、× ボタンで個別削除できることを確認する
      await addTarget(page, cmp, "#night");
      expect(await tags(cmp)).toEqual(["fixed", "fixed", "thing", "thing"]);
      await cmp.locator('.agents-tgt[data-thing="character"] .agents-tgt-x').click();
      expect(await tags(cmp)).toEqual(["fixed", "fixed", "thing"]);
      await addTarget(page, cmp, "アカリ");
      expect(await tags(cmp)).toEqual(["fixed", "fixed", "thing", "thing"]);
      // 4つの固定ターゲット付きで依頼を送信する
      const prompt = "足す: 対象を四つ渡した行。";
      await send(mid, prompt);
      await mid.locator(".agents-title", { hasText: prompt }).waitFor();
      const made = (await records()).find((t) => t.prompt.startsWith(prompt))!;
      await waitStatus(run, made.id, "ready");
      const t = (await records()).find((x) => x.id === made.id)!;
      // タスク記録の targets 配列（lines / scene / asset / character）と、後方互換用の単一 target（先頭行範囲）を検証する
      expect(t.targets!.map((x) => x.kind)).toEqual(["lines", "scene", "asset", "character"]);
      expect(t.targets![0]).toMatchObject({ file: "start" });
      expect(t.targets![0]!.text).toBeTruthy();
      expect(t.targets![1]).toMatchObject({ kind: "scene", file: "start", label: "night" });
      expect(t.targets![2]!.path).toMatch(/^backgrounds\//);
      expect(t.targets![3]).toMatchObject({ kind: "character" });
      expect(t.target).toMatchObject({ file: "start", line: t.targets![0]!.line });
      // 送信プロンプト内に選択したアセットとキャラクターの参照情報が引用添付されていることを確認する
      expect(t.prompt).toContain("対象の素材");
      expect(t.prompt).toContain("対象のキャラクター");
      // エージェントプロセス側にも targets 配列が渡されていることをモックエージェントの応答テキストで確認する
      expect(t.events.flatMap((e) => (e.type === "message" ? [e.text ?? ""] : [])).join("")).toContain("（対象: シナリオの行: scenario/start.lim");
      // スレッドヘッダーおよびユーザー発言メタ欄に4つのターゲットチップが表示されることを確認する
      await mid.locator(".agents-thread-head .agents-chips .agents-chip.on").nth(3).waitFor();
      expect(await mid.locator(".agents-thread-head .agents-chips .agents-chip.on").count()).toBe(4);
      expect(await mid.locator(".agents-thread-head .agents-chips .agents-chip-thing").count()).toBe(2);
      expect(await mid.locator(".agents-turn .agents-me-meta .agents-chip.square").count()).toBeGreaterThanOrEqual(4);
      // 送信完了後に「新しい依頼」を開くと、コンポーザーが初期状態の破線チップ（live）に戻っていることを確認する
      await page.locator(".agents-pane.list .agents-new").click();
      await cmp.locator(".agents-prompt").waitFor();
      expect(await tags(cmp)).toEqual(["live"]);

      // 既存スレッドへの追加依頼では現在のエディタカーソル行を自動追従せず、「@ 対象を追加」で明示指定したターゲットのみを送信する
      await page.locator(".agents-pane.list .agents-item").first().click();
      const follow = mid.locator('.agents-cmp[data-kind="follow-up"]');
      await follow.locator(".agents-prompt").waitFor();
      expect(await tags(follow)).toEqual([]);
      await addTarget(page, follow, "#night");
      expect(await tags(follow)).toEqual(["fixed"]);
      await follow.locator(".agents-prompt").fill("足す: 追加で頼んだ行。");
      await follow.locator(".agents-send").click();
      await expect
        .poll(async () => (await records()).find((x) => x.id === made.id)!.events.filter((e) => e.type === "status" && e.text?.startsWith("続けて頼みました: ")).length, { timeout: 30_000 })
        .toBe(1);
      await waitStatus(run, made.id, "ready");
      const after = (await records()).find((x) => x.id === made.id)!;
      const asked = after.events.find((e) => e.type === "status" && e.text?.startsWith("続けて頼みました: "))!;
      expect(asked.text).toBe("続けて頼みました: 足す: 追加で頼んだ行。");
      expect(asked.targets).toMatchObject([{ kind: "scene", file: "start", label: "night" }]);
      // 追加依頼の発言下にターゲットチップが表示され、送信後のコンポーザーからは固定ターゲットがクリアされることを確認する
      await mid.locator(".agents-me-follow .agents-me-meta .agents-chip").first().waitFor();
      expect(await tags(follow)).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("行の範囲が二つ以上のときはクイック操作が使えず、自由入力は依頼として二つのシーンを送る", async () => {
    const { page, errors } = await run.open();
    try {
      const mid = await openAiTab(page);
      const cmp = mid.locator(".agents-new-request .agents-cmp");
      await cmp.locator(".agents-prompt").waitFor();
      await pickAgents(mid, ["local:consult"]);
      await addTarget(page, cmp, "#night");
      await addTarget(page, cmp, "#menu");
      await cmp.locator('.agents-tgt[data-target="live"] .agents-tgt-x').click();
      expect(await tags(cmp)).toEqual(["fixed", "fixed"]);
      // 行・シーン範囲が2つ以上固定されている場合、単一範囲専用のクイック操作は送信せず案内トーストを出す
      const before = (await records()).length;
      await cmp.locator(".agents-quick").click();
      await page.locator('.agents-quick-pop .agents-pop-item[data-action="polish"]').click();
      await page.locator(".notice", { hasText: "クイック操作は、行の範囲が一つのときに使えます" }).waitFor();
      expect((await records()).length).toBe(before);
      // 自由入力の依頼であれば複数シーンを固定したまま送信できる
      const prompt = "この二つのシーンで、口調はそろっていますか";
      await send(mid, prompt);
      await mid.locator(".agents-title", { hasText: prompt }).waitFor();
      const made = (await records()).find((t) => t.prompt.startsWith(prompt))!;
      await waitStatus(run, made.id, ["ready", "failed"]);
      const t = (await records()).find((x) => x.id === made.id)!;
      expect(t.targets!.map((x) => [x.kind, x.label])).toEqual([
        ["scene", "night"],
        ["scene", "menu"],
      ]);
      expect(t.targets!.every((x) => !!x.text)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
  it("タグの行を出さない入口（行のその場の入力、⌘K のクイック操作）は、送らずに残した固定した対象を引き継がない", async () => {
    const { page, errors } = await run.open();
    try {
      // 右ペインの AI コンポーザーにキャラクターターゲットを固定したまま未送信で置いておく
      const col = await openAiSide(page);
      const cmp = col.locator(".agents-cmp").first();
      await cmp.locator(".agents-prompt").waitFor();
      await addTarget(page, cmp, "アカリ");
      expect(await tags(cmp)).toEqual(["thing", "live"]);
      const before = (await records()).length;

      // エディタの行番号右クリック「AI に相談」からインライン送信した場合、右ペイン側の固定キャラクターは混入せず選択行のみがターゲットになる
      const lines = readFileSync(join(run.root, "scenario", "start.lim"), "utf8").split("\n");
      const from = lines.findIndex((l) => l.startsWith("アカリ「着いた……っ。")) + 1;
      await page.evaluate(
        ([a, b]) => {
          type Editor = { view: { dispatch(t: unknown): void }; state: { doc: { line(n: number): { from: number; to: number } } }; gotoLine(n: number): void };
          const ed = (window as unknown as { __liminaliaStudioApp: { debug: { editor: Editor } } }).__liminaliaStudioApp.debug.editor;
          ed.gotoLine(a);
          ed.view.dispatch({ selection: { anchor: ed.state.doc.line(a).from, head: ed.state.doc.line(b).to } });
        },
        [from, from + 1] as const,
      );
      await page.locator(".cm-lineNumbers .cm-gutterElement", { hasText: new RegExp(`^${from}$`) }).click({ button: "right" });
      await page.locator(".ctx-menu").last().locator("[role=menuitem]", { hasText: "2 行を AI に相談" }).click();
      const ask = page.locator(".cm-draft-hunk.accent .blk-ask");
      await ask.waitFor();
      await pickAgents(ask, ["local:consult"]);
      await ask.locator('.agents-op[data-action="continue"]').click();
      await expect.poll(async () => (await records()).length, { timeout: 30_000 }).toBe(before + 1);
      const first = (await records())[0]!;
      expect(first.targets).toBeUndefined();
      expect(first.target).toMatchObject({ file: "start", line: from, to: from + 1 });
      expect(first.consult!.source).toMatchObject({ file: "start", from, to: from + 1 });
      await waitStatus(run, first.id, ["ready", "failed"]);

      // 再度右ペイン側にキャラクターを固定した状態で ⌘K クイック操作を実行した場合も、現在のカーソル行のみがターゲットになることを確認する
      await page.locator(".ai-dock-back").click();
      await cmp.locator(".agents-prompt").waitFor();
      await addTarget(page, cmp, "アカリ");
      expect(await tags(cmp)).toEqual(["thing", "live"]);
      await page.keyboard.press("ControlOrMeta+KeyK");
      await page.locator(".quick-input").fill("整合性チェック");
      await page.locator(".quick-list li", { hasText: "整合性チェック" }).first().click();
      await expect.poll(async () => (await records()).length, { timeout: 30_000 }).toBe(before + 2);
      const second = (await records())[0]!;
      expect(second.targets).toBeUndefined();
      expect(second.consult!.source).toBeTruthy();
      expect(second.prompt).not.toContain("対象のキャラクター");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
