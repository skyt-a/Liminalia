/**
 * Studio ガイド「AI に任せる」（guide/13-ai.md）およびトップページ用の AI 連携スクリーンショット（s-ai-*, home-ai-*）を撮影するスクリプト。
 * チュートリアル完成版プロジェクトを開き、ACP 対応のモックエージェント（shots/fake-agent.mjs）を 2 つ登録した状態で、
 * 左ペインの AI ドック、タスク変更案のレビュー画面、インライン相談の回答表示を撮影する。
 * トップページ用の画像（home-ai-*）は AI ドックを閉じてシナリオエディタ領域のみを切り抜く。
 * ローカル環境にインストール済みの実エージェントが検出されないよう、空ディレクトリを LIMINALIA_AGENT_PATH に指定する。
 *
 *   npx tsx site/scripts/shots-ai.ts [--lang en]
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { baseProject } from "./shots/howto.ts";
import { Studio, stuckShot } from "./shots/lib.ts";
import type { Lang } from "./shots/story.ts";

const args = process.argv.slice(2);
const LANG: Lang = args.includes("--lang") && args[args.indexOf("--lang") + 1] === "en" ? "en" : "ja";
const EN = LANG === "en";
const PORT = EN ? 5971 : 5970;

const dir = baseProject(LANG);
const work = mkdtempSync(join(tmpdir(), "liminalia-shots-ai-"));
const emptyBin = join(work, "bin");
mkdirSync(emptyBin);
const fake = join(import.meta.dirname, "shots/fake-agent.mjs");
// ユーザー定義のカスタムエージェント設定は Studio データディレクトリの親にある agents.json から読み込まれる（packages/studio/src/server/agents.ts）
writeFileSync(
  join(work, "agents.json"),
  JSON.stringify({
    agents: [
      { id: "local:gemini", name: "Gemini CLI", protocol: "acp", command: process.execPath, args: [fake, LANG] },
      { id: "local:qwen", name: "Qwen Code", protocol: "acp", command: process.execPath, args: [fake, LANG] },
    ],
  }),
);
process.env.LIMINALIA_AGENT_STORE = join(work, "store");
process.env.LIMINALIA_AGENT_PATH = emptyBin;

/** シナリオファイル内で指定文字列から始まる行の行番号（1 始まり）を返す。 */
const lines = readFileSync(join(dir, "scenario/start.lim"), "utf8").split("\n");
const lineOf = (head: string): number => {
  const at = lines.findIndex((l) => l.startsWith(head));
  if (at < 0) throw new Error(`台本に「${head}」で始まる行がありません`);
  return at + 1;
};
// 選択対象にする栞の連続する 2 台詞（自己紹介と本を勧める台詞）
const FROM = lineOf(EN ? `Shiori "I'm Shiori.` : "栞「わたしは栞。");
const TO = lineOf(EN ? `Shiori "Would you like` : "栞「よかったら");

