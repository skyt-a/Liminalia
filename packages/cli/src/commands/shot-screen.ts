import { resolve } from "node:path";
import { themeFitsScreen } from "@liminalia/lang";
import { listUiThemes, loadProject, type Project } from "@liminalia/project";
import type { ScreenInfo, ScreenSampleState } from "@liminalia/studio/protocol";
import { screenPreviewTable, SYSTEM_SCREEN_VARS } from "@liminalia/web/screen-table";
import type { OutputLanguage } from "../output-language.ts";

/**
 * lim shot --screen / lim shot --screens: 標準システム画面（セーブ、コンフィグ、エンディング一覧など）にダミーデータを反映した状態のスクリーンショットを撮影する。
 * - Studio の UI プレビューと同じ画面プレビューモード（プレイヤーの ?ui-preview=screen。@liminalia/web の screen-preview/）を内部起動した開発サーバーとヘッドレス Chromium で開き、準備完了（html[data-lm-screen-preview="ready"]）後に撮影する。
 * - 撮影直前に画面の可視状態やオーバーレイ（ローディング画面、全画面エフェクトレイヤーなど）の残留を再検証し（screen-preview/inspect.ts）、問題があれば画像は保存しつつ ok: false と problems を返す（JSON 出力を参照する AI アシスタントが見落とさないようにするため）。
 * - プロジェクトファイルや実際のセーブデータは変更しない。ストレージはインメモリのモックに差し替え、テーマ、言語、画面の向きは読み込んだ設定上に一時オーバーレイする。
 * - lim mcp の screen_shot / list_screens（mcp-screens.ts）からも利用される。
 */

export type ScreenOrientation = "portrait" | "landscape";

export interface ScreenShotOptions {
  /** 画面 ID（ScreenInfo.id。lim shot --screens で一覧表示される識別子）。 */
  screen: string;
  /** サンプルデータの状態（filled: データあり、empty: 空状態、long: 長文や長い名前のレイアウト確認用）。 */
  state: ScreenSampleState;
  /** 画面の向き（省略時はプロジェクト設定に従う。プロジェクトと異なる向きを指定した場合は幅と高さを入れ替えて撮影する）。 */
  orientation?: ScreenOrientation;
  /** 表示言語（"en" なら標準 UI 文言とダミーデータを英語にする。プロジェクトの languages に未登録でもプレビュー内のみ一時的に有効化する）。 */
  language?: string;
  /** 適用する UI テーマ（ui.system.preset のプリセット名またはプロジェクトの themes/<id>）。liminalia.json 自体は書き換えない。 */
  theme?: string;
}

/** 撮影実行前に検証・解決したパラメータ群。 */
export interface ScreenShotPlan {
  info: ScreenInfo;
  state: ScreenSampleState;
  orientation: ScreenOrientation;
  width: number;
  height: number;
  /** プレイヤー URL に付与するクエリ文字列（? 以降）。 */
  query: string;
}

/** 画面撮影の結果（--json の出力形式であり、lim mcp の screen_shot もこの構造を返す）。 */
export interface ScreenShotResult {
  /** 画面が開き、かつ撮影直前の DOM 検証（可視状態、遮蔽レイヤーなし、コンテンツ存在）をすべて通過したか。 */
  ok: boolean;
  screen: string;
  name: { ja: string; en: string };
  state: ScreenSampleState;
  orientation: ScreenOrientation;
  width: number;
  height: number;
  lang?: string;
  theme?: string;
  /** 保存したスクリーンショットのファイルパス（画面を開けなかった場合は未設定。DOM 検証で問題が検出されても画面が開けていれば出力する）。 */
  out?: string;
  /** プラグインによって差し替えられている画面の場合、そのプラグイン情報（標準の要素一覧やテーマ変数が適用されない場合がある）。 */
  replacedBy?: string;
  /** 画面を開けなかった理由、撮影直前の検証で検出した問題、およびページ内で発生したエラーの一覧。 */
  problems: string[];
  /** --eval で指定した JavaScript 式の評価結果。 */
  eval?: unknown;
}

