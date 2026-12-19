import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projectFlow, type Project } from "@liminalia/project";
import type { RegressEvent, RegressResult } from "../protocol.ts";
import type { BrowserPage, BrowserProvider } from "./browser.ts";
import { inspectScreenLayout } from "@liminalia/editor/screen-layout";
import { removeStoreEntry, requireStoreDir, storeDir } from "./store-dir.ts";
import { StudioError } from "./workspace.ts";

/**
 * Studio のビジュアルリグレッション検査（POST /regress、`lim regress` と同一の保存先・判定基準）。
 * フローチャート上の各シーンについて、シーン先頭から 1 ページ目の表示完了時点（トランジション短縮・アニメーション停止状態）を撮影し、ベースライン画像（`.liminalia/regress/baseline`）と比較する。
 * 差分ピクセル率が `threshold` % を超えたシーンを検出し、差分箇所を赤く強調した画像を `.liminalia/regress/diff` に出力する。
 * ベースライン未作成のシーンは新規ベースラインとして保存し、`update: true` の場合は現在の撮影画像でベースラインを更新する。
 * `.liminalia/regress` や各サブディレクトリがシンボリックリンクの場合は一切読み書きしない（./store-dir.ts）。
 */

export const REGRESS_DIR = ".liminalia/regress";
const KINDS = ["baseline", "current", "diff"] as const;

/** シーン ID からリグレッション画像ファイル名を生成する（`lim regress` と同一規則）。 */
export const regressFileOf = (id: string) => `${id.replace(/[#/\\:*?"<>|]/g, "_")}.png`;

/** リグレッション画像（`baseline`・`current`・`diff`）を読み取る（未存在・ディレクトリ外・シンボリックリンクは 404）。 */
export function readRegressImage(project: Project, kind: string, name: string): Buffer {
  if (!(KINDS as readonly string[]).includes(kind) || !/^[^/\\]+\.png$/.test(name)) throw new StudioError(404, "画像がありません");
  const dir = storeDir(project.root, REGRESS_DIR, kind);
  if (dir === null) throw new StudioError(404, "画像がありません");
  const path = join(dir, name);
  if (lstatSync(path, { throwIfNoEntry: false })?.isFile() !== true) throw new StudioError(404, "画像がありません");
  return readFileSync(path);
}

export async function* regressEvents(o: { provider: BrowserProvider; base: string; project: Project; update: boolean; threshold: number; signal: AbortSignal }): AsyncGenerator<RegressEvent> {
  const queue: RegressEvent[] = [];
  let wake: (() => void) | null = null;
  let finished = false;
  let failure: unknown = null;
  const push = (e: RegressEvent) => {
    queue.push(e);
    wake?.();
  };
  const job = run(o, push)
    .catch((e: unknown) => {
      if (!o.signal.aborted) failure = e;
    })
    .finally(() => {
      finished = true;
      wake?.();
    });
  try {
    for (;;) {
      const next = queue.shift();
      if (next) {
        yield next;
        continue;
      }
      if (finished) break;
      await new Promise<void>((r) => (wake = r));
      wake = null;
    }
    if (failure) throw failure;
  } finally {
    await job;
  }
}

