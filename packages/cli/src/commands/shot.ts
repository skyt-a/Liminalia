import { resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { loadProject } from "@liminalia/project";
import { resolveShotTarget } from "@liminalia/studio/target";
import { findChromium } from "../chromium.ts";
import { startPlayerServer } from "../web.ts";
import { requireFfmpeg, runShotVideo, type VideoOptions } from "./shot-video.ts";

export interface ShotOptions {
  /** 撮影開始位置（ファイル[#ラベル]）。title が true の場合は使用しない。 */
  target: string;
  skip: number;
  out: string;
  waitMs: number;
  settle: boolean;
  evalJs?: string;
  /** タイトル画面を撮影するか。 */
  title: boolean;
  /** タイトル画面を起動演出（boot）から通して再生した後に撮影するか。 */
  intro: boolean;
  /** 表示言語（プレイヤーの ?lang= と同じで、liminalia.json の languages に含まれるコード）。省略時は環境ロケールまたは原文の言語。 */
  language?: string;
  /** 静止画撮影の代わりに指定位置からプレイ動画を録画する場合のオプション（--video。shot-video.ts 参照）。 */
  video?: VideoOptions;
}

/**
 * lim shot [プロジェクト] <ファイル[#ラベル]> [--skip N] [--out shot.png] [--settle] [--wait ms] [--eval JS] [--lang en]
 * lim shot [プロジェクト] --title [--intro] ...
 *
 * 指定位置（開始位置から 1 始まりで数えた N ページ目のクリック待ち。lim trace の [N] に対応）またはタイトル画面のスクリーンショットを撮影する（開発サーバーは内部で起動・終了する）。
 * - N ページ目より前の入力待ち画面や動画はコマンドの autoplay 処理で自動通過する。
 * - --skip が 1 以下の場合は、開始位置から最初のページまでの間に現れた選択肢や入力待ち画面（@investigate やカスタムコマンド画面など）で停止してその画面を撮影する。目標ページより手前の選択肢で進行不能になった場合はタイムアウトを待たず即座にエラーにする。
 * - --lang は指定言語で描画する（プレイヤーの ?lang= と同じ。プロジェクトの languages に未登録の言語はエラー）。
 * - --video 指定時は指定位置から実時間速度でプレイ動画を録画する（shot-video.ts、要 ffmpeg）。最後まで録画できなければ false を返す。
 */
export async function runShot(dir: string, o: ShotOptions): Promise<boolean> {
  const project = loadProject(dir);
  // 撮影開始前にターゲット位置の存在を検証する（存在しないファイルを渡すと開発サーバーのフォールバック HTML をシナリオとして誤読してしまうため）
  const target = o.title ? "" : resolveShotTarget(project, o.target);
  // liminalia.json に languages が未設定のプロジェクトは日本語（"ja"）のみ対応として扱う
  const languages = project.config.languages?.length ? project.config.languages : ["ja"];
  if (o.language !== undefined && !languages.includes(o.language)) throw new Error(`${o.language} はこの作品の言語ではありません（liminalia.json の languages: ${languages.join("、")}）`);
  if (o.video) {
    requireFfmpeg();
    return runShotVideo(project, { target, skip: o.skip, ...(o.language !== undefined ? { language: o.language } : {}), video: o.video });
  }
  /** プレイヤー URL に付与する言語クエリパラメータ（?lang=...）。 */
  const lang = o.language !== undefined ? `lang=${encodeURIComponent(o.language)}` : "";
  const { server, gameUrl: url } = await startPlayerServer(project, 0, true);
  const browser = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio"] });
  try {
    const page = await browser.newPage({ viewport: { width: project.screen.width, height: project.screen.height } });
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error" || m.type() === "warning") errors.push(`${m.type()}: ${m.text()}`);
    });
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    if (o.title) {
      await page.goto(o.intro ? (lang ? `${url}?${lang}` : url) : `${url}?autostart=1${lang ? `&${lang}` : ""}`);
      if (o.intro) {
        await page.waitForFunction(() => !!window.__liminalia, null, { timeout: 30_000 });
        await page.evaluate(() => void window.__liminalia!.system.boot());
      }
      await page.waitForFunction(() => window.__liminalia?.screen().mode === "title", null, { timeout: 90_000 });
    } else {
      // 撮影モード（?autoplay=shot）: 目標地点より前の入力待ち画面や動画は自動通過し、目標地点の選択肢や入力待ち画面はそのまま描画させて撮影する
      await page.goto(`${url}?start=${encodeURIComponent(target)}&skip=${o.skip}&autostart=1&autoplay=shot${lang ? `&${lang}` : ""}`);
      const state = await page
        .waitForFunction((skip) => window.__liminalia?.shotState?.(skip) ?? null, o.skip, { timeout: SHOT_TIMEOUT_MS })
        .then((h) => h.jsonValue())
        .catch(async (e: unknown) => {
          if (!(e instanceof Error && e.name === "TimeoutError")) throw e;
          throw new Error(await stuckMessage(page, o.skip));
        });
      if (state && "blocked" in state) throw new Error(shotBlockedMessage(o.skip, state.pages, await lastPage(page)));
      // 選択肢や入力待ち画面で停止した場合は、表示された画像のデコード完了を待機する
      if (state && (state.ready === "input" || state.ready === "choice")) await page.evaluate(settleImages);
    }
    // ゲーム側で撮影保留（host.holdShot）が設定されている場合は解除されるまで待機する
    await page.waitForFunction(() => window.__liminalia?.shotReady?.() !== false, null, { timeout: 60_000 }).catch(() => undefined);
    if (o.waitMs > 0) await page.waitForTimeout(o.waitMs);
    if (o.evalJs) console.log("eval:", JSON.stringify(await page.evaluate(o.evalJs)));
    if (o.settle) {
      await page.evaluate(() =>
        document.getAnimations().forEach((a) => {
          try {
            a.finish();
          } catch {
            // finish() できない無限ループアニメーションはそのまま継続させる
          }
        }),
      );
    }
    const where = await page.evaluate(() => document.querySelector(".status")?.textContent ?? "");
    const out = resolve(o.out);
    await page.screenshot({ path: out });
    console.log(`撮影: ${out}（${where.replace(/\n/g, " ")}）`);
    for (const e of errors) console.log(e);
    return true;
  } finally {
    await browser.close();
    await server.close();
  }
}