export const SCREEN_STATES: readonly ScreenSampleState[] = ["filled", "empty", "long"];

/** 標準システム画面の定義一覧を返す（プロジェクト設定に依存しない固定一覧）。 */
export function screenTable(): ScreenInfo[] {
  return screenPreviewTable();
}

/** 撮影オプション（画面 ID、プレビュー対応可否、状態、テーマ、画面の向き）を検証し、不正な場合は有効な選択肢を示してエラーにする。 */
export function planScreenShot(project: Project, o: ScreenShotOptions, lang: OutputLanguage = "ja"): ScreenShotPlan {
  const table = screenTable();
  const info = table.find((s) => s.id === o.screen);
  if (!info) throw new Error(`${o.screen} という標準の画面はありません（あるもの: ${table.map((s) => s.id).join("、")}）`);
  if (!info.opens) throw new Error(`${info.id} は見本で開けません: ${(lang === "en" ? info.why?.en : info.why?.ja) ?? ""}`);
  if (!SCREEN_STATES.includes(o.state)) throw new Error(`--state は filled、empty、long のどれかです: ${o.state}`);
  if (o.state !== "filled" && !info.states.includes(o.state)) throw new Error(`${info.id} には ${o.state} の見本がありません（選べるもの: ${["filled", ...info.states].join("、")}）`);
  const { width, height } = project.screen;
  const own: ScreenOrientation = height > width ? "portrait" : "landscape";
  const orientation = o.orientation ?? own;
  // プロジェクト本来の向きと異なる向きが指定された場合はビューポートの幅と高さを入れ替える
  const size = orientation === own ? { width, height } : { width: height, height: width };
  if (o.theme !== undefined) {
    const themes = listUiThemes(project.root);
    const theme = themes.find((t) => t.id === o.theme);
    if (!theme) throw new Error(`テーマ ${o.theme} がありません（あるもの: ${themes.map((t) => t.id).join("、")}）`);
    if (!themeFitsScreen(theme, size)) throw new Error(`テーマ ${theme.id} は縦長の画面だけで使えます（--portrait を付けてください）`);
  }
  const params = new URLSearchParams({ "ui-preview": "screen", screen: info.id });
  if (o.state !== "filled") params.set("state", o.state);
  if (o.orientation !== undefined && o.orientation !== own) params.set("orientation", o.orientation);
  if (o.language !== undefined) params.set("lang", o.language);
  if (o.theme !== undefined) params.set("theme", o.theme);
  params.set("still", "1");
  return { info, state: o.state, orientation, ...size, query: params.toString() };
}

/**
 * 単一のシステム画面を撮影する（開発サーバーと Chromium を内部で起動・終了する）。画面を開けなかった場合は画像を書き出さず ok: false を返す。
 * evalJs が指定された場合は画面の準備完了後・撮影前にページ内で評価し、戻り値を eval に格納する（テストでの DOM 検証用）。
 */
