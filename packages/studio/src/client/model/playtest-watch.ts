import type { PlaytestChoice, PlaytestPage, PlaytestReaction, PlaytestRun } from "@liminalia/editor/playtest-types";

/**
 * AI テストプレイの観戦プレビュー（agent-playtest-view のリプレイ再生）におけるフレーム列と表示時間計算（UI 非依存の純粋関数）。
 * 1 フレームは「ページ＋その反応」または「AI が選んだ選択肢（直前ページの画面上にオーバーレイ表示）」を表す。
 * 選択肢の before は読了順で直前のページ（進行番号表示用）、over は巻き戻し再選択時に重ねる実際の背景ページを指す。
 */
export type WatchFrame =
  | { kind: "page"; page: PlaytestPage; reactions: PlaytestReaction[] }
  | { kind: "choice"; choice: PlaytestChoice; before: PlaytestPage | null; over?: PlaytestPage | null };

type WatchSource = Pick<PlaytestRun, "pages" | "reactions" | "choices" | "turns" | "retries">;

/** リプレイ再生速度の段階。 */
export const WATCH_SPEEDS = ["slow", "normal", "fast"] as const;
export type WatchSpeed = (typeof WATCH_SPEEDS)[number];

/** AI の応答が完了している最終ページ番号を返す（応答待機中ターンのページは含めない）。 */
export function answeredUpto(run: Pick<PlaytestRun, "turns">): number {
  let max = 0;
  for (const t of run.turns) if (t.from <= t.to && t.to > max) max = t.to;
  return max;
}

/**
 * リプレイ再生用のフレーム配列を読了順に構築する（AI 応答完了ページまでと、その間に選ばれた選択肢）。
 * 応答待機中ターンのページはまだ反応が無いため含めず（再生が追いついた時点で「思考中」を表示）、
 * バッドエンドから巻き戻して選び直した選択肢はバッドエンド画面ではなく元の選択肢直前のページ（over）に重ねて表示する。
 */
export function watchFrames(run: WatchSource): WatchFrame[] {
  const upto = answeredUpto(run);
  const byPage = new Map<number, PlaytestReaction[]>();
  for (const r of run.reactions) {
    if (r.page > upto) continue;
    const list = byPage.get(r.page);
    if (list) list.push(r);
    else byPage.set(r.page, [r]);
  }
  const after = new Map<number, PlaytestChoice[]>();
  for (const c of run.choices) {
    if (c.after > upto) continue;
    const list = after.get(c.after);
    if (list) list.push(c);
    else after.set(c.after, [c]);
  }
  // 巻き戻し後に再選択された選択肢と、元の選択肢が表示された直前ページ番号の対応マップを構築
  const redo = new Map<PlaytestChoice, number>();
  for (const x of run.retries ?? []) {
    const first = run.choices[x.back];
    const again = run.choices[x.choices];
    if (first && again && again.file === first.file && again.line === first.line) redo.set(again, first.after);
  }
  const byN = redo.size > 0 ? new Map(run.pages.map((p) => [p.n, p] as const)) : null;
  const out: WatchFrame[] = [];
  let before: PlaytestPage | null = null;
  const choicesAt = (n: number) => {
    for (const c of after.get(n) ?? []) {
      const first = redo.get(c);
      out.push({ kind: "choice", choice: c, before, ...(first === undefined ? {} : { over: byN?.get(first) ?? null }) });
    }
  };
  choicesAt(0);
  for (const p of run.pages) {
    if (p.n > upto) break;
    out.push({ kind: "page", page: p, reactions: byPage.get(p.n) ?? [] });
    before = p;
    choicesAt(p.n);
  }
  return out;
}

/** フレームに対応するページ番号（「N / M ページ」の N。選択肢は直前ページ番号、先頭選択肢開始時は 0）。 */
export function framePage(frame: WatchFrame): number {
  return frame.kind === "page" ? frame.page.n : (frame.before?.n ?? 0);
}

/** フレームの背景ステージ描画に使うページを返す（選択肢フレームは over または before、先頭選択肢開始時は null）。 */
export function frameStill(frame: WatchFrame): PlaytestPage | null {
  return frame.kind === "page" ? frame.page : frame.over !== undefined ? frame.over : frame.before;
}

/** このフレームで AI にスクリーンショット画像が渡された（seen=true）かどうか。 */
export function frameSeen(frame: WatchFrame): boolean {
  return frame.kind === "page" ? frame.page.seen === true : frame.choice.seen === true;
}

/** 指定ページ番号に対応するフレームインデックスを二分探索で返す（完全一致が無ければ直前の最近傍フレーム、空なら 0）。 */
export function frameOfPage(frames: readonly WatchFrame[], page: number): number {
  let lo = 0;
  let hi = frames.length - 1;
  let best = 0;
  // ページ番号は単調非減少（選択肢は直前ページと同番号）のため、同番号が並ぶ場合はページ本体のフレームを優先する
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (framePage(frames[mid]!) <= page) {
      best = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  for (let i = best; i >= 0 && framePage(frames[i]!) === framePage(frames[best]!); i--) if (frames[i]!.kind === "page") return i;
  return best;
}

/**
 * 「最新へ」ボタンでジャンプするフレームインデックスを返す（最後に AI 応答が届いたターンの先頭ページ、選択肢のみのターンなら末尾の選択肢）。未応答時は 0。
 */
export function latestFrame(frames: readonly WatchFrame[], run: Pick<PlaytestRun, "turns">): number {
  if (frames.length === 0) return 0;
  const last = run.turns.at(-1);
  if (!last) return 0;
  if (last.from <= last.to) return frameOfPage(frames, last.from);
  // ページを含まないターン（選択肢のみまたは総評のみ）の場合は直近の選択肢フレームへ移動する
  for (let i = frames.length - 1; i >= 0; i--) if (frames[i]!.kind === "choice") return i;
  return frames.length - 1;
}

const SPEED_RATE: Record<WatchSpeed, number> = { slow: 1.6, normal: 1, fast: 0.45 };

/** 1 フレームの表示時間（ミリ秒）を本文と反応コメントの文字数から算出し、再生速度倍率を掛ける（標準速度で最大 14 秒に制限）。 */
export function frameDelay(frame: WatchFrame, speed: WatchSpeed): number {
  let ms: number;
  if (frame.kind === "page") {
    ms = 900 + [...frame.page.text].length * 55;
    if (frame.reactions.length > 0) ms += 1600 + frame.reactions.reduce((n, r) => n + [...r.text].length, 0) * 40;
  } else {
    ms = 2400 + [...frame.choice.options.join(""), ...frame.choice.reason].length * 40;
  }
  return Math.round(Math.min(ms, 14_000) * SPEED_RATE[speed]);
}

/** ステージ静止画データの構築関数（開発サーバーが AI 読者に渡すスクリーンショットと共通のロジック）。 */
export { stillOf } from "../../model/playtest-still.ts";
