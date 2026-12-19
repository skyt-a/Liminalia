/**
 * スクリーンショットの差分比較（same-look.ts）で除外する動的領域と、パーティクル領域を撮影直前の DOM から検出する。
 * - moving: 無限ループでアニメーションしている小さな要素（クリック待ちアイコンの点滅、スピナーなど）。
 *   画面全体の演出まで除外すると実際の表示変化を見落とすため、64px 以下の要素のみ対象とする。
 * - times: 日時・相対時刻テキスト（変更履歴、ごみ箱、コメント、セーブ、実績の「今日 14:20:13」「2026/11/20 14:28」「3 分前」など）。
 *   Studio の履歴やごみ箱はサーバー時刻を使うためページの時計固定だけでは揃わず、桁数変化で同一行の後続（右寄せ・中央寄せでは前方）の文字位置もずれるため行内の影響範囲ごと除外する。
 * - typing: 1文字ずつ表示アニメーション中の本文（.ch 要素）。撮影タイミングで表出文字数が変わるため、テキストコンテナ全体と末尾のクリック待ちアイコン領域を除外する。
 * - particles: パーティクル演出（雨・雪など @particles の canvas.lim-particles）。ステージ全体にランダム配置されるため、パーティクル非表示画像との比較用に領域を記録する。
 */
import type { Page } from "playwright-core";

export type Box = { x: number; y: number; width: number; height: number };

export interface Unstable {
  moving: Box[];
  times: Box[];
  typing: Box[];
  particles: Box[];
}

/** アニメーション除外対象とする要素サイズの上限（CSS px。クリック待ちアイコンは約 20px）。 */
const SMALL = 64;

/** 時刻テキストの正規表現。直前に日付表記（今日、昨日、11月19日、2026/11/19 など）があれば併せて含める。 */
const CLOCK = String.raw`\d{1,2}:\d{2}(?::\d{2})?(?:\s?[AP]M)?`;
const DAY = String.raw`(?:今日|昨日|Today|Yesterday|(?:\d{4}年)?\d{1,2}月\d{1,2}日|(?:\d{4}[/-])?\d{1,2}[/-]\d{1,2})`;
export const TIME_TEXT = new RegExp(String.raw`(?:${DAY}\s*)?${CLOCK}|\d{4}/\d{1,2}/\d{1,2}|\d+\s?(?:秒前|分前|時間前)|たった今|just now|\d+ (?:sec|min|h) ago`, "g");

/** 文字列内に含まれる日時表記の一覧（開始インデックスと一致文字列）を返す。 */
export function timeSpans(text: string): { at: number; text: string }[] {
  return [...text.matchAll(new RegExp(TIME_TEXT.source, "g"))].map((m) => ({ at: m.index, text: m[0] }));
}

/**
 * 撮影ごとに変化する動的要素の領域をページ座標（CSS px）で返す。
 * ゲームプレビュー（iframe 子フレーム）内の要素も、フレームのオフセットと表示倍率を掛けてメインページの座標系へ変換する。
 */
