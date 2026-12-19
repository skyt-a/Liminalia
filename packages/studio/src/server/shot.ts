import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { Project } from "@liminalia/project";
import type { StageState } from "@liminalia/runtime";
import type { ReviewStageMark, ShotRequest, ShotResult, StageReply } from "../protocol.ts";
import { describePage, type BrowserPage, type BrowserProvider } from "./browser.ts";
import { StudioError } from "./workspace.ts";

/**
 * スクリーンショット撮影（POST /shot）。プレビュー画面へ送った描画指示（`stage-show`・`stage-still`）と同じ内容を、
 * 作品解像度で開いたヘッドレスプレイヤー（`/?studio=1`）に送信してキャプチャし、`exports/shots` に PNG で保存する。
 * Studio 側の UI 装飾（上部バーや一時停止オーバーレイ）は含まれず、プレイヤー側も `?studio=1` 指定時は右上の座標・FPS 表示を非表示にする。
 */

/** スクリーンショットの保存先ディレクトリ（プロジェクトルートからの相対パス）。 */
export const SHOTS_DIR = "exports/shots";

/** 出力ファイル名のベース文字列を生成する（`"part1/chapter2"` の 12 行目 → `"part1_chapter2-12"`、ファイル名禁止文字は `_` に置換）。 */
export function shotBaseName(file: string, line: number): string {
  const name = file.replace(/[\\/]+/g, "_").replace(/[<>:"|?*\u0000-\u001f]/g, "_").replace(/^\.+/, "_") || "shot";
  return `${name}-${line}`;
}

/** 既存ファイルと衝突しないファイル名を採番する（`base.png` → `base-2.png` → `base-3.png` …）。 */
export function uniqueShotName(dir: string, base: string): string {
  if (!existsSync(join(dir, `${base}.png`))) return `${base}.png`;
  for (let n = 2; ; n++) if (!existsSync(join(dir, `${base}-${n}.png`))) return `${base}-${n}.png`;
}

/** スクリーンショットを撮影して `exports/shots` に保存する（`base` は開発サーバーのベース URL）。 */
export async function takeShot(project: Project, provider: BrowserProvider, base: string, req: ShotRequest): Promise<ShotResult> {
  const png = await captureShot(project, provider, base, req);
  return { ...saveShot(project.root, req.file, req.line, png), width: project.screen.width, height: project.screen.height };
}

/** スクリーンショットを撮影して PNG バッファのみを返す（ファイル非保存。レビューコメント添付用は `reviews/` 側で保存し、`mark` 指定時は枠やピンも重畳描画する）。 */
export async function captureShot(project: Project, provider: BrowserProvider, base: string, req: Pick<ShotRequest, "show" | "cast"> & { mark?: ReviewStageMark }): Promise<Buffer> {
  const size = project.screen;
  const page = await provider.open(`${base.replace(/\/$/, "")}/?studio=1`, size);
  let png: Buffer;
  try {
    // プレイヤーのステージ初期化完了（stage-ready）を待ち、応答メッセージの受信フックを登録してから描画コマンドを送る
    await untilReady(page, page.waitFor(() => !!window.__liminalia?.system, null, 60_000), 60);
    await page.evaluate((m) => {
      const w = window as unknown as { __shotReplies?: string[] };
      w.__shotReplies = [];
      window.addEventListener("message", (e: MessageEvent<{ type?: string }>) => {
        if (typeof e.data?.type === "string") w.__shotReplies!.push(e.data.type);
      });
      if (m.cast) window.postMessage({ type: "liminalia:stage-cast", cast: m.cast }, location.origin);
      window.postMessage(m.show, location.origin);
    }, req);
    const done: StageReply["type"] = req.show.type === "liminalia:stage-show" ? "liminalia:stage-shown" : "liminalia:stage-still-shown";
    await page.waitFor((d) => ((window as unknown as { __shotReplies?: string[] }).__shotReplies ?? []).includes(d), done, 30_000);
    if (req.show.type === "liminalia:stage-show") {
      // テキスト送りが完了してクリック待ち・選択肢・終端のいずれかになるまで待機する
      await page
        .waitFor(
          () => {
            const l = window.__liminalia;
            return !!l && (l.ended || l.host.waiting || l.system.status?.choosing === true);
          },
          null,
          30_000,
        )
        .catch(() => undefined);
    }
    await settle(page);
    if (req.mark) {
      await page.evaluate((mark) => {
        const host = document.querySelector<HTMLElement>(".stage") ?? document.body;
        const r = host.getBoundingClientRect();
        const layer = document.createElement("div");
        layer.style.cssText = `position:fixed;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;pointer-events:none;z-index:2147483600;`;
        if (mark.box) {
          const rect = document.createElement("div");
          rect.style.cssText = [
            "position:absolute",
            "box-sizing:border-box",
            `left:${mark.box.x * 100}%`,
            `top:${mark.box.y * 100}%`,
            `width:${mark.box.width * 100}%`,
            `height:${mark.box.height * 100}%`,
            "border:3px solid #ffda60",
            "outline:2px solid rgba(16,16,20,0.92)",
            "box-shadow:inset 0 0 0 1px rgba(16,16,20,0.85)",
            "background:rgba(255,218,96,0.12)",
            "border-radius:3px",
          ].join(";");
          layer.append(rect);
        } else if (mark.arrow) {
          const ns = "http://www.w3.org/2000/svg";
          const svg = document.createElementNS(ns, "svg");
          const w = Math.max(1, r.width);
          const h = Math.max(1, r.height);
          svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
          svg.style.cssText = "position:absolute;inset:0;width:100%;height:100%;overflow:visible;";
          const x1 = mark.x * w;
          const y1 = mark.y * h;
          const x2 = mark.arrow.toX * w;
          const y2 = mark.arrow.toY * h;
          const angle = Math.atan2(y2 - y1, x2 - x1);
          const headLen = 18;
          const headAng = Math.PI / 6;
          const hx1 = x2 - headLen * Math.cos(angle - headAng);
          const hy1 = y2 - headLen * Math.sin(angle - headAng);
          const hx2 = x2 - headLen * Math.cos(angle + headAng);
          const hy2 = y2 - headLen * Math.sin(angle + headAng);
          const d = `M ${x1} ${y1} L ${x2} ${y2} M ${hx1} ${hy1} L ${x2} ${y2} L ${hx2} ${hy2}`;
          for (const [stroke, width] of [["rgba(16,16,20,0.92)", "8"], ["#ffda60", "4"]] as const) {
            const path = document.createElementNS(ns, "path");
            path.setAttribute("d", d);
            path.setAttribute("fill", "none");
            path.setAttribute("stroke", stroke);
            path.setAttribute("stroke-width", width);
            path.setAttribute("stroke-linecap", "round");
            path.setAttribute("stroke-linejoin", "round");
            svg.append(path);
          }
          const dot = document.createElementNS(ns, "circle");
          dot.setAttribute("cx", String(x1));
          dot.setAttribute("cy", String(y1));
          dot.setAttribute("r", "6");
          dot.setAttribute("fill", "#7c5cff");
          dot.setAttribute("stroke", "#ffda60");
          dot.setAttribute("stroke-width", "2.5");
          svg.append(dot);
          layer.append(svg);
        } else {
          const pin = document.createElement("div");
          pin.style.cssText = [
            "position:absolute",
            "box-sizing:border-box",
            `left:${mark.x * 100}%`,
            `top:${mark.y * 100}%`,
            "width:24px",
            "height:24px",
            "transform:translate(-50%,-50%)",
            "border-radius:50%",
            "border:3px solid #ffda60",
            "outline:2px solid rgba(16,16,20,0.92)",
            "background:rgba(124,92,255,0.45)",
          ].join(";");
          layer.append(pin);
        }
        document.body.append(layer);
        return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }, req.mark);
    }
    png = await page.screenshot();
  } finally {
    await page.close().catch(() => undefined);
  }
  return png;
}

/** ゲーム側が撮影待機（`host.holdShot`）を要求していれば解除まで待ち、非ループアニメーションの完了および全画像のデコード・描画完了を待機する。 */
async function settle(page: BrowserPage): Promise<void> {
  // ゲーム側の holdShot が解除されるまで待機する（タイムアウト時はそのまま撮影に進む）
  await page.waitFor(() => window.__liminalia?.shotReady?.() !== false, null, 10_000).catch(() => undefined);
  await page.evaluate(async () => {
    await document.fonts.ready;
    for (const a of document.getAnimations()) {
      try {
        a.finish();
      } catch {
        // 無限ループのアニメーションは強制完了させない
      }
    }
    // 全 `<img>` 要素のデコード完了と 2 フレーム分の描画確定を待つ（読み込み失敗した画像はスキップ）
    await Promise.all([...document.images].map((img) => (img.complete ? null : img.decode().catch(() => null))));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  }, null);
}

/** ステージ静止画を連続撮影する再利用カメラ（AI テストプレイの画面共有モード用）。 */
export interface StillCamera {
  /** `stage-still` で復元したステージ画面を撮影して JPEG（品質 `STILL_JPEG`）バッファを返す（制限時間内に描画完了しなければ例外）。 */
  shoot(stage: StageState): Promise<Buffer>;
  close(): Promise<void>;
}

/** AI 読者へ添付するスクリーンショットの長辺上限（CSS ピクセル、作品のアスペクト比を保って縮小表示しプレイヤー側でスケーリング描画させる）。 */
export const STILL_EDGE = 1024;
/** 静止画 1 枚の描画完了を待つタイムアウト時間（ミリ秒）。 */
const STILL_WAIT = 15_000;
/** AI 読者へ添付するスクリーンショットの JPEG 品質（0〜100。PNG だと 1 枚約 700 KB になり会話履歴のペイロードが肥大化するため JPEG を使用）。 */
export const STILL_JPEG = 80;

/**
 * 連続撮影用カメラを起動する。プレイヤーページ（`/?studio=1`）を 1 度だけ開いてミュートし、撮影要求ごとに `stage-still` を送ってキャプチャする（1 枚ごとのブラウザ起動を避ける）。
 */
export async function openStillCamera(project: Project, provider: BrowserProvider, base: string, o: { edge?: number; wait?: number } = {}): Promise<StillCamera> {
  const { width, height } = project.screen;
  const scale = Math.min(1, (o.edge ?? STILL_EDGE) / Math.max(width, height, 1));
  const page = await provider.open(`${base.replace(/\/$/, "")}/?studio=1`, { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) });
  /** プレイヤーの起動完了を待って描画完了カウンタを登録し、音声をミュートする（初回オープン時およびページリロード後に実行）。 */
  const prepare = async () => {
    await untilReady(page, page.waitFor(() => !!window.__liminalia?.system, null, 60_000), 60);
    await page.evaluate(() => {
      const w = window as unknown as { __stillShown?: number };
      w.__stillShown = 0;
      window.addEventListener("message", (e: MessageEvent<{ type?: string }>) => {
        if (e.data?.type === "liminalia:stage-still-shown") w.__stillShown = (w.__stillShown ?? 0) + 1;
      });
      window.postMessage({ type: "liminalia:stage-mute", muted: true }, location.origin);
    }, null);
  };
  try {
    await prepare();
  } catch (e) {
    // 初期化に失敗したページはクローズして元のエラーを再スローする
    await page.close().catch(() => undefined);
    throw e;
  }
  let closed = false;
  const shut = () => new Error("スクリーンショットを撮るブラウザは閉じています");
  const attempt = async (stage: StageState): Promise<Buffer> => {
    // データ更新等でプレイヤーページがリロードされていた場合は受信フックを再設置する
    const placed = await page.evaluate(() => typeof (window as unknown as { __stillShown?: unknown }).__stillShown === "number", null);
    if (!placed) await prepare();
    const before = await page.evaluate(() => (window as unknown as { __stillShown?: number }).__stillShown ?? 0, null);
    await page.evaluate((s) => window.postMessage({ type: "liminalia:stage-still", stage: s }, location.origin), stage);
    await page.waitFor((n) => ((window as unknown as { __stillShown?: number }).__stillShown ?? 0) > n, before, o.wait ?? STILL_WAIT);
    await settle(page);
    return page.screenshot({ jpeg: STILL_JPEG });
  };
  /** 静止画を 1 枚撮影する（リロード直後等で失敗した場合はフックを再設置して 1 度だけリトライする）。 */
  const one = async (stage: StageState): Promise<Buffer> => {
    if (closed) throw shut();
    try {
      return await attempt(stage);
    } catch {
      // 1 回目の失敗時はページ準備をやり直して再試行し、2 回目も失敗したら呼び出し元へエラーを返す
      if (closed) throw shut();
      await prepare();
      return attempt(stage);
    }
  };
  /** 撮影リクエストを直列化するキュー（前の 1 枚が完了するまで次の撮影を開始しない）。 */
  let queue: Promise<unknown> = Promise.resolve();
  return {
    shoot(stage) {
      const next = queue.then(() => one(stage));
      // 個別の撮影失敗はその呼び出し元にのみ返し、キュー自体は止めず後続の撮影を継続できるようにする
      queue = next.catch(() => undefined);
      return next;
    },
    async close() {
      closed = true;
      // クローズ時のエラー（既にブラウザ終了済みなど）は無視する
      await page.close().catch(() => undefined);
    },
  };
}

/** PNG バッファを `exports/shots/<ファイル>-<行>.png`（既存時は連番付き）に保存し、プロジェクト相対パスを返す。 */
export function saveShot(root: string, file: string, line: number, png: Buffer): { path: string } {
  const dir = join(root, SHOTS_DIR);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, uniqueShotName(dir, shotBaseName(file, line)));
  writeFileSync(path, png, { flag: "wx" });
  return { path: relative(root, path).split(sep).join("/") };
}

