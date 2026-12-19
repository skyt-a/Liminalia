import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import type { ProfileEvent, ProfileReport, ProfileSample } from "../protocol.ts";
import type { BrowserPage, BrowserProvider } from "./browser.ts";

/**
 * パフォーマンス計測（`lim profile` および Studio チェック画面のパフォーマンス計測で共用。指標はゲーム内 F10 オーバーレイと同じ `@liminalia/web` の `perf-watch.ts`）。
 * ヘッドレスブラウザで開いたプレイヤー（`?start=…&autostart=1`）を指定ページ数だけ自動進行させながら、ページごとの FPS 等をサンプリングする。
 */

/** 開発サーバー上のプレイヤーが `window.__liminaliaPerf` に公開する計測スナップショット型。 */
type PerfSnapshot = ReturnType<NonNullable<Window["__liminaliaPerf"]>["snapshot"]>;

export interface MeasureOptions {
  /** 自動進行させる最大ページ数。 */
  pages: number;
  /** 各ページの表示完了から次ページへ送るまでの待機時間（ミリ秒、この区間の FPS を計測する）。 */
  wait: number;
  /** 選択肢出現時に順番に選ぶインデックス配列（0 始まり、使い切った後は先頭選択肢 `0` を選ぶ）。 */
  choose: number[];
  /** 1 ページ計測するごとに呼ばれる進捗コールバック（`page` は 1〜`pages`）。 */
  progress?: (page: number, pages: number, at: string) => void;
  /** キャンセル用シグナル（abort 時は次ページ計測前に `ProfileCancelled` を投げる）。 */
  signal?: AbortSignal;
}

/** パフォーマンス計測が途中でキャンセルされたことを表す例外。 */
export class ProfileCancelled extends Error {
  constructor() {
    super("計測を止めました");
  }
}

/** 開発サーバーのベース URL から計測用プレイヤー起動 URL を組み立てる。 */
export function profileUrl(base: string, target: string): string {
  return `${base.replace(/\/$/, "")}/?start=${encodeURIComponent(target)}&autostart=1`;
}

/**
 * オープン済みのプレイヤーページを自動進行させながらパフォーマンスを計測する。
 * クリック送信ごとにページ表示完了（行途中の `{click}` 待機も 1 回と数える）・選択肢出現・終了のいずれかまで待機し、ページ数が `pages` に達するか送信回数が `pages * 4` を超えたら終了する。
 */
export async function measureProfile(page: BrowserPage, target: string, o: MeasureOptions): Promise<ProfileReport> {
  const stopIfAsked = () => {
    if (o.signal?.aborted) throw new ProfileCancelled();
  };
  await page.waitFor(() => !!window.__liminalia?.system && !!window.__liminaliaPerf, null, 60_000);
  await page.evaluate(() => {
    window.__liminaliaPerf!.reset();
    window.__liminaliaPerf!.start("profile");
  }, null);
  const samples: ProfileSample[] = [];
  let first: PerfSnapshot | null = null;
  let last: PerfSnapshot | null = null;
  const choices = [...o.choose];
  for (let step = 0; step < o.pages * 4; step++) {
    stopIfAsked();
    await page.waitFor(
      () => {
        const l = window.__liminalia;
        return !!l && (l.ended || l.host.waiting || l.system.status?.choosing === true);
      },
      null,
      60_000,
    );
    await new Promise((r) => setTimeout(r, o.wait));
    stopIfAsked();
    const s = await sample(page);
    first ??= s.snap;
    last = s.snap;
    const total = Object.values(s.snap.resources).reduce((a, r) => a + r.count, 0);
    const prev = samples.at(-1);
    const row: ProfileSample = { page: s.pages, at: s.at, fps: s.snap.fps, memory: s.snap.memory?.used ?? null, dom: s.snap.dom, resources: total, longFrames: s.snap.frames.long };
    // 同一ページ内の途中 `{click}` 待機による複数サンプルは最新値で 1 行に集約する
    if (prev && prev.page === row.page) samples[samples.length - 1] = row;
    else samples.push(row);
    o.progress?.(Math.min(s.pages, o.pages), o.pages, s.at);
    if (s.ended || (s.pages >= o.pages && !s.choosing)) break;
    if (s.choosing) {
      const pick = choices.shift() ?? 0;
      await page.evaluate((i) => {
        const buttons = document.querySelectorAll<HTMLButtonElement>(".layer.choices button");
        (buttons[i] ?? buttons[0])?.click();
      }, pick);
    } else await page.evaluate(() => window.__liminalia!.host.advance(), null);
    // 入力送信が反映されて待機状態が変化するまで短時間ポーリングする
    await page
      .waitFor(
        () => {
          const l = window.__liminalia!;
          return l.ended || !l.host.waiting;
        },
        null,
        3000,
      )
      .catch(() => undefined);
  }
  last = (await sample(page)).snap;
  return summarize(target, samples, first, last);
}

