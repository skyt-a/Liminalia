import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Locator, type Page } from "playwright-core";
import { findChromium } from "../../cli/src/chromium.ts";
import { STUDIO_API } from "@liminalia/editor/protocol";

/**
 * AI 機能のブラウザ E2E テスト（*-e2e.test.ts、LIMINALIA_E2E_BROWSER=1 指定時のみ実行）向け共通テストハーネス。
 * デフォルトテンプレートの一時コピーにモックエージェントを登録して lim studio 開発サーバーを起動し、ヘッドレス Chromium（音声ミュート）で接続する。
 * UI 構成の仕様は docs/design/ai-mode.md（右ペイン AI ドック、「AI」ビュー、コンポーザー、シナリオ内インライン差分）に基づく。
 * - ホスト環境にインストールされた実エージェントを検出させないよう、空ディレクトリを PATH に渡してモックエージェントのみを選択可能にする
 * - lim studio はブラウザ自動起動なしのサーバーモードで立ち上げ、Playwright のヘッドレス Chromium から操作する
 */
export const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
export const LIM = resolve(import.meta.dirname, "../../cli/bin/lim.mjs");
/** モックエージェント群（ACP / Claude Code / Codex プロトコルを子プロセスとして模擬するスクリプト）のディレクトリ。 */
export const FAKE = resolve(import.meta.dirname, "../../agents/test/fixtures");

/** fixtures 配下のモック ACP エージェントスクリプトを agents.json 登録用オブジェクトに変換する。 */
export function fakeAcp(id: string, name: string, file: string, ...args: string[]): Record<string, unknown> {
  return { id: `local:${id}`, name, protocol: "acp", command: process.execPath, args: [join(FAKE, file), ...args] };
}

/** `node -e` で動作するローカル CLI エージェントを agents.json 登録用オブジェクトに変換する。 */
export function fakeCli(id: string, name: string, script: string): Record<string, unknown> {
  return { id: `local:${id}`, name, protocol: "cli", command: process.execPath, args: ["-e", script] };
}

export interface StudioRun {
  /** テスト用作業ルート（agents.json・タスクストア・プロジェクトコピーを格納する一時ディレクトリ）。 */
  work: string;
  /** 一時コピーされたテスト対象プロジェクトのルートパス。 */
  root: string;
  /** Studio 画面のベース URL。 */
  url: string;
  origin: string;
  browser: Browser;
  /** Studio のサーバー API を Studio オリジンヘッダー付きで呼び出す（path は `agents/tasks` などのサフィックス）。 */
  post(path: string, body: unknown): Promise<Response>;
  get(path: string): Promise<Response>;
  /** Studio 画面を新規ページで開く（初回ツアーは抑止済み。ページ内で発生した未捕捉エラーは errors 配列に記録される）。 */
  open(o?: { width?: number; height?: number; locale?: string; /** URL に付与するクエリ文字列（?lang=en など）。 */ query?: string; init?: () => void }): Promise<{ page: Page; errors: string[] }>;
  close(): Promise<void>;
}

/**
 * テンプレートの一時コピー上で lim studio 開発サーバーとヘッドレスブラウザを起動する。
 * agents には agents.json に書き込むモック定義配列（または作業ディレクトリを受け取るファクトリ）、before にはサーバー起動前のプロジェクト変更処理を渡せる。
 */