/** 保存済みスクリーンショットを読み取る（GET /shots/file のダウンロード用、`exports/shots` 直下の `.png` のみ許可）。 */
export function readShot(root: string, name: string): Buffer {
  if (!/^[^\\/]+\.png$/.test(name) || name.startsWith(".")) throw new StudioError(400, "スクリーンショットの名前として使えません");
  const path = join(root, SHOTS_DIR, name);
  if (!existsSync(path)) throw new StudioError(404, "スクリーンショットが見つかりません");
  return readFileSync(path);
}

/** POST /shot/play のリクエスト型（`lim shot` と同じ撮影方式で、MCP の `screenshot` ツールが起動中 Studio に依頼する際に使用）。 */
export interface PlayShotRequest {
  /** 再生開始位置（`ファイル[#ラベル]`、`title: true` の場合は未使用）。 */
  start?: string;
  /** 撮影対象のページ番号（`start` から 1 始まり、`lim trace` の `[N]` と対応。0 または省略時は最初のページ）。 */
  skip?: number;
  /** タイトル画面を撮影するかどうか。 */
  title?: boolean;
  /** 再生言語コード（プレイヤーの `?lang=`、`lim shot` の `--lang` に対応）。 */
  lang?: string;
}

/**
 * プレイヤーを作品解像度で開き、`target` から `skip` ページ目のクリック待ち状態（またはタイトル画面）を撮影して PNG バッファを返す（ファイル非保存）。
 * 起動パラメータと待機条件は CLI の `lim shot`（`packages/cli/src/commands/shot.ts`）と共通。
 */