/** 撮影目標地点への到達タイムアウト（ミリ秒）。 */
const SHOT_TIMEOUT_MS = 90_000;

/** 目標ページに到達する前の選択肢で停止してしまった場合のエラーメッセージを生成する。 */
export function shotBlockedMessage(skip: number, pages: number, where: string): string {
  return `${skip} ページ目より前の選択肢で止まりました（${afterPages(pages, where)}）。撮影は選択肢を選ばないので、その先は撮れません。選択肢を撮るなら、その前のラベルから --skip を付けずに撮り、選んだ先を撮るなら、選んだ先のラベルから撮ってください`;
}

/** 停止箇所の説明文字列（通過ページ数と直近ページのファイル:行位置）を組み立てる。 */
function afterPages(pages: number, where: string): string {
  return pages === 0 ? "最初のページより前" : `${pages} ページ目のあと${where ? `。最後のページは ${where}` : ""}`;
}

/** タイムアウト発生時に現在の待機状態を添えたエラーメッセージを生成する。 */
async function stuckMessage(page: Page, skip: number): Promise<string> {
  const s = await page
    .evaluate(() => {
      const l = window.__liminalia;
      return l ? { pages: l.pages(), waiting: l.host.waiting, input: l.host.interactiveFor() } : null;
    })
    // エラー詳細用の状態取得のため、ページが既に閉じていれば null にフォールバックする
    .catch(() => null);
  const where = await lastPage(page);
  const seconds = SHOT_TIMEOUT_MS / 1000;
  if (!s) return `${seconds} 秒たってもプレイヤーが始まりませんでした`;
  const at = afterPages(s.pages, where);
  if (s.input !== null) return `${seconds} 秒たっても撮る所（${skip} ページ目）に着きません。操作待ちの画面で止まっています（${at}）。autoplay を持つ命令の画面は、その前のラベルから --skip を付けずに撮れます`;
  return `${seconds} 秒たっても撮る所（${skip} ページ目）に着きません（${at}）。autoplay を持たない命令の画面か、終わらない演出で止まっているかもしれません`;
}

/** 直近に表示されたページのシナリオ位置（ファイル:行。開発サーバーのステータス表示から取得）を返す。 */
async function lastPage(page: Page): Promise<string> {
  // エラーメッセージ用の補助情報のため、取得失敗時は空文字を返す
  return page.evaluate(() => (document.querySelector(".status")?.textContent ?? "").split("\n")[0] ?? "").catch(() => "");
}

/** Web フォントおよび画面内の img 要素の読み込み・デコード完了を待機する（表示直後の画面撮影用）。 */
async function settleImages(): Promise<void> {
  await document.fonts.ready;
  // 読み込みエラーの破損画像は待機せずそのまま撮影に進む（画像欠損自体がスクリーンショット上で確認できるようにするため）
  await Promise.all([...document.images].map((img) => (img.complete ? null : img.decode().catch(() => null))));
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
}

export { resolveShotTarget } from "@liminalia/studio/target";
