import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { chromium, type Page } from "playwright-core";
import { loadProject, projectFlow } from "@liminalia/project";
import { containedPath, within } from "@liminalia/project/contained-path";
import { removeStoreEntry } from "@liminalia/project/store-dir";
import { findChromium } from "../chromium.ts";
import { writeProgress } from "../english-output.ts";
import { startPlayerServer } from "../web.ts";

export interface RegressOptions {
  /** 現在のスクリーンショットでベースライン画像を更新する（比較せず上書き保存する）。 */
  update: boolean;
  /** 差分ありと判定する不一致ピクセル率のしきい値（%）。 */
  threshold: number;
  /** シーン ID にこの部分文字列を含むシーンのみ撮影・比較する。 */
  only?: string;
  /** スクリーンショットと差分画像の保存先ディレクトリ（既定は .liminalia/regress）。 */
  dir?: string;
  /** 各シーンの先頭から撮影するページ数（既定は 1）。 */
  pages?: number;
}

/**
 * lim regress [プロジェクト] [--update] [--threshold 0.05] [--pages 1] [--only 文字列] [--dir フォルダ]
 * 全分岐のビジュアルリグレッションテストを実行する。
 * - フローチャート上の各シーン（選択肢の分岐先や合流点）の先頭から pages ページ分のスクリーンショットを撮影し（アニメーションを完了・停止させて決定論的に描画）、ベースライン（<dir>/baseline）と比較する。
 * - 不一致ピクセル率が threshold % を超えたシーンを報告し、差分箇所を赤く強調した画像を <dir>/diff に出力する。
 * - ベースラインが存在しない新規シーンはベースラインとして保存し、--update 指定時は全シーンを現在の描画結果で更新する。
 * - 差分が検出されたシーンが 1 つでもあれば終了コード 1 を返す（CI での検知用）。
 */
export async function runRegress(dirArg: string, o: RegressOptions): Promise<boolean> {
  const project = loadProject(dirArg);
  const flow = await projectFlow(project);
  const scenes = flow.scenes.filter((s) => s.anchor && (!o.only || s.id.includes(o.only)));
  const { root, current, baseline, diff } = prepareRegressDirs(project.root, o.dir);
  const fileOf = (id: string) => `${id.replace(/[#/\\:*?"<>|]/g, "_")}.png`;

  const { server, gameUrl: url } = await startPlayerServer(project, 0, true);
  const browser = await chromium.launch({ executablePath: findChromium(), args: ["--mute-audio"] });
  const changed: { id: string; ratio: number }[] = [];
  const added: string[] = [];
  const failed: { id: string; error: string }[] = [];
  const names = new Set<string>();
  try {
    const page = await browser.newPage({ viewport: { width: project.screen.width, height: project.screen.height } });
    for (const [i, scene] of scenes.entries()) {
      writeProgress(`撮影 ${i + 1} / ${scenes.length} ${scene.id.slice(0, 40).padEnd(40)}`);
      let shots: string[];
      try {
        shots = await shoot(page, url, scene.id, Math.max(1, o.pages ?? 1), (n) => join(current, n === 1 ? fileOf(scene.id) : fileOf(`${scene.id}~${n}`)));
      } catch (e) {
        failed.push({ id: scene.id, error: e instanceof Error ? e.message.split("\n")[0]! : String(e) });
        continue;
      }
      for (const shot of shots) {
        const name = shot.slice(current.length + 1);
        names.add(name);
        const label = name.replace(/\.png$/, "");
        const base = join(baseline, name);
        dropLink(base);
        if (o.update || !existsSync(base)) {
          if (!existsSync(base)) added.push(label);
          copyFileSync(shot, base);
          continue;
        }
        const r = await compare(page, readFileSync(base), readFileSync(shot));
        if (r.ratio * 100 > o.threshold) {
          changed.push({ id: label, ratio: r.ratio });
          writeFileSync(join(diff, name), r.diff);
        }
      }
    }
    process.stdout.write("\n");
  } finally {
    await browser.close();
    await server.close();
  }
  // 現在のシナリオから削除されたシーンのベースライン画像を整理する
  if (!o.only && failed.length === 0) pruneBaseline(baseline, names);

  const where = relative(process.cwd(), root) || ".";
  console.log(`${scenes.length} シーンを撮影しました（${where}）`);
  if (o.update) console.log("現在のスクリーンショットを基準にしました");
  if (added.length) console.log(`新しいシーン（基準に追加）: ${added.length}`);
  for (const f of failed) console.log(`撮影できなかったシーン: ${f.id}（${f.error}）`);
  if (changed.length) {
    console.log(`見た目が変わったシーン: ${changed.length}（差分を赤で示した画像は ${relative(process.cwd(), diff)}）`);
    for (const c of changed.sort((a, b) => b.ratio - a.ratio)) console.log(`  ${c.id}  ${(c.ratio * 100).toFixed(2)}%`);
  } else if (!o.update) console.log("見た目が変わったシーンはありません");
  return changed.length === 0 && failed.length === 0;
}