export async function startStudio(o: {
  tag: string;
  firstAiUse?: boolean;
  agents?: readonly Record<string, unknown>[] | ((work: string) => readonly Record<string, unknown>[]);
  before?(root: string, work: string): void;
  env?: Record<string, string>;
}): Promise<StudioRun> {
  const work = mkdtempSync(join(tmpdir(), `liminalia-${o.tag}-`));
  const root = join(work, "game");
  cpSync(TEMPLATE, root, { recursive: true });
  const emptyBin = join(work, "bin");
  mkdirSync(emptyBin);
  writeFileSync(join(work, "agents.json"), JSON.stringify({ agents: typeof o.agents === "function" ? o.agents(work) : (o.agents ?? []) }));
  // 通常のテストは利用案内を確認済みの端末で実行する。初回の動作は firstAiUse で検証する。
  if (!o.firstAiUse) writeFileSync(join(work, "studio-ai-notice-v1"), "1");
  o.before?.(root, work);
  const server: ChildProcess = spawn(process.execPath, [LIM, "studio", root, "--port", "0"], {
    stdio: ["ignore", "pipe", "ignore"],
    env: { ...process.env, LIMINALIA_AGENT_STORE: join(work, "store"), LIMINALIA_AGENT_PATH: emptyBin, ...o.env },
  });
  const url = await new Promise<string>((done, fail) => {
    let s = "";
    server.stdout!.on("data", (c: Buffer) => {
      s += c.toString();
      const m = /Studio: (\S+)/.exec(s);
      if (m) done(m[1]!);
    });
    server.on("exit", (code) => fail(new Error(`lim studio が終わりました（${code}）`)));
  });
  const origin = new URL(url).origin;
  let browser: Browser;
  try {
    browser = await chromium.launch({ executablePath: findChromium()!, args: ["--mute-audio"] });
  } catch (e) {
    server.kill();
    rmSync(work, { recursive: true, force: true });
    throw e;
  }
  return {
    work,
    root,
    url,
    origin,
    browser,
    post: (path, body) => fetch(`${origin}${STUDIO_API}/${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(body) }),
    get: (path) => fetch(`${origin}${STUDIO_API}/${path}`, { headers: { Origin: origin } }),
    open: async (p = {}) => {
      const page = await browser.newPage({ viewport: { width: p.width ?? 1440, height: p.height ?? 900 }, locale: p.locale ?? "ja-JP" });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.addInitScript(() => localStorage.setItem("liminalia.studio.tourDone", "1"));
      if (p.init) await page.addInitScript(p.init);
      await page.goto(`${url}${p.query ?? ""}`);
      await page.waitForSelector(".cm-content", { state: "attached" });
      // トップバーのメニューボタンがマウントされるまで待機する（AI 無効設定時は AI ボタンが出ないため共通要素で待つ）
      await page.waitForSelector(".topbar .topbar-more");
      return { page, errors };
    },
    close: async () => {
      await browser.close();
      server.kill();
      rmSync(work, { recursive: true, force: true });
    },
  };
}

/** 左レールの「AI」（会話ワイド表示レイアウト）を開き、中央ペインの Locator を返す。 */
export async function openAiTab(page: Page): Promise<Locator> {
  await page.locator(".rail .rail-ai").click();
  await page.waitForSelector(".desk.ai-wide .agents-pane.mid");
  return page.locator(".desk.ai-wide .agents-pane.mid");
}

/** 左レールの「シナリオ」（通常エディタレイアウト）へ戻す。 */
export async function openScenarioTab(page: Page): Promise<void> {
  await page.locator('.rail button[aria-label="シナリオ"]').click();
  await page.waitForSelector(".desk:not(.ai-wide)");
}

/** 右ペインの AI ドックを開き（既に開いていればそのまま）、そのコンテナ（.ai-col）を返す。 */
export async function openAiSide(page: Page): Promise<Locator> {
  const button = page.locator('.script-tools button[aria-label="AI"]');
  if ((await button.getAttribute("aria-pressed")) !== "true") await button.click();
  const col = page.locator(".ai-col:visible");
  await col.waitFor();
  return col;
}

/** コンポーザーが指定モード（task）になっていることを確認する（自由入力の旧 consult モード指定時はエラーを投げる）。 */
export async function setKind(scope: Locator | Page, kind: "consult" | "task"): Promise<void> {
  if (kind === "consult") throw new Error("自由入力の相談モードは廃止され、依頼に一本化されました");
  await scope.locator(`.agents-cmp[data-kind="task"]`).first().waitFor();
}

/**
 * コンポーザーのエージェント選択を指定 ID 一覧（`local:alpha` など）のみに設定する。
 * approval 指定時は承認レベル（`""`: 編集を自動許可、`"ask"`: 毎回確認、`"all"`: すべて自動許可）も変更し、完了後にポップオーバーを閉じる。
 */
export async function pickAgents(scope: Locator | Page, ids: readonly string[], o: { approval?: "" | "ask" | "all"; blind?: boolean } = {}): Promise<void> {
  const page = "page" in scope ? scope.page() : scope;
  await scope.locator(".agents-agent-chip").first().click();
  const pop = page.locator(".agents-agent-pop");
  await pop.waitFor();
  // 全候補行の描画を待ってから差分のみトグルする（最後の1件を一旦外してデフォルト選択へリセットされる挙動を避けるため）
  for (const id of ids) {
    const row = pop.locator(`.agent-row[data-agent="${id}"]`).first();
    await row.waitFor();
    if (await row.locator(".agents-cb").getAttribute("aria-checked") !== "true") await row.locator(".agents-cb").click();
    await pop.locator(`.agent-row.on[data-agent="${id}"]`).first().waitFor();
  }
  for (const row of await pop.locator(".agent-row.on").all()) {
    if (!ids.includes((await row.getAttribute("data-agent")) ?? "")) await row.locator(".agents-cb").click();
  }
  if (o.approval !== undefined) await pop.locator(".agent-approval-all").selectOption(o.approval);
  if (o.blind !== undefined) {
    const toggle = pop.locator(".agent-row-all .agents-tg");
    if (((await toggle.getAttribute("aria-checked")) === "true") !== o.blind) await toggle.click();
  }
  await page.keyboard.press("Escape");
  await pop.waitFor({ state: "detached" });
}

/** コンポーザーにプロンプト文字列を入力して送信ボタンを押す。 */
export async function send(scope: Locator | Page, text: string): Promise<void> {
  await scope.locator(".agents-prompt").first().fill(text);
  await scope.locator(".agents-send").first().click();
}

/** コンポーザーでモードとエージェントを選択し、プロンプトを入力して送信する。 */
export async function request(scope: Locator | Page, o: { kind: "consult" | "task"; agents: readonly string[]; text: string; approval?: "" | "ask" | "all"; blind?: boolean }): Promise<void> {
  await setKind(scope, o.kind);
  await pickAgents(scope, o.agents, { ...(o.approval !== undefined ? { approval: o.approval } : {}), ...(o.blind !== undefined ? { blind: o.blind } : {}) });
  await send(scope, o.text);
}

/** UI を介さず Studio API（POST /agents/tasks）から直接タスクを開始し、作成されたタスク ID 配列を返す。 */
export async function startTask(run: StudioRun, body: Record<string, unknown>): Promise<string[]> {
  const r = await run.post("agents/tasks", body);
  if (r.status !== 200) throw new Error(`agents/tasks: ${r.status} ${await r.text()}`);
  const j = (await r.json()) as { tasks: { id: string }[] };
  return j.tasks.map((t) => t.id);
}

/** サーバー側に記録されている全エージェントタスク一覧を取得する。 */
export async function tasks(run: StudioRun): Promise<{ id: string; status: string; prompt: string; agent: { id: string }; changes: { path: string }[] }[]> {
  const r = await run.get("agents");
  const j = (await r.json()) as { tasks: { id: string; status: string; prompt: string; agent: { id: string }; changes: { path: string }[] }[] };
  return j.tasks;
}

/** 指定タスクのサーバーステータスが want に到達するまでポーリング待機する。 */
export async function waitStatus(run: StudioRun, id: string, want: string | readonly string[], timeout = 60_000): Promise<void> {
  const wants = typeof want === "string" ? [want] : want;
  const until = Date.now() + timeout;
  let last = "";
  while (Date.now() < until) {
    last = (await tasks(run)).find((t) => t.id === id)?.status ?? "";
    if (wants.includes(last)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`記録 ${id} が ${wants.join("、")} になりません（今は ${last || "記録なし"}）`);
}

/**
 * ゲーム用オリジンで動作するテストプレイ画面を別タブで開き、最初のクリック待ち状態になるまで待機する。
 * studio にはゲームオリジンのポート番号を読み取るための Studio ページを渡す。
 */
export async function openTestPlay(run: StudioRun, studio: Page, o: { query?: string; width?: number; height?: number } = {}): Promise<Page> {
  const origins = JSON.parse((await studio.locator('meta[name="liminalia-origins"]').getAttribute("content"))!) as { game: number };
  const play = await run.browser.newPage({ viewport: { width: o.width ?? 1280, height: o.height ?? 800 }, locale: "ja-JP" });
  await play.goto(`http://${new URL(run.url).hostname}:${origins.game}/?${o.query ?? "play=1&start=start"}`);
  await play.locator(".layer.start").click();
  await play.waitForFunction(() => (window as unknown as { __liminalia?: { host?: { waiting?: boolean } } }).__liminalia?.host?.waiting === true, undefined, { timeout: 30_000 });
  // 開発サーバー接続時のみ動的ロードされるテストプレイ開発メニューが表示されるまで待つ
  await play.locator(".lm-play-dev-entry").waitFor();
  return play;
}

/**
 * テストプレイ画面（ゲームオリジン）から開発サーバーの WebSocket へ直接イベントを送受信するテスト用クライアントを接続する。
 * send で任意のカスタムイベントを送信し、seen で Studio からの応答を含む受信済みメッセージ一覧を取得できる。
 */
export async function gameSocket(play: Page): Promise<{ send(data: unknown): Promise<void>; seen(): Promise<Record<string, unknown>[]> }> {
  await play.evaluate(async () => {
    const client = await (await fetch("/@vite/client")).text();
    const token = /wsToken = "([^"]+)"/.exec(client)![1]!;
    const ws = new WebSocket(`ws://${location.host}/?token=${token}`, "vite-hmr");
    await new Promise((ok) => ws.addEventListener("open", ok));
    const w = window as unknown as { fakeSeen: unknown[]; fakeSend(data: unknown): void };
    w.fakeSeen = [];
    w.fakeSend = (data) => ws.send(JSON.stringify({ type: "custom", event: "liminalia:test-play", data }));
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data)) as { type: string; event?: string; data?: unknown };
      if (m.type === "custom" && m.event === "liminalia:test-play") w.fakeSeen.push(m.data);
    });
  });
  return {
    send: (data) => play.evaluate((d) => (window as unknown as { fakeSend(data: unknown): void }).fakeSend(d), data),
    seen: () => play.evaluate(() => (window as unknown as { fakeSeen: Record<string, unknown>[] }).fakeSeen),
  };
}
