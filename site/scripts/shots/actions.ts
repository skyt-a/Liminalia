/**
 * スクリーンショット撮影スクリプト用の Playwright Locator 操作ラッパー（lib.ts の Studio.launch 時に一度だけパッチ適用）。
 * - 操作対象の要素が「ゲームの設定」画面の折りたたまれたカテゴリ内にあれば、操作前に自動で展開する
 * - Studio の再描画で要素が DOM から切り離された（detached）場合に自動でリトライする
 */
import type { Locator, Page } from "playwright-core";

/**
 * 「ゲームの設定」画面のアコーディオン（.game-section）が閉じている場合に見出しボタンをクリックして開く。
 * 開いた場合は true を返し、設定画面外の要素や既に開いているカテゴリ内の要素に対しては何もしない。
 */
export async function openCategory(target: Locator): Promise<boolean> {
  const opened = await target
    .evaluate(
      (el) => {
        // カテゴリ見出しボタンや詳細 summary 自体をクリックする場合は呼び出し側の開閉操作に任せる
        if (el.closest(".game-category-button, .game-advanced > summary")) return false;
        const button = el.closest(".game-section")?.querySelector<HTMLButtonElement>(".game-category-button");
        const closed = button?.getAttribute("aria-expanded") === "false";
        if (closed) button.click();
        const advanced = el.closest<HTMLDetailsElement>(".game-advanced:not([open])");
        if (advanced) advanced.open = true;
        return closed || Boolean(advanced);
      },
      undefined,
      { timeout: 2000 },
    )
    .catch(() => false);
  if (opened) await target.page().waitForTimeout(300);
  return opened;
}

/**
 * 各撮影スクリプトで毎回カテゴリの展開手順を書かなくて済むよう、Playwright の Locator メソッドに事前展開と再試行フックを一度だけ組み込む。
 */
const OPENING = ["click", "fill", "selectOption", "press", "check", "uncheck", "hover", "focus", "scrollIntoViewIfNeeded", "setInputFiles", "pressSequentially"] as const;
let categoryPatched = false;
export function openCategoryFirst(page: Page): void {
  if (categoryPatched) return;
  categoryPatched = true;
  const proto = Object.getPrototypeOf(page.locator("body")) as Record<string, (this: Locator, ...args: unknown[]) => Promise<unknown>>;
  for (const name of OPENING) {
    const original = proto[name]!;
    proto[name] = async function (this: Locator, ...args: unknown[]) {
      await openCategory(this);
      for (let tries = 1; ; tries++) {
        try {
          return await original.apply(this, args);
        } catch (e) {
          // 直前のフィールド保存による設定再読み込み（約 0.3 秒後、並列撮影時の高負荷下ではさらに遅延）でフォーム DOM が再生成されると、
          // Playwright の scrollIntoViewIfNeeded 等は再探索せず "not attached to the DOM" で失敗する。
          // DOM 切り離しエラー時は少し待機してから最大 3 回までリトライする（site/scripts/test/detached-retry.test.ts）
          if (tries >= 3 || !String((e as Error).message).includes("not attached to the DOM")) throw e;
          console.log(`  探し直し（${name}、${tries} 回目）: ${String(this)}`);
          await this.page().waitForTimeout(500);
        }
      }
    };
  }
}

/**
 * 入力欄に値を入力して確定操作（Tab キー押下や change イベント発火）を行う。
 * 直前の保存に伴うフォーム再描画が入力〜確定の間に割り込むと入力値がリセットされることがあるため、
 * 確定後に少し待ってから実際の入力値を検証し、反映されていなければ最大 3 回まで再入力する。
 */
export async function commitValue(input: Locator, value: string, commit: () => Promise<void>): Promise<void> {
  for (let tries = 1; ; tries++) {
    await input.fill(value);
    await commit();
    await input.page().waitForTimeout(400);
    const now = await input.inputValue();
    if (now === value) return;
    if (tries >= 3) throw new Error(`${String(input)} に ${value} を入れても、${now} のままです`);
  }
}