async function run(o: { provider: BrowserProvider; base: string; project: Project; update: boolean; threshold: number; signal: AbortSignal }, push: (e: RegressEvent) => void): Promise<void> {
  const { project } = o;
  const flow = await projectFlow(project);
  const scenes = flow.scenes.filter((s) => s.anchor);
  const [baseline, current, diff] = KINDS.map((kind) => requireStoreDir(project.root, REGRESS_DIR, kind)) as [string, string, string];
  removeStoreEntry(current);
  removeStoreEntry(diff);
  for (const d of [current, baseline, diff]) mkdirSync(d, { recursive: true });
  const result: RegressResult = { scenes: scenes.length, changed: [], added: [], failed: [], layout: [], updated: o.update };
  const names = new Set<string>();
  for (const [i, scene] of scenes.entries()) {
    if (o.signal.aborted) return;
    push({ type: "progress", done: i, total: scenes.length, scene: scene.id });
    const name = regressFileOf(scene.id);
    const base = join(baseline, name);
    // 既存のベースラインファイルがシンボリックリンクの場合はリンク自体を削除してから書き込む
    if (lstatSync(base, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(base);
    let page: BrowserPage | null = null;
    try {
      page = await o.provider.open(`${o.base.replace(/\/$/, "")}/?start=${encodeURIComponent(scene.id)}&autostart=1`, project.screen);
      const shot = await shoot(page);
      const issues = await page.evaluate(inspectScreenLayout, null);
      if (issues.length) result.layout!.push({ scene: scene.id, issues });
      names.add(name);
      writeFileSync(join(current, name), shot);
      if (o.update || !existsSync(base)) {
        if (!existsSync(base)) result.added.push(scene.id);
        copyFileSync(join(current, name), base);
        continue;
      }
      // 画像比較も撮影に使ったブラウザページ上の Canvas で実行する（デスクトップ版の Electron プロバイダが開発サーバー URL のみを開く仕様に合わせるため）
      const r = await compareImages(page, readFileSync(base), shot);
      if (r.ratio * 100 > o.threshold) {
        result.changed.push({ scene: scene.id, file: name, ratio: r.ratio });
        writeFileSync(join(diff, name), r.diff);
      }
    } catch (e) {
      console.error(`Studio: regress (${scene.id})`, e);
      const first = e instanceof Error ? e.message.split("\n")[0]! : String(e);
      result.failed.push({ scene: scene.id, error: /[\u3040-\u30ff\u4e00-\u9fff]/.test(first) ? first : "ページを時間内に表示できませんでした" });
    } finally {
      await page?.close().catch(() => undefined);
    }
  }
  // 全シーンの撮影に成功した場合、現在のシナリオから削除された旧シーンのベースライン画像を掃除する
  if (result.failed.length === 0) {
    for (const f of readdirSync(baseline)) {
      // サブディレクトリは削除せず、シンボリックリンクはリンク自体のみを削除する
      if (!names.has(f) && lstatSync(join(baseline, f)).isDirectory() === false) unlinkSync(join(baseline, f));
    }
  }
  result.changed.sort((a, b) => b.ratio - a.ratio);
  push({ type: "done", result });
}

/** シーンの 1 ページ目が表示完了した状態を撮影する（演出時間を短縮し、アニメーション停止・開発用オーバーレイ非表示の状態でキャプチャ）。 */
async function shoot(page: BrowserPage): Promise<Buffer> {
  await page.waitFor(() => !!window.__liminalia?.system, null, 60_000);
  await page.evaluate(() => window.__liminalia!.system.updateSettings?.({ reduceShake: true, reduceFlash: true, textSpeed: 0 }), null);
  await page.waitFor(
    () => {
      const l = window.__liminalia;
      return !!l && (l.ended || (l.pages() >= 1 && l.host.waiting) || l.system.status?.choosing === true);
    },
    null,
    30_000,
  );
  await page.waitFor(() => window.__liminalia?.shotReady?.() !== false, null, 30_000).catch(() => undefined);
  await new Promise((r) => setTimeout(r, 300));
  await page.evaluate(() => {
    for (const a of document.getAnimations()) {
      try {
        a.finish();
      } catch {
        a.pause();
      }
    }
    document.querySelector<HTMLElement>(".status")?.style.setProperty("visibility", "hidden");
  }, null);
  return page.screenshot();
}

/**
 * 2 枚の PNG 画像をページ内 Canvas でピクセル比較し、不一致ピクセル割合と赤色強調した差分 PNG を返す（`lim regress` と同一基準）。
 * バンドラが挿入する名前ヘルパー（`__name` 等）がブラウザコンテキストで未定義エラーにならないよう、evaluate 内には名前付き内部関数を書かない。
 */
async function compareImages(page: BrowserPage, a: Buffer, b: Buffer): Promise<{ ratio: number; diff: Buffer }> {
  {
    const r = await page.evaluate(
      async (src: { a: string; b: string }) => {
        const loaded = await Promise.all(
          [src.a, src.b].map(
            (url) =>
              new Promise<HTMLImageElement>((ok, ng) => {
                const img = new Image();
                img.onload = () => ok(img);
                img.onerror = ng;
                img.src = url;
              }),
          ),
        );
        const w = Math.max(loaded[0]!.width, loaded[1]!.width);
        const h = Math.max(loaded[0]!.height, loaded[1]!.height);
        const pixels = loaded.map((img) => {
          const c = document.createElement("canvas");
          c.width = w;
          c.height = h;
          const g = c.getContext("2d", { willReadFrequently: true })!;
          g.drawImage(img, 0, 0);
          return { c, g, d: g.getImageData(0, 0, w, h) };
        });
        const A = pixels[0]!;
        const B = pixels[1]!;
        const out = B.g.createImageData(w, h);
        let differ = 0;
        for (let i = 0; i < A.d.data.length; i += 4) {
          const delta = Math.abs(A.d.data[i]! - B.d.data[i]!) + Math.abs(A.d.data[i + 1]! - B.d.data[i + 1]!) + Math.abs(A.d.data[i + 2]! - B.d.data[i + 2]!);
          const hit = delta > 48;
          if (hit) differ++;
          out.data[i] = hit ? 255 : B.d.data[i]! * 0.3;
          out.data[i + 1] = hit ? 0 : B.d.data[i + 1]! * 0.3;
          out.data[i + 2] = hit ? 0 : B.d.data[i + 2]! * 0.3;
          out.data[i + 3] = 255;
        }
        B.g.putImageData(out, 0, 0);
        return { ratio: differ / (w * h), diff: B.c.toDataURL("image/png") };
      },
      { a: `data:image/png;base64,${a.toString("base64")}`, b: `data:image/png;base64,${b.toString("base64")}` },
    );
    return { ratio: r.ratio, diff: Buffer.from(r.diff.replace(/^data:image\/png;base64,/, ""), "base64") };
  }
}