export async function shootScreen(project: Project, o: ScreenShotOptions & { evalJs?: string }, out: string, lang: OutputLanguage = "ja"): Promise<ScreenShotResult> {
  const plan = planScreenShot(project, o, lang);
  const { chromium } = await import("playwright-core");
  const { findChromium } = await import("../chromium.ts");
  const { startPlayerServer } = await import("../web.ts");
  const { server, gameUrl: url } = await startPlayerServer(project, 0, true);
  const browser = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio"] });
  try {
    const page = await browser.newPage({ viewport: { width: plan.width, height: plan.height } });
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${url}?${plan.query}`);
    await page.waitForFunction(() => ["ready", "failed"].includes(document.documentElement.dataset.lmScreenPreview ?? ""), null, { timeout: 90_000 });
    const view = await page.evaluate(() => window.__liminaliaScreenPreview ?? null);
    const opened = view?.status === "ready";
    // 撮影直前に DOM 状態を再チェックする（ready 到達後に遅延発生した遮蔽要素やレイアウト崩れも検出するため）
    const checks = opened ? await page.evaluate(() => window.__liminaliaScreenCheck?.() ?? []) : [];
    const ok = opened && checks.length === 0;
    const problems = [...new Set([...(view?.problems ?? []), ...checks, ...errors])];
    const replacedBy = view?.replaced[plan.info.id];
    const evaluated: unknown = opened && o.evalJs ? await page.evaluate(o.evalJs) : undefined;
    if (opened) await page.screenshot({ path: out });
    return {
      ok,
      screen: plan.info.id,
      name: plan.info.name,
      state: plan.state,
      orientation: plan.orientation,
      width: plan.width,
      height: plan.height,
      ...(o.language !== undefined ? { lang: o.language } : {}),
      ...(o.theme !== undefined ? { theme: o.theme } : {}),
      ...(opened ? { out } : {}),
      ...(replacedBy ? { replacedBy } : {}),
      problems,
      ...(evaluated !== undefined ? { eval: evaluated } : {}),
    };
  } finally {
    await browser.close();
    await server.close();
  }
}

/** lim shot --screen <id> のエントリポイント。問題なく撮影・検証できれば true を返す。 */
export async function runShotScreen(dir: string, o: ScreenShotOptions & { out: string; json: boolean; lang: OutputLanguage; evalJs?: string }): Promise<boolean> {
  const project = loadProject(dir);
  const r = await shootScreen(project, o, resolve(o.out), o.lang);
  if (o.json) {
    console.log(JSON.stringify(r, null, 2));
    return r.ok;
  }
  const name = o.lang === "en" ? r.name.en : r.name.ja;
  if (!r.out) {
    console.error(`${name}（${r.screen}）を開けませんでした: ${r.problems.join(" / ")}`);
    return false;
  }
  if (!r.ok) {
    console.error(`${name}（${r.screen}）を撮りましたが、画面がそのまま写っていません: ${r.problems.join(" / ")}`);
    console.error(`撮った画像: ${r.out}`);
    return false;
  }
  console.log(`撮影: ${r.out}（${[name, r.state, r.orientation, r.lang, r.theme, `${r.width}x${r.height}`].filter(Boolean).join(", ")}）`);
  if (r.eval !== undefined) console.log("eval:", JSON.stringify(r.eval));
  if (r.replacedBy) console.log(`この画面はプラグイン ${r.replacedBy} が差し替えたものです（標準の部品の表とテーマの値が効かないことがあります）`);
  for (const p of r.problems) console.log(`見本で出た問題: ${p}`);
  return true;
}

/** 画面、テーマ、共通 CSS 変数の一覧情報を返す（--json 出力および MCP の list_screens 用）。 */
export function screenList(project: Project | null): { screens: ScreenInfo[]; systemVars: readonly string[]; themes?: { id: string; name: string; nameEn: string; portraitOnly?: true }[] } {
  return {
    screens: screenTable(),
    systemVars: SYSTEM_SCREEN_VARS,
    ...(project ? { themes: listUiThemes(project.root).map((t) => ({ id: t.id, name: t.name, nameEn: t.nameEn, ...(t.orientation === "portrait" ? { portraitOnly: true as const } : {}) })) } : {}),
  };
}

/** lim shot --screens のエントリポイント。標準システム画面の一覧、プレビュー可否、利用可能なサンプル状態を出力する（--json 時は UI 要素定義なども含む）。 */
export function runListScreens(dir: string, o: { json: boolean; lang: OutputLanguage }): boolean {
  const list = screenList(loadProject(dir));
  if (o.json) {
    console.log(JSON.stringify(list, null, 2));
    return true;
  }
  const width = Math.max(...list.screens.map((s) => s.id.length));
  for (const s of list.screens) {
    const name = o.lang === "en" ? s.name.en : s.name.ja;
    const states = ["filled", ...s.states].join(", ");
    if (s.opens) console.log(`  ${s.id.padEnd(width)}  ${name}（${states}）`);
    else console.log(`  ${s.id.padEnd(width)}  ${name}（開けません: ${o.lang === "en" ? s.why?.en : s.why?.ja}）`);
  }
  console.log(`テーマ: ${list.themes!.map((t) => t.id).join(", ")}`);
  return true;
}