/**
 * リグレッションテスト用の出力ディレクトリ（root および配下の current, baseline, diff）を準備する。current と diff は既存の内容を削除して再作成する。
 * シンボリックリンク経由でプロジェクト外のファイルが削除・上書きされるのを防ぐため、以下の検証を行う:
 * - 保存先がプロジェクト内の場合: プロジェクトルートから current / baseline / diff までの全階層がシンボリックリンクでない実ディレクトリ（未作成階層は可）であり、解決先もプロジェクト内であることを確認する。
 * - --dir でプロジェクト外が指定された場合: ユーザー指定の root から current / baseline / diff までの階層がシンボリックリンクでないことを確認する。
 * 条件を満たさない場合はファイルを一切削除せずエラーにする。
 */
export function prepareRegressDirs(projectRoot: string, dir?: string): { root: string; current: string; baseline: string; diff: string } {
  const root = resolve(projectRoot, dir ?? ".liminalia/regress");
  const [current, baseline, diff] = (["current", "baseline", "diff"] as const).map((kind) => join(root, kind)) as [string, string, string];
  for (const d of [current, baseline, diff]) {
    const usable = within(projectRoot, d) ? realDirsBelow(projectRoot, d) && containedPath(projectRoot, d) : realDirsBelow(root, d);
    if (!usable) throw new Error(`スクリーンショットの保存先がリンクかファイルになっているので使えません: ${relative(process.cwd(), d) || "."}`);
  }
  removeStoreEntry(current);
  removeStoreEntry(diff);
  for (const d of [current, baseline, diff]) mkdirSync(d, { recursive: true });
  return { root, current, baseline, diff };
}

/** base から path へ至る各階層がすべてシンボリックリンクでない実ディレクトリか検証する（未作成の階層以降は検証しない）。 */
function realDirsBelow(base: string, path: string): boolean {
  let at = resolve(base);
  for (const part of relative(at, resolve(path)).split(sep).filter(Boolean)) {
    at = join(at, part);
    const st = lstatSync(at, { throwIfNoEntry: false });
    if (!st) return true;
    if (st.isSymbolicLink() || !st.isDirectory()) return false;
  }
  return true;
}

/** 対象パスがシンボリックリンクであればリンク自体を削除する（リンク先の読み取りや上書きを防ぐため）。 */
export function dropLink(path: string): void {
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(path);
}

/** 現在のシナリオに存在しないシーンのベースラインファイルを削除する（サブディレクトリは残し、シンボリックリンクはリンク自体のみ削除する）。 */
export function pruneBaseline(baseline: string, names: ReadonlySet<string>): void {
  for (const e of readdirSync(baseline, { withFileTypes: true })) if (!names.has(e.name) && !e.isDirectory()) unlinkSync(join(baseline, e.name));
}