async function sample(page: BrowserPage): Promise<{ snap: PerfSnapshot; at: string; pages: number; ended: boolean; choosing: boolean }> {
  return page.evaluate(() => {
    const l = window.__liminalia!;
    const at = l.runtime()?.at ?? null;
    return { snap: window.__liminaliaPerf!.snapshot(), at: at ? `${at.file}:${at.line}` : "", pages: l.pages(), ended: l.ended, choosing: l.system.status?.choosing === true };
  }, null);
}

/** ページごとのサンプル配列と開始・終了時スナップショットから計測サマリーレポートを集計する。 */
export function summarize(target: string, samples: ProfileSample[], first: PerfSnapshot | null, last: PerfSnapshot | null): ProfileReport {
  const fpsList = samples.map((s) => s.fps).filter((f): f is number => f !== null);
  const memList = samples.map((s) => s.memory).filter((m): m is number => m !== null);
  return {
    target,
    pages: samples.length,
    samples,
    summary: {
      fps: { average: fpsList.length ? Math.round(fpsList.reduce((a, b) => a + b, 0) / fpsList.length) : null, min: fpsList.length ? Math.min(...fpsList) : null },
      frames: last?.frames ?? { count: 0, long: 0, longest: 0 },
      longTasks: last?.longTasks ?? null,
      memory: { start: first?.memory?.used ?? null, end: last?.memory?.used ?? null, max: memList.length ? Math.max(...memList) : null, limit: last?.memory?.limit ?? null },
      dom: { max: Math.max(0, ...samples.map((s) => s.dom)) },
      resources: last?.resources ?? { image: { count: 0, bytes: 0 }, audio: { count: 0, bytes: 0 }, video: { count: 0, bytes: 0 }, font: { count: 0, bytes: 0 }, other: { count: 0, bytes: 0 } },
      slowest: last?.slowest ?? [],
    },
  };
}

/**
 * Studio のパフォーマンス計測ストリーム（POST /profile）: 開発サーバーのプレイヤーを開いて計測し、進捗と最終結果を順次 yield する。
 * 完了時は `exports/profile` に `計測.md`・`計測.json`（英語 UI 時は `profile.md`・`profile.json`）を書き出し、キャンセル時はブラウザを閉じてファイル出力せず終了する。
 */
export async function* profileEvents(o: { provider: BrowserProvider; base: string; root: string; size: { width: number; height: number }; target: string; pages: number; signal: AbortSignal; language?: ProfileLanguage }): AsyncGenerator<ProfileEvent> {
  const queue: ProfileEvent[] = [];
  let wake: (() => void) | null = null;
  const push = (e: ProfileEvent) => {
    queue.push(e);
    wake?.();
  };
  let finished = false;
  let failure: unknown = null;
  const job = (async () => {
    const page = await o.provider.open(profileUrl(o.base, o.target), o.size);
    // キャンセル時は待機中であっても即座にページをクローズして待機を解除させる
    const stop = () => void page.close().catch(() => undefined);
    o.signal.addEventListener("abort", stop);
    try {
      const report = await measureProfile(page, o.target, { pages: o.pages, wait: 500, choose: [], signal: o.signal, progress: (page, pages, at) => push({ type: "progress", page, pages, at }) });
      if (o.signal.aborted) return;
      const lang = o.language ?? "ja";
      const dir = writeProfileReport(o.root, report, undefined, lang);
      const folder = relative(o.root, dir).split(sep).join("/");
      push({ type: "done", report, folder, file: `${folder}/${PROFILE_FILES[lang].markdown}` });
    } finally {
      o.signal.removeEventListener("abort", stop);
      await page.close().catch(() => undefined);
    }
  })()
    .catch((e: unknown) => {
      if (!o.signal.aborted && !(e instanceof ProfileCancelled)) failure = e;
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
    // クライアント切断等で中断された場合も、次回計測とブラウザ起動が重ならないようジョブの完全終了を待ってから抜ける
    await job;
  }
}

export type ProfileLanguage = "ja" | "en";

/**
 * レポート出力ファイル名定義。日本語環境では既存のワークフロー互換のため従来のファイル名を維持し、
 * 英語環境（`lim profile --lang en` や英語 UI の Studio）では英語ファイル名を使用する。
 */
export const PROFILE_FILES: Record<ProfileLanguage, { markdown: string; json: string }> = {
  ja: { markdown: "計測.md", json: "計測.json" },
  en: { markdown: "profile.md", json: "profile.json" },
};

/** パフォーマンス計測レポートを Markdown と JSON で指定フォルダ（プロジェクト相対、既定 `exports/profile`）に書き出し、出力先ディレクトリの絶対パスを返す。 */
export function writeProfileReport(root: string, report: ProfileReport, folder = "exports/profile", language: ProfileLanguage = "ja"): string {
  const dir = resolve(root, folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, PROFILE_FILES[language].markdown), profileMarkdown(report, language));
  writeFileSync(join(dir, PROFILE_FILES[language].json), `${JSON.stringify(report, null, 2)}\n`);
  return dir;
}

