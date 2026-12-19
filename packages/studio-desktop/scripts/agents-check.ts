import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron } from "playwright-core";
import { STUDIO_PAGE } from "@liminalia/studio/protocol";
import { withAcceptedTerms } from "../src/shared/terms.ts";
import { buildDesktop, PACKAGE_DIR } from "./build.ts";
import { appEnv } from "./app-env.ts";

/**
 * デスクトップ版 Studio における AI タスク実行フローの E2E 検証スクリプト（モックエージェントを使用）。
 * ヘッダーバーの「AI」タブから複数エージェントへ並列依頼し、エンジン側の lim gate によるチェック、確認カードおよびシナリオ内差分の表示、
 * ドラフト案の並列テストプレイ比較、プロジェクトへの反映までを一通り検証する（作業コピーはアプリデータディレクトリ内に作成）。
 * --real claude,codex を指定すると、ローカルの実エージェント（ログイン済み環境）もあわせて検証する。
 *   npx tsx packages/studio-desktop/scripts/agents-check.ts [--shots フォルダ] [--real claude,codex] [--app <パッケージ済みアプリの実行ファイル>]
 *
 * ウィンドウを前面に出さず無音で実行する（macOS ではウィンドウ非表示のまま描画し --mute-audio で起動。scripts/new-project-ai-check.ts と共通）。
 * 初回ツアーオーバーレイが表示された場合は閉じてから操作を開始する（docs/design/ai-mode.md）。
 */
const arg = (name: string) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
const shots = resolve(arg("--shots") ?? join(tmpdir(), "liminalia-agents-check-shots"));
const real = (arg("--real") ?? "").split(",").filter(Boolean);
mkdirSync(shots, { recursive: true });
const work = mkdtempSync(join(tmpdir(), "liminalia-agents-check-"));
const project = join(work, "作品");
cpSync(resolve(PACKAGE_DIR, "../../templates/default"), project, { recursive: true });
// AI 機能は本体組み込みのためプラグインの追加は不要
const userData = join(work, "user-data");
mkdirSync(userData, { recursive: true });
writeFileSync(join(userData, "terms.json"), JSON.stringify(withAcceptedTerms(undefined, new Date())));
const results: string[] = [];
const ok = (name: string, cond: boolean, detail = "") => results.push(`${cond ? "OK  " : "NG  "} ${name}${detail ? ` — ${detail}` : ""}`);
const REWRITE = "const f=require('fs');const p='scenario/start.lim';f.writeFileSync(p,f.readFileSync(p,'utf8').replace('アカリ「着いた……っ。この坂、こんなに長かったっけ」','アカリ「やっと着いた。坂の上は、星がよく見える」'))";
/** シナリオ末尾に 1 行追記するスクリプト（Gamma とは異なる変更案を生成するため）。 */
const APPEND = "const f=require('fs');f.appendFileSync('scenario/epilogue.lim','\\n　もう一つの案が足した行。\\n')";