/** シーンの先頭から開始し、count ページ分それぞれテキスト表示完了・アニメーション停止状態でスクリーンショットを撮影して保存先パス配列を返す。 */
async function shoot(page: Page, url: string, target: string, count: number, out: (n: number) => string): Promise<string[]> {
  await page.goto(`${url}?start=${encodeURIComponent(target)}&autostart=1`);
  await page.waitForFunction(() => !!window.__liminalia?.system, null, { timeout: 60_000 });
  await page.evaluate(() => window.__liminalia!.system.updateSettings?.({ reduceShake: true, reduceFlash: true, textSpeed: 0 }));
  const files: string[] = [];
  for (let n = 1; n <= count; n++) {
    if (n > 1) {
      const done = await page.evaluate(() => window.__liminalia!.ended || window.__liminalia!.system.status?.choosing === true);
      if (done) break;
      await page.evaluate(() => window.__liminalia!.host.advance());
    }
    await page.waitForFunction(
      (want) => {
        const l = window.__liminalia;
        return !!l && (l.ended || (l.pages() >= want && l.host.waiting) || l.system.status?.choosing === true);
      },
      n,
      { timeout: 30_000 },
    );
    await settle(page);
    const file = out(n);
    await page.screenshot({ path: file });
    files.push(file);
  }
  return files;
}

/** 撮影前に shotReady の解除を待機し、CSS アニメーションを完了・停止させ、開発用ステータス表示を非表示にする。 */
async function settle(page: Page): Promise<void> {
  // shotReady 待機がタイムアウトした場合は現在の状態のまま撮影に進む
  await page.waitForFunction(() => window.__liminalia?.shotReady?.() !== false, null, { timeout: 30_000 }).catch(() => undefined);
  await page.waitForTimeout(300);
  await page.evaluate(() =>
    document.getAnimations().forEach((a) => {
      try {
        a.finish();
      } catch {
        // finish() できない無限ループアニメーション等は pause() で一時停止させる
        a.pause();
      }
    }),
  );
  // 開発用の現在位置ステータス表示をスクリーンショットに写らないよう隠す
  await page.evaluate(() => document.querySelector<HTMLElement>(".status")?.style.setProperty("visibility", "hidden"));
}

/** ブラウザ内の Canvas を用いて 2 枚の PNG 画像をピクセル比較し、不一致ピクセル率と差分箇所を赤く強調した PNG バッファを返す。 */
async function compare(page: Page, a: Buffer, b: Buffer): Promise<{ ratio: number; diff: Buffer }> {
  // tsx が注入する関数名ヘルパー（__name）がブラウザコンテキストで未定義エラーになるのを避けるため、評価式を文字列で渡す
  const r = (await page.evaluate(`(async () => {
    const load = (src) => new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = reject; img.src = src; });
    const [ia, ib] = await Promise.all([load(${JSON.stringify(`data:image/png;base64,${a.toString("base64")}`)}), load(${JSON.stringify(`data:image/png;base64,${b.toString("base64")}`)})]);
    const w = Math.max(ia.width, ib.width), h = Math.max(ia.height, ib.height);
    const read = (img) => { const c = document.createElement("canvas"); c.width = w; c.height = h; const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(img, 0, 0); return { c, g, d: g.getImageData(0, 0, w, h) }; };
    const A = read(ia), B = read(ib);
    const out = B.g.createImageData(w, h);
    let differ = 0;
    for (let i = 0; i < A.d.data.length; i += 4) {
      const delta = Math.abs(A.d.data[i] - B.d.data[i]) + Math.abs(A.d.data[i + 1] - B.d.data[i + 1]) + Math.abs(A.d.data[i + 2] - B.d.data[i + 2]);
      const hit = delta > 48;
      if (hit) differ++;
      out.data[i] = hit ? 255 : B.d.data[i] * 0.3;
      out.data[i + 1] = hit ? 0 : B.d.data[i + 1] * 0.3;
      out.data[i + 2] = hit ? 0 : B.d.data[i + 2] * 0.3;
      out.data[i + 3] = 255;
    }
    B.g.putImageData(out, 0, 0);
    return { ratio: differ / (w * h), diff: B.c.toDataURL("image/png") };
  })()`)) as { ratio: number; diff: string };
  return { ratio: r.ratio, diff: Buffer.from(r.diff.replace(/^data:image\/png;base64,/, ""), "base64") };
}