export async function unstableBoxes(page: Page): Promise<Unstable> {
  const out: Unstable = { moving: [], times: [], typing: [], particles: [] };
  for (const frame of page.frames()) {
    let at = { x: 0, y: 0, scale: 1 };
    if (frame !== page.mainFrame()) {
      // 非表示のフレームや破棄途中のフレームはスキップする
      const box = await frame
        .frameElement()
        .then((el) => el.boundingBox())
        .catch(() => null);
      const inner = await frame.evaluate(() => window.innerWidth).catch(() => 0);
      if (!box || !inner) continue;
      at = { x: box.x, y: box.y, scale: box.width / inner };
    }
    const found = await frame
      .evaluate(
        ({ small, time }) => {
          // ブラウザコンテキスト内で実行される関数。tsx が注入する __name ヘルパーがページ側に存在せず ReferenceError になるのを防ぐため、内部で名前付き関数宣言を使わない
          type R = { x: number; y: number; width: number; height: number };
          const res: { moving: R[]; times: R[]; typing: R[]; particles: R[] } = { moving: [], times: [], typing: [], particles: [] };
          const typing = new Set<Element>();
          for (const a of document.getAnimations()) {
            if (a.playState !== "running") continue;
            const target = (a.effect as KeyframeEffect | null)?.target;
            if (!(target instanceof Element)) continue;
            // 文字送りアニメーション途中の文字（.ch は1文字単位のラッパー要素で、その親または祖父母が本文コンテナ）
            if (a.effect?.getTiming().iterations !== Infinity) {
              if (target.classList.contains("ch")) typing.add(target.parentElement?.parentElement ?? target.parentElement ?? target);
              continue;
            }
            const r = target.getBoundingClientRect();
            if (r.width === 0 || r.height === 0 || r.width > small || r.height > small) continue;
            // アニメーションによる位置揺れや拡縮を見込んで、要素の上下左右にサイズの半分ずつ余白を広げる
            res.moving.push({ x: r.x - r.width / 2, y: r.y - r.height / 2, width: r.width * 2, height: r.height * 2 });
          }
          for (const box of typing) {
            const chars = [...box.querySelectorAll(".ch")].map((c) => c.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
            if (chars.length === 0) continue;
            const left = Math.min(...chars.map((r) => r.left));
            const top = Math.min(...chars.map((r) => r.top));
            const right = Math.max(...chars.map((r) => r.right));
            const bottom = Math.max(...chars.map((r) => r.bottom));
            const h = Math.max(...chars.map((r) => r.height));
            // 文字の縁および表示完了後に末尾へ現れるクリック待ちアイコンの領域を含めるよう余白を広げる
            res.typing.push({ x: left - h / 2, y: top - h / 2, width: right - left + h * 3, height: bottom - top + h });
          }
          const re = new RegExp(time, "g");
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          const range = document.createRange();
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const text = node.nodeValue ?? "";
            if (!/\d|たった今|just now/.test(text)) continue;
            re.lastIndex = 0;
            // 時刻の桁数変化で同一行の後続文字（右寄せ・中央寄せでは前方の文字も）がずれるため、親のブロック要素と text-align を調べる
            let block = node.parentElement;
            while (block && getComputedStyle(block).display.startsWith("inline")) block = block.parentElement;
            const align = block ? getComputedStyle(block).textAlign : "start";
            for (let m = re.exec(text); m; m = re.exec(text)) {
              range.setStart(node, m.index);
              range.setEnd(node, m.index + m[0].length);
              const around = document.createRange();
              if (block) {
                if (align === "center" || align === "right" || align === "end") around.setStart(block, 0);
                else around.setStart(node, m.index);
                around.setEnd(block, block.childNodes.length);
              }
              const line = block ? [...around.getClientRects()] : [];
              for (const r of range.getClientRects()) {
                if (r.width === 0 || r.height === 0) continue;
                let left = r.left;
                let right = r.right;
                // 同じ視覚行（垂直中央が近い範囲）に並ぶ文字まで矩形を広げる
                for (const o of line) {
                  if (o.width === 0 || Math.abs(o.top + o.height / 2 - (r.top + r.height / 2)) > r.height / 2) continue;
                  left = Math.min(left, o.left);
                  right = Math.max(right, o.right);
                }
                // 時刻の桁数差（9:05 と 14:05 など）による幅変化を吸収するため、左右に 1.5 文字分ずつ広げる
                res.times.push({ x: left - r.height * 1.5, y: r.y - r.height * 0.2, width: right - left + r.height * 3, height: r.height * 1.4 });
              }
            }
          }
          for (const c of document.querySelectorAll("canvas.lim-particles")) {
            const r = c.getBoundingClientRect();
            if (r.width > 0 && r.height > 0) res.particles.push({ x: r.x, y: r.y, width: r.width, height: r.height });
          }
          return res;
        },
        { small: SMALL, time: TIME_TEXT.source },
      )
      .catch((e: Error) => {
        // 撮影中に閉じられたフレームは無視し、それ以外の評価エラーはログに出力する（無言で除外領域が空になると動的要素の揺れが差分扱いになるため）
        if (!frame.isDetached()) console.log(`  比べない所を求められませんでした（${frame.url().slice(0, 80)}）: ${e.message.split("\n")[0]}`);
        return null;
      });
    if (!found) continue;
    const place = (r: Box): Box => ({ x: at.x + r.x * at.scale, y: at.y + r.y * at.scale, width: r.width * at.scale, height: r.height * at.scale });
    for (const kind of ["moving", "times", "typing", "particles"] as const) out[kind].push(...found[kind].map(place));
  }
  return out;
}

/** ループアニメーション中の小要素の領域一覧を返す（unstableBoxes の moving）。 */
export async function movingBoxes(page: Page): Promise<Box[]> {
  return (await unstableBoxes(page)).moving;
}

/** 全フレーム内のパーティクル用キャンバス（canvas.lim-particles）の表示・非表示を切り替える。 */
export async function hideParticles(page: Page, hidden: boolean): Promise<void> {
  for (const frame of page.frames()) {
    await frame
      .evaluate((h) => {
        for (const c of document.querySelectorAll<HTMLElement>("canvas.lim-particles")) c.style.visibility = h ? "hidden" : "";
      }, hidden)
      // 処理中に閉じられたフレームのエラーは無視する
      .catch(() => undefined);
  }
}

/** ページ座標系（CSS px）の矩形配列を、切り出し領域 clip から幅 width px にリサイズされた出力画像上のピクセル座標系へ変換する。 */
export function toImage(boxes: Box[], clip: Box, width: number): Box[] {
  const k = width / clip.width;
  return boxes.map((b) => ({ x: Math.floor((b.x - clip.x) * k), y: Math.floor((b.y - clip.y) * k), width: Math.ceil(b.width * k) + 1, height: Math.ceil(b.height * k) + 1 }));
}