const s = await Studio.launch(dir, PORT, LANG);
const page = s.page;
const t = (ja: string, key?: string) => s.t(ja, key);
/** ブラウザ内の CodeMirror EditorView から行選択操作に必要な最小限の型。 */
interface View {
  state: { doc: { line(n: number): { from: number; to: number } } };
  dispatch(spec: { selection: { anchor: number; head?: number }; scrollIntoView?: boolean }): void;
  focus(): void;
}
try {
  await s.open();
  await page.waitForSelector(".cm-content", { state: "attached" });
  await page.waitForTimeout(1500);

  /** エージェント選択ポップオーバーを開き、指定した id のエージェントのみを選択状態にする。 */
  const pickAgent = async (scope: string, id: string) => {
    await page.locator(`${scope} .agents-agent-chip`).first().click();
    for (const other of ["local:gemini", "local:qwen"]) {
      const cb = page.locator(`.agent-row[data-agent="${other}"] .agents-cb`).first();
      if ((await cb.isChecked()) !== (other === id)) await cb.click();
    }
    await page.keyboard.press("Escape");
  };
  /** シナリオエディタ上で栞の 2 台詞（FROM 行の先頭から TO 行の末尾まで）を選択状態にする。 */
  const selectLines = async () => {
    await page.evaluate(
      ([from, to]) => {
        const ed = (window as unknown as { __liminaliaStudioApp: { debug: { editor: { view?: View } & View } } }).__liminaliaStudioApp.debug.editor;
        const view = ed.view ?? ed;
        view.dispatch({ selection: { anchor: view.state.doc.line(from).from, head: view.state.doc.line(to).to }, scrollIntoView: true });
        view.focus();
      },
      [FROM, TO] as const,
    );
    await page.waitForTimeout(400);
  };
  const rest = async () => {
    await page.mouse.move(1000, 880);
    await page.waitForTimeout(600);
  };
  const dock = ".ai-dock";

  // 1. 対象行を選択して左側の AI ペインを開き、相談プロンプトを入力した状態を撮影する（送信前）
  await selectLines();
  await s.ai(true);
  await page.locator(`${dock} .agents-prompt`).waitFor({ timeout: 10_000 });
  await pickAgent(dock, "local:gemini");
  await page.locator(`${dock} .agents-kind button`, { hasText: t("相談", "agents.consulting.kindConsult") }).first().click();
  await page.locator(`${dock} .agents-prompt`).fill(EN ? "Suggest one more line for Shiori." : "栞のひと言を、もう一つだけ。");
  await rest();
  await s.shot("s-ai-pane", { full: true });

  // 2. タスク依頼を実行し、AI ペインの承認カード・エディタ上のインライン差分・上部のレビューバーが揃った状態を撮影する
  await page.locator(`${dock} .agents-kind button`, { hasText: t("依頼", "agents.consulting.kindTask") }).first().click();
  await pickAgent(dock, "local:qwen");
  await page.locator(`${dock} .agents-prompt`).fill(EN ? "Make the opening a rainy afternoon." : "冒頭を、雨の日の放課後にして。");
  await page.locator(`${dock} .agents-send`).click();
  // ファイル書き込みの承認を許可する（モックエージェントは書き込み前に権限確認を要求する）
  const allow = page.locator(".agent-approval button.primary, .agents-rc-allow").first();
  const bar = page.locator(".review-bar").first();
  for (let i = 0; i < 120 && !(await bar.isVisible()); i++) {
    if (await allow.isVisible()) await allow.click();
    await page.waitForTimeout(500);
  }
  await bar.waitFor({ timeout: 5_000 });
  await page.waitForTimeout(1500);
  // エディタのテキスト選択を解除し、最初の変更箇所へスクロールさせる
  await page.keyboard.press("Escape");
  await page.locator(".review-bar-next").click();
  await page.waitForTimeout(300);
  await page.locator(".review-bar-prev").click();
  await rest();
  await s.shot("s-ai-review", { full: true });
  // トップページ用（home-ai-review）: AI ペインを閉じてエディタを広げ、レビューバーから変更箇所の 2 行下までを切り抜く。
  // 行の途中で見切れないよう、変更箇所の 2 行上（@bgm 行）の上端をレビューバー直下に揃えてスクロールする
  await s.ai(false);
  {
    const bar = (await page.locator(".review-bar").boundingBox())!;
    await s.row("@bgm quiet_night").evaluate((el, top) => {
      let box: HTMLElement | null = el.parentElement;
      while (box && box.scrollHeight <= box.clientHeight) box = box.parentElement;
      if (box) box.scrollTop += el.getBoundingClientRect().top - top;
    }, bar.y + bar.height);
    await page.waitForTimeout(500);
    const end = await s.row("@se chime.wav").evaluate((el) => (el.nextElementSibling ?? el).getBoundingClientRect().bottom);
    await s.shot("home-ai-review", { clip: { x: bar.x, y: bar.y, width: bar.width, height: Math.min(900, end) - bar.y } });
  }
  await page.locator(".review-bar-close").click();
  await page.waitForTimeout(600);

  // 3. 対象行を選択して ⌘⌥A（AI に相談）を押し、選択行の直下に開くインライン入力と「続きを提案」の回答カードを撮影する
  await selectLines();
  await page.keyboard.press("Meta+Alt+KeyA");
  await page.locator(".blk-ask").first().waitFor({ timeout: 10_000 });
  await pickAgent(".blk-ask", "local:gemini");
  await page.locator(".blk-ask .agents-op", { hasText: t("続きを提案") }).click();
  const answer = page.locator('.cm-draft-hunk[data-hunk^="consult:"]').first();
  await answer.waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1200);
  await answer.evaluate((el) => el.scrollIntoView({ block: "center" }));
  // 画面下部の完了トースト（.notice）が消えるのを待ってから撮影する
  await page.locator(".notice").first().waitFor({ state: "hidden", timeout: 20_000 }).catch(() => {});
  await rest();
  // トップページ用（home-ai-ask）: 選択行の 1 行上からインライン回答カードの下端までエディタ領域を切り抜く
  {
    const editor = (await page.locator(".cm-editor").first().boundingBox())!;
    const top = await s.row(EN ? `Shiori "I'm Shiori.` : "栞「わたしは栞。").evaluate((el) => (el.previousElementSibling ?? el).getBoundingClientRect().top);
    const hunk = (await answer.boundingBox())!;
    await s.shot("home-ai-consult", { clip: { x: editor.x, y: top, width: editor.width, height: hunk.y + hunk.height + 1 - top } });
  }
  await s.ai(true);
  await answer.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await rest();
  await s.shot("s-ai-consult", { full: true });
} catch (e) {
  await stuckShot(s, `ai-${LANG}`);
  throw e;
} finally {
  await s.close();
}