export const mb = (n: number | null) => (n === null ? "—" : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** パフォーマンス計測レポートの Markdown 文字列を生成する（`language === "en"` で英語出力）。 */
export function profileMarkdown(r: ProfileReport, language: ProfileLanguage = "ja"): string {
  if (language === "en") return profileMarkdownEn(r);
  const s = r.summary;
  const out = [`# パフォーマンス計測（${r.target} から ${r.pages} ページ）`, ""];
  out.push("| 項目 | 値 |", "|---|---|");
  out.push(`| フレームレート（平均、最低） | ${s.fps.average ?? "—"} fps、${s.fps.min ?? "—"} fps |`);
  out.push(`| 長いフレーム（50ms 超） | ${s.frames.long} / ${s.frames.count}（一番長いもの ${s.frames.longest} ms） |`);
  if (s.longTasks) out.push(`| 長いタスク | ${s.longTasks.count}（合計 ${s.longTasks.total} ms） |`);
  out.push(`| JS のメモリ（始め、終わり、最大） | ${mb(s.memory.start)}、${mb(s.memory.end)}、${mb(s.memory.max)} |`);
  out.push(`| DOM の要素（最大） | ${s.dom.max} |`);
  const names: Record<string, string> = { image: "画像", audio: "音声", video: "動画", font: "フォント", other: "そのほか" };
  for (const [k, v] of Object.entries(s.resources)) if (v.count > 0 || k === "image" || k === "audio") out.push(`| 読み込んだ${names[k]} | ${v.count} 個、${mb(v.bytes)} |`);
  out.push("", "## 読み込みに時間のかかった素材", "", "| 素材 | 時間 | 大きさ |", "|---|---:|---:|");
  for (const x of s.slowest) out.push(`| ${x.name} | ${x.ms} ms | ${(x.bytes / 1024).toFixed(1)} KB |`);
  out.push("", "## ページごと", "", "| ページ | 位置 | fps | JS のメモリ | DOM の要素 | 素材の数 | 長いフレーム |", "|---:|---|---:|---:|---:|---:|---:|");
  for (const x of r.samples) out.push(`| ${x.page} | ${x.at} | ${x.fps ?? "—"} | ${mb(x.memory)} | ${x.dom} | ${x.resources} | ${x.longFrames} |`);
  return `${out.join("\n")}\n`;
}

const countEn = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function profileMarkdownEn(r: ProfileReport): string {
  const s = r.summary;
  const out = [`# Performance profile (${countEn(r.pages, "page")} from ${r.target})`, ""];
  out.push("| Item | Value |", "|---|---|");
  out.push(`| Frame rate (average, lowest) | ${s.fps.average ?? "—"} fps, ${s.fps.min ?? "—"} fps |`);
  out.push(`| Long frames (over 50 ms) | ${s.frames.long} / ${s.frames.count} (longest ${s.frames.longest} ms) |`);
  if (s.longTasks) out.push(`| Long tasks | ${s.longTasks.count} (${s.longTasks.total} ms in total) |`);
  out.push(`| JS memory (start, end, highest) | ${mb(s.memory.start)}, ${mb(s.memory.end)}, ${mb(s.memory.max)} |`);
  out.push(`| DOM elements (highest) | ${s.dom.max} |`);
  const names: Record<string, [string, string]> = { image: ["image", "Images"], audio: ["audio file", "Audio"], video: ["video", "Videos"], font: ["font", "Fonts"], other: ["file", "Other files"] };
  for (const [k, v] of Object.entries(s.resources)) if (v.count > 0 || k === "image" || k === "audio") out.push(`| ${names[k]![1]} loaded | ${countEn(v.count, names[k]![0])}, ${mb(v.bytes)} |`);
  out.push("", "## Slowest assets to load", "", "| Asset | Time | Size |", "|---|---:|---:|");
  for (const x of s.slowest) out.push(`| ${x.name} | ${x.ms} ms | ${(x.bytes / 1024).toFixed(1)} KB |`);
  out.push("", "## By page", "", "| Page | Position | fps | JS memory | DOM elements | Assets | Long frames |", "|---:|---|---:|---:|---:|---:|---:|");
  for (const x of r.samples) out.push(`| ${x.page} | ${x.at} | ${x.fps ?? "—"} | ${mb(x.memory)} | ${x.dom} | ${x.resources} | ${x.longFrames} |`);
  return `${out.join("\n")}\n`;
}
