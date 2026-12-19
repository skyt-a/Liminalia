import { closeSync, mkdirSync, openSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { cgMatcher, endingKinds, type CgMatcher } from "@liminalia/lang";
import type { Project } from "@liminalia/project";
import { avoidEndingNotes, DEFAULT_AVOID_ENDINGS, endingTraps, projectStoryMap } from "./playtest-avoid.ts";
import { str, type Flags } from "./context.ts";

/**
 * `lim playtest` の監視・補助機能（コア進行スクリプト `playtest-drive.ts` の外部フックとして実装）。
 * - `--fast`: `setTimeout` の待機時間と有限回数のアニメーションを高速化する（無限ループのアニメーションは対象外）。
 * - `--log`: ページごとのシナリオ位置・話者・本文・ボイスおよびステージ状態（背景、CG、立ち絵、画像、BGM、ループ SE）を `<out>/playtest/run-N.jsonl` に記録する。
 * - `--shots`: 背景・立ち絵・画像（CG を含む）が変化したページおよび選択肢で `<out>/playtest/run-N/` にスクリーンショットを保存する（`--log` も自動的に有効化）。
 * - `--avoid-choice` / `--avoid-ending`（`liminalia.json` の `playtest.avoidChoices` / `avoidEndings`）: 指定語句を含む選択肢や回避対象エンディングにしか到達しない選択肢を、他に候補がある限り避ける（`--choose` で明示指定された選択は変更しない）。
 * `WATCH_SOURCE` がページ内に `window.__liminaliaPlaytest` を登録し、`playtest-drive.ts` 側から `step` / `pick` / `choice` が呼ばれる。
 */

/** `lim playtest` の監視・回避オプション。 */
export interface PlaytestWatchOptions {
  fast?: boolean;
  log?: boolean;
  shots?: boolean;
  /** 回避する選択肢テキストの部分一致パターン一覧。 */
  avoidChoices?: string[];
  /** 回避するエンディングの種別（`ending=bad` 等）またはタイトル（`title=`）の部分一致パターン一覧。 */
  avoidEndings?: string[];
}

/** `--fast` 実行時の高速化倍率（待機時間は 1/20、アニメーション再生速度は 20 倍）。 */
export const FAST_RATE = 20;

/**
 * `--fast` 指定時にページ読み込み前に注入する初期化スクリプト（`page.addInitScript` 用）。
 * `setTimeout` の遅延を `1 / FAST_RATE` に短縮し、開始された有限アニメーション（CSS アニメーションを含む）の `playbackRate` を `FAST_RATE` 倍にする。
 * 特定の DOM 構造に依存しないため、XML ドキュメントや `<head>` のない文書でも安全に動作する。
 */
export const FAST_SOURCE = `(() => {
  const RATE = ${FAST_RATE};
  const timeout = window.setTimeout.bind(window);
  window.setTimeout = function (fn, ms, ...rest) {
    const n = Number(ms) || 0;
    return timeout(fn, n > 0 ? n / RATE : n, ...rest);
  };
  const seen = new WeakSet();
  const sweep = () => {
    try {
      if (typeof document.getAnimations === "function") {
        for (const a of document.getAnimations()) {
          if (seen.has(a)) continue;
          seen.add(a);
          const timing = a.effect && a.effect.getComputedTiming();
          if (timing && Number.isFinite(timing.endTime)) a.updatePlaybackRate(a.playbackRate * RATE);
        }
      }
    } catch {
      // 終わったアニメーションや、文書が替わる途中
    }
    timeout(sweep, 30);
  };
  timeout(sweep, 30);
})()`;

/**
 * 自動進行フック `window.__liminaliaPlaytest` を登録するページ内スクリプト（`page.evaluate` に文字列として渡す。引数は `{ log, avoidChoices, traps }`）。
 * - `step()`: 新規ページのクリック待ち到達時にシナリオ位置・話者・本文・ボイス・ステージ状態を `window.__liminaliaPlaytestReport` へ通知する（`log` 有効時）
 * - `pick(buttons, i)`: `i` 番目が回避対象の選択肢であれば、非回避の候補を順に探してそのインデックスを返す（候補がなければ `i` を維持）
 * - `choice(buttons, i)`: 選択した選択肢の情報を通知する（`log` 有効時）
 * 各選択肢のジャンプ先はランタイムから `host.choose` に渡されるターゲット文字列（`ファイル` または `ファイル#ラベル`）をフックして保持する。
 */
export const WATCH_SOURCE = `(o) => {
  const l = window.__liminalia;
  const host = l.host;
  const report = o.log ? window.__liminaliaPlaytestReport : null;
  const traps = new Set(o.traps);
  let offered = [];
  const choose = host.choose;
  host.choose = function (options, signal, looks, targets, ...rest) {
    offered = targets || [];
    return choose.call(this, options, signal, looks, targets, ...rest);
  };
  const where = () => {
    const rt = l.runtime();
    return rt && rt.at ? rt.at.file + ":" + rt.at.line : null;
  };
  const textOf = (b) => ((b.textContent || "").trim() || b.getAttribute("aria-label") || (b.querySelector("img") && b.querySelector("img").alt) || "").trim();
  const stage = () => {
    const rt = l.runtime();
    if (!rt) return null;
    const s = rt.state.stage;
    const out = {};
    const bg = typeof s.background === "string" ? s.background : s.background && s.background.image;
    if (bg) out.bg = bg;
    const planes = Object.entries(s.planes || {});
    if (planes.length > 0) out.planes = Object.fromEntries(planes.map(([name, p]) => [name, p.image]));
    const images = [];
    for (const [layer, items] of Object.entries((s.extra && s.extra["image.layers"]) || {})) for (const item of items || []) images.push(layer + ":" + (item.file || item.kind));
    if (images.length > 0) out.images = images;
    const sprites = Object.entries(s.sprites || {});
    if (sprites.length > 0) out.sprites = Object.fromEntries(sprites.map(([who, p]) => [who, (p.appearance ? p.appearance + "/" : "") + p.variant + "@" + p.at]));
    if (s.bgm) {
      out.bgm = s.bgm.file;
      if (s.bgm.paused) out.bgmPaused = true;
    }
    const se = Object.entries(s.loopingSe || {}).filter(([, x]) => !x.paused);
    if (se.length > 0) out.se = Object.fromEntries(se.map(([ch, x]) => [ch, x.file]));
    if (s.mask) out.mask = s.mask;
    return out;
  };
  const look = (s) => JSON.stringify(s ? [s.bg, s.planes, s.images, s.sprites] : null);
  const page = (at) => {
    const log = l.system.backlog;
    const last = log && log.length > 0 ? log[log.length - 1] : null;
    if (last && !last.choice && last.at && last.at.file + ":" + last.at.line === at) {
      const text = last.parts.map((p) => ("br" in p ? "\\n" : p.text || "")).join("");
      return { name: last.label || last.speaker || "", text, voice: last.voice ? last.voice.file : "" };
    }
    const msg = document.querySelector(".message");
    const plain = (el) => {
      if (!el) return "";
      const copy = el.cloneNode(true);
      for (const x of copy.querySelectorAll("rt, .glyph")) x.remove();
      return (copy.textContent || "").trim();
    };
    return { name: plain(msg && msg.querySelector(".name")), text: plain(msg && msg.querySelector(".text")), voice: "" };
  };
  let lastPages = -1;
  let lastLook = "";
  const avoided = (buttons) => {
    const all = [...document.querySelectorAll(".layer.choices button")];
    const targets = buttons.map((b) => offered[all.indexOf(b)]);
    // 飛び先の分かるものがどれも避けるシーンなら、この選択肢では避けない（飛び先の分からないものだけを選び続けないように）
    const known = targets.filter((t) => typeof t === "string");
    const allTrapped = known.length > 0 && known.every((t) => traps.has(t));
    return buttons.map((b, i) => {
      const text = textOf(b);
      const target = targets[i];
      return o.avoidChoices.some((a) => text.includes(a)) || (!allTrapped && typeof target === "string" && traps.has(target));
    });
  };
  const state = (window.__liminaliaPlaytest = {
    avoided: 0,
    async step() {
      if (!report || !host.waiting) return;
      const pages = l.pages();
      if (pages === lastPages) return;
      lastPages = pages;
      const at = where();
      const s = stage();
      const key = look(s);
      const changed = key !== lastLook;
      lastLook = key;
      const p = page(at);
      await report({ kind: "page", n: pages, at, name: p.name, text: p.text, voice: p.voice, stage: s, changed });
    },
    pick(buttons, i) {
      const bad = avoided(buttons);
      if (!bad[i]) return i;
      for (let k = 1; k < buttons.length; k++) {
        const j = (i + k) % buttons.length;
        if (!bad[j]) {
          state.avoided++;
          return j;
        }
      }
      return i;
    },
    async choice(buttons, i) {
      if (!report) return;
      const s = stage();
      lastLook = look(s);
      const bad = avoided(buttons);
      await report({ kind: "choice", n: l.pages(), at: where(), options: buttons.map(textOf), pick: i, avoided: buttons.map(textOf).filter((_, k) => bad[k]), stage: s, changed: true });
    },
  });
}`;

/** スクリーンショット撮影前に有限アニメーションを完了状態へ進め、表示中の画像のデコード完了を待機するページ内評価スクリプト。 */
const SETTLE_SOURCE = `(async () => {
  for (const a of document.getAnimations()) {
    try {
      const timing = a.effect && a.effect.getComputedTiming();
      if (timing && Number.isFinite(timing.endTime) && a.playState === "running") a.finish();
    } catch {
      // 終われないもの
    }
  }
  const images = [...document.querySelectorAll("img")].filter((i) => !i.complete);
  await Promise.race([Promise.all(images.map((i) => i.decode().catch(() => undefined))), new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50)))]);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
})()`;

/** ゲーム画面（ステージ）の描画・音声状態のスナップショット（`WATCH_SOURCE` の `stage` 出力）。 */
export interface StageSummary {
  bg?: string;
  /** 現在の背景がイベント CG と判定された場合に付与されるフラグ（`liminalia.json` の `extra.cg` / `extra.cgAuto` 基準）。 */
  cg?: true;
  planes?: Record<string, string>;
  /** 画像レイヤー上に表示中の画像一覧（`"レイヤー名:ファイル"` 形式）。 */
  images?: string[];
  /** 立ち絵（キャラクター ID → "立ち絵セット/差分@立ち位置"）。 */
  sprites?: Record<string, string>;
  bgm?: string;
  bgmPaused?: true;
  /** ループ再生中の効果音（チャンネル名 → ファイル）。 */
  se?: Record<string, string>;
  mask?: string;
}

/** ページ内フックから Node 側へ送信されるステップ・選択肢イベントのペイロード。 */
interface Report {
  kind: "page" | "choice";
  n: number;
  at: string | null;
  name?: string;
  text?: string;
  voice?: string;
  options?: string[];
  pick?: number;
  avoided?: string[];
  stage: StageSummary | null;
  changed: boolean;
}

/** 背景画像が CG 登録対象に一致する場合に `cg: true` を付与する。 */
export function withCg(stage: StageSummary | null, isCg: CgMatcher | null): StageSummary | null {
  if (!stage || !isCg || !stage.bg || !isCg("backgrounds", stage.bg)) return stage;
  const { bg, ...rest } = stage;
  return { bg, cg: true, ...rest };
}

/** スクリーンショットの保存ファイル名（連番とシナリオ位置）を生成する。 */
export function shotName(seq: number, at: string | null, kind: "page" | "choice"): string {
  return `${String(seq).padStart(4, "0")}_${(at ?? "x").replace(/[:/\\]/g, "_")}${kind === "choice" ? "_choice" : ""}.jpg`;
}

/** 1 回の通し実行における監視・記録結果（`PlaytestRun` にマージされる）。 */
export interface WatchResult {
  /** 出力した JSONL ログファイルのパス（`--log` / `--shots` 指定時）。 */
  log?: string;
  /** 保存したスクリーンショットの枚数と出力ディレクトリ（`--shots` 指定時）。 */
  shots?: { count: number; dir: string };
  /** 回避ルールによって選択を変更した回数（`--avoid-choice` / `--avoid-ending` 指定時）。 */
  avoided?: number;
}

/** 1 ランごとの監視ライフサイクル（ページ遷移前に `attach`、本編開始時に `install`、終了時に `finish` を呼ぶ）。 */
export interface RunWatch {
  install(): Promise<void>;
  finish(end: { outcome: string; pages: number; at: string | null; seconds: number }): Promise<WatchResult>;
}

/** プロジェクト設定（`liminalia.json` の `playtest`）と CLI オプションを統合した監視コントローラ（全機能無効時は null）。 */
export interface PlaytestWatch {
  attach(page: Page, run: number): Promise<RunWatch>;
  /** 実行開始時に表示する案内メッセージ（回避対象エンディングの一覧: `avoidEndingNotes`）。 */
  notes: string[];
}

export async function playtestWatch(project: Project, o: PlaytestWatchOptions = {}): Promise<PlaytestWatch | null> {
  const avoidChoices = [...(project.config.playtest?.avoidChoices ?? []), ...(o.avoidChoices ?? [])].filter((x) => x !== "");
  const avoidEndings = [...(project.config.playtest?.avoidEndings ?? []), ...(o.avoidEndings ?? [])].filter((x) => x !== "");
  const log = !!(o.log || o.shots);
  if (!o.fast && !log && avoidChoices.length === 0 && avoidEndings.length === 0) return null;
  const map = avoidEndings.length > 0 ? await projectStoryMap(project) : null;
  const kinds = endingKinds(project.config.endingKinds);
  const traps = map ? endingTraps(map, avoidEndings, kinds) : [];
  const notes = map ? avoidEndingNotes(map, avoidEndings, kinds) : [];
  const isCg = cgMatcher(project.config.extra);
  const folder = join(project.paths.out, "playtest");
  return {
    notes,
    async attach(page, run) {
      if (o.fast) await page.addInitScript(FAST_SOURCE);
      const logFile = join(folder, `run-${run + 1}.jsonl`);
      const shotDir = join(folder, `run-${run + 1}`);
      let fd: number | null = null;
      let seq = 0;
      let taken = 0;
      const started = Date.now();
      const write = (line: unknown) => {
        if (fd !== null) writeSync(fd, `${JSON.stringify(line)}\n`);
      };
      if (log) {
        mkdirSync(folder, { recursive: true });
        fd = openSync(logFile, "w");
        rmSync(shotDir, { recursive: true, force: true });
        if (o.shots) mkdirSync(shotDir, { recursive: true });
        await page.exposeFunction("__liminaliaPlaytestReport", async (r: Report) => {
          let shot: string | undefined;
          if (o.shots && r.changed) {
            shot = shotName(++seq, r.at, r.kind);
            // アニメーション完了待機でエラーが出ても撮影自体は続行する
            await page.evaluate(SETTLE_SOURCE).catch(() => undefined);
            await page.screenshot({ path: join(shotDir, shot), type: "jpeg", quality: 80 }).then(
              () => taken++,
              () => (shot = undefined),
            );
          }
          const { changed: _, stage, ...rest } = r;
          write({ ...rest, t: Date.now() - started, stage: withCg(stage, isCg), ...(shot ? { shot } : {}) });
        });
      }
      return {
        install: async () => {
          await page.evaluate(`(${WATCH_SOURCE})(${JSON.stringify({ log, avoidChoices, traps })})`);
        },
        finish: async (end) => {
          const result: WatchResult = {};
          // ページが閉じていれば避けた数は 0 とする
          const avoided = (await page.evaluate(() => (window as unknown as { __liminaliaPlaytest?: { avoided: number } }).__liminaliaPlaytest?.avoided ?? 0).catch(() => 0)) as number;
          if (avoidChoices.length > 0 || avoidEndings.length > 0) result.avoided = avoided;
          if (fd !== null) {
            write({ kind: "end", ...end, t: Date.now() - started });
            closeSync(fd);
            fd = null;
            result.log = logFile;
          }
          if (o.shots) result.shots = { count: taken, dir: shotDir };
          return result;
        },
      };
    },
  };
}

/** CLI フラグから `PlaytestWatchOptions` を抽出する（`--fast`, `--log`, `--shots`, `--avoid-choice`, `--avoid-ending`）。 */
export function playtestWatchFlags(f: Flags): PlaytestWatchOptions {
  const list = (name: string) =>
    str(f, name)
      ?.split(",")
      .map((x) => x.trim())
      .filter(Boolean);
  const choices = list("avoid-choice");
  // 値省略の --avoid-ending は既定の回避対象（種別 bad や DEAD END / GAME OVER を含むタイトル: playtest-avoid.ts）を使用する
  const endings = f.flags.get("avoid-ending") === true ? [...DEFAULT_AVOID_ENDINGS] : list("avoid-ending");
  return {
    ...(f.flags.has("fast") ? { fast: true } : {}),
    ...(f.flags.has("log") ? { log: true } : {}),
    ...(f.flags.has("shots") ? { shots: true } : {}),
    ...(choices?.length ? { avoidChoices: choices } : {}),
    ...(endings?.length ? { avoidEndings: endings } : {}),
  };
}