export async function takePlayShot(project: Project, provider: BrowserProvider, base: string, req: PlayShotRequest, target: string): Promise<Buffer> {
  const root = base.replace(/\/$/, "");
  const skip = Math.max(0, Math.floor(req.skip ?? 0));
  const lang = req.lang ? `&lang=${encodeURIComponent(req.lang)}` : "";
  // 撮影対象ページまでの途中操作画面や動画はコマンドの autoplay で自動進行させ、撮影対象地点の選択肢や操作待ち画面はそのまま描画させる（`?autoplay=shot`）
  const url = req.title ? `${root}/?autostart=1${lang}` : `${root}/?start=${encodeURIComponent(target)}&skip=${skip}&autostart=1&autoplay=shot${lang}`;
  const page = await provider.open(url, project.screen);
  try {
    if (req.title) await untilReady(page, page.waitFor(() => window.__liminalia?.screen().mode === "title", null, 90_000), 90);
    else {
      await untilReady(page, page.waitFor((n) => !!window.__liminalia?.shotState?.(n), skip, 90_000), 90);
      const state = await page.evaluate((n) => window.__liminalia?.shotState?.(n) ?? null, skip);
      if (state && "blocked" in state) throw new StudioError(422, `${skip} ページ目より前の選択肢で止まりました（撮影時は選択肢を自動で選びません）。選択肢の画面はその前のラベルからページ送りを指定せずに、選んだ先はジャンプ先のラベルから撮影してください`);
    }
    await page.waitFor(() => window.__liminalia?.shotReady?.() !== false, null, 60_000).catch(() => undefined);
    await page.evaluate(async () => {
      await document.fonts.ready;
      for (const a of document.getAnimations()) {
        try {
          a.finish();
        } catch {
          // 無限ループのアニメーションは強制完了させない
        }
      }
      await Promise.all([...document.images].map((img) => (img.complete ? null : img.decode().catch(() => null))));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }, null);
    return await page.screenshot();
  } finally {
    await page.close().catch(() => undefined);
  }
}

/** ページ準備完了を待機し、タイムアウト時はページの診断状態（`describePage`）を添えた統一エラーメッセージを投げる。 */
async function untilReady(page: BrowserPage, wait: Promise<void>, seconds: number): Promise<void> {
  try {
    await wait;
  } catch {
    console.error(`Studio: ${seconds} 秒待っても、ページが用意できません`, await describePage(page));
    throw new Error(`${seconds} 秒待っても、ページが用意できません`);
  }
}