async function poll<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeout = 60_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - started > timeout) throw new Error(`${timeout / 1000} 秒たっても ${what}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}

// --app <Liminalia Studio.app の実行ファイル> 指定時はパッケージ済みビルドで検証する
const packaged = arg("--app");
if (!packaged) await buildDesktop({ dev: true });
const electron = createRequire(import.meta.url)("electron") as string;
const app = await _electron.launch({ executablePath: packaged ?? electron, args: packaged ? [project, "--mute-audio"] : [PACKAGE_DIR, project, "--mute-audio"], env: appEnv({ LIMINALIA_STUDIO_USER_DATA: userData, LIMINALIA_STUDIO_BACKGROUND_CHECK: process.platform === "darwin" ? "1" : "0" }), timeout: 60_000 });
try {
  const page = await poll("制作画面が開きません", async () => app.windows().find((p) => p.url().includes(STUDIO_PAGE)), 90_000);
  await page.waitForSelector(".cm-content", { state: "attached", timeout: 90_000 });
  await page.waitForTimeout(2000);
  if (await page.locator(".tour").isVisible()) await page.keyboard.press("Escape");
  // ユーザーが追加するカスタムエージェント設定（プロジェクト外のアプリデータ内 agents.json）の有効化を待つ
  const store = await poll("AI の置き場所がわかりません", async () => {
    const r = await page.evaluate(async () => (await fetch("/__liminalia/studio/api/agents")).json() as Promise<{ enabled: boolean }>);
    return r.enabled ? r : null;
  });
  void store;
  // プロジェクト別キャッシュディレクトリ（userData/cache または Cache 配下）の agents/ と同階層にある agents.json を探す
  const agentsJson = (await poll("agents.json の場所", async () => {
    const { readdirSync } = await import("node:fs");
    for (const top of ["cache", "Cache"]) {
      const d = join(userData, top);
      if (!existsSync(d)) continue;
      for (const h of readdirSync(d)) if (existsSync(join(d, h, "agents"))) return join(d, h, "agents.json");
    }
    return null;
  })) as string;
  // ドラフト比較の検証には変更を含む案が 2 つ必要なため、ファイルを書き換えるローカル CLI エージェントを 2 つ登録する（Gamma は台詞置換、Delta は行追加）
  writeFileSync(
    agentsJson,
    JSON.stringify({
      agents: [
        { id: "local:gamma", name: "Gamma", protocol: "cli", command: process.execPath, args: ["-e", REWRITE] },
        { id: "local:delta", name: "Delta", protocol: "cli", command: process.execPath, args: ["-e", APPEND] },
      ],
    }),
  );
  // 追加したエージェント定義を再読み込みしてから（設定画面の「接続を確認」と同じ API）、ヘッダーバーの「AI」タブ（会話ワイド表示）を開く
  await page.evaluate(async () => void (await fetch("/__liminalia/studio/api/agents?refresh=1")));
  await page.locator(".topbar .tab-ai").click();
  const mid = page.locator(".desk.ai-wide .agents-pane.mid");
  await mid.locator(".agents-new-request .agents-prompt").waitFor();
  // モードを「依頼」に切り替え（セグメントは「相談」「依頼」の順）、入力欄のエージェント選択ポップオーバーを開く
  await mid.locator(".agents-kind .agents-seg").nth(1).click();
  await mid.locator(".agents-agent-chip").click();
  const pop = page.locator(".agents-agent-pop");
  await poll("足したエージェントが出ません", async () => (await pop.locator('.agent-row[data-agent="local:gamma"]').count()) > 0, 20_000);
  const rows = await pop.locator(".agent-row .agent-name").allTextContents();
  ok("AI の画面: ローカルコマンドのエージェントが並ぶ", rows.includes("Gamma") && rows.includes("Delta"), rows.join(" / "));
  // 既存の選択状態をすべて解除してから対象エージェントを選択し直す
  while ((await pop.locator(".agent-row.on .agents-cb").count()) > 0) await pop.locator(".agent-row.on .agents-cb").first().click();
  for (const id of ["local:gamma", "local:delta"]) await pop.locator(`.agent-row[data-agent="${id}"] .agents-cb`).click();
  for (const id of real) {
    const name = id === "claude" ? "Claude Code" : id === "codex" ? "Codex" : id === "agy" ? "Antigravity" : id === "devin" ? "Devin" : id;
    await pop.locator(".agent-row", { hasText: name }).first().locator(".agents-cb").click();
    // 選択すると該当行にエージェント固有のオプション（モデル、推論レベルなど）が表示されるため、非デフォルト値に変更して受け渡しを検証する
    const row = pop.locator(".agent-row.on", { hasText: name }).first();
    const selects = row.locator("select.agent-option");
    if (await selects.first().waitFor({ timeout: 60_000 }).then(() => true, () => false)) {
      const names = await selects.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? ""));
      for (let i = 0; i < names.length; i++) {
        if (names[i] !== "モデル" && names[i] !== "推論レベル") continue;
        const values = await selects.nth(i).locator("option").evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value).filter(Boolean));
        const want = names[i] === "モデル" ? (id === "claude" ? "sonnet" : values.find((v) => /flash|astra/i.test(v)) ?? values[0]) : values.find((v) => v === "low") ?? values[0];
        if (want) await selects.nth(i).selectOption(want);
      }
      ok(`項目を選べる: ${id}`, names.includes("モデル"), names.join("、"));
    } else ok(`項目を選べる: ${id}`, false);
  }
  // ポップオーバーを閉じてプロンプトを送信する
  await page.keyboard.press("Escape");
  await mid.locator(".agents-prompt").fill(real.length > 0 ? "scenario/start.lim の「着いた……っ。この坂、こんなに長かったっけ」の台詞を、坂の上で星が見えることが伝わる一行に書き換えてください。ほかの行は変えないでください。" : "書き換える");
  await mid.locator(".agents-send").click();
  const total = 2 + real.length;
  // 複数案の依頼では案ごとに 1 行（.agents-case）が表示され、選択中の案のみカードが開く。承認要求が出た場合は許可する
  await poll("案がそろいません", async () => {
    for (const b of await mid.locator(".agent-approval button.primary").all()) {
      // 応答済みの承認ボタンは消えるため、クリックできなかった場合は次回のポーリングで再試行する
      await b.click({ timeout: 2000 }).catch((e: unknown) => void e);
    }
    return (await mid.locator(".agents-case.is-ready, .agents-case.is-failed").count()) >= total;
  }, real.length > 0 ? 8 * 60_000 : 120_000);
  await page.screenshot({ path: join(shots, "desktop-agents-ready.png") });
  // 案の行をクリックして選択すると、確認カードに変更ファイル数とチェック結果が表示される
  const pickCase = async (name: string) => {
    await mid.locator(".agents-case", { hasText: name }).first().click();
    await poll(`${name} の案を選べません`, async () => ((await mid.locator(".agents-case.on").textContent()) ?? "").includes(name), 10_000);
  };
  const card = mid.locator(".agent-card:not(.consult-card)").first();
  await pickCase("Gamma");
  const passed = card.locator(".agent-gate .agents-pill.ok", { hasText: "チェック通過" });
  await passed.waitFor({ timeout: 120_000 }).catch((e: unknown) => void e);
  ok("チェックをエンジンの lim gate で流す", (await passed.count()) === 1, (await card.locator(".agent-gate").textContent().catch(() => "")) ?? "");
  const gammaId = await card.getAttribute("data-id");
  for (const id of real) {
    const label = id === "claude" ? "Claude Code" : id === "agy" ? "Antigravity" : id === "devin" ? "Devin" : "Codex";
    await pickCase(label);
    // 選択したオプション（モデル名など）は会話ヘッダーのエージェントタグに併記される
    const chip = ((await mid.locator(".agents-thread-head .agents-chip.agent", { hasText: label }).first().textContent().catch(() => "")) ?? "").trim();
    ok(`本物のエージェント ${id}: 見出しのタグに、選んだ項目が添う`, chip !== "" && chip !== label, chip);
    ok(`本物のエージェント ${id}: 案ができる`, ((await card.locator(".agent-card-changes").textContent().catch(() => "")) ?? "").includes("1 ファイル"), `${(await mid.locator(".agents-case.on").textContent()) ?? ""} ${(await card.locator(".agent-error").textContent().catch(() => "")) ?? ""}`);
  }
  await pickCase("Gamma");
  // 選択した案の変更箇所が右側のシナリオエディタ上にインライン差分として表示されることを確認する
  ok("シナリオの中の差分に、案の変更が出る", await poll("シナリオの中の差分が出ません", async () => (await page.locator(".desk .script .review-bar").count()) === 1, 30_000).then(() => true, () => false));
  // 並列テストプレイ比較（ゲーム側オリジンの iframe で各ドラフト案のシナリオを実行。会話ヘッダーの「比較」ボタン）
  await mid.locator(".agents-cases-head .agents-compare").click();
  const frames = await poll("並べた枠が開きません", async () => {
    const f = page.frames().filter((x) => x.url().includes("play=1"));
    return f.length >= 2 ? f : null;
  });
  // Gamma 案のプレイヤー iframe（タスク ID で特定）を書き換え対象の台詞まで進める
  const gf = frames.find((x) => x.url().includes(`draft=${gammaId}`))!;
  let seen = "";
  for (let i = 0; i < 12 && !/やっと/.test(seen); i++) {
    // iframe が読み込み途中の場合はクリックに失敗することがあるため、次のループで再試行する
    await gf.locator(".stage").click({ force: true, timeout: 5000 }).catch((e: unknown) => void e);
    await gf.waitForTimeout(700);
    seen = (await gf.locator(".text").textContent().catch(() => "")) ?? "";
  }
  await page.screenshot({ path: join(shots, "desktop-agents-compare.png") });
  ok("並べてテストプレイ: 案の枠は案のシナリオで動く（ゲームのオリジン）", seen.includes("やっと着いた"), frames.map((f) => new URL(f.url()).port).join(","));
  // 依頼画面へ戻り、確認カードの「すべて反映」で変更をプロジェクト本体に適用する
  await page.locator(".agents-compare-back").click();
  await pickCase("Gamma");
  await card.locator(".agent-adopt").first().click();
  await poll("反映できません", async () => (await card.getAttribute("class"))?.includes("is-adopted"));
  ok("反映すると作品の台本が変わる", readFileSync(join(project, "scenario", "start.lim"), "utf8").includes("やっと着いた。坂の上は"));
  ok("作業コピーは作品の外（アプリのデータの中）", !existsSync(join(project, ".liminalia", "agents")) && existsSync(join(agentsJson, "..", "agents")));
} catch (e) {
  results.push(`NG  例外: ${e instanceof Error ? e.stack : String(e)}`);
} finally {
  await app.close().catch(() => undefined);
}
console.log(results.join("\n"));
console.log(`スクリーンショット: ${shots}`);
process.exit(results.some((r) => r.startsWith("NG")) ? 1 : 0);
