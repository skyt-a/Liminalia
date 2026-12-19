import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Page } from "playwright-core";
import { endingKinds } from "@liminalia/lang";
import type { Project } from "@liminalia/project";
import { resolveShotTarget } from "@liminalia/studio/target";
import { findChromium } from "../chromium.ts";
import { avoidEndingNotes, endingTraps, projectStoryMap } from "../playtest-avoid.ts";
import { startPlayerServer } from "../web.ts";
import { SegmentWriter, type AudioFormat } from "../video-encoder.ts";
import { estimateVideo, formatBytes, formatDuration, freeBytes, PROGRESS_FILE, reachedUntil, readProgress, recordedToEnd, redoSegment, RESUMABLE_STOPS, resumePoint, segmentFileName, segmentKey, untilPoint, writeProgress, type ResumeSnapshot, type SegmentRecord, type VideoProgress, type VideoSplit } from "../video-plan.ts";
import { backupResume } from "../video-backup.ts";
import { AudioAligner, FrameFeeder, VideoChooser, type ChooserState } from "../video-timeline.ts";

export { requireFfmpeg } from "../video-encoder.ts";
export { VIDEO_FPS } from "../video-timeline.ts";

/**
 * lim shot --video: 指定位置から実時間速度で自動進行しながらプレイ動画を録画し、MP4 ファイルを生成する。
 * - showLine が true の場合、画面左上に実行中のシナリオ位置とソース行（ファイル:行 内容）をオーバーレイ表示する（lim shot --line。録画用ページ限定で通常プレイには影響しない）。
 * - ユーザー入力待ち画面（選択肢、@investigate、@map-choice、カスタムプラグイン画面）では、RenderContext.offer で通知された選択候補から読み時間経過後に自動選択する（選択ロジックは VideoChooser で --choose, --avoid-choice, --avoid-ending に従う）。
 * - @movie はスキップ可能な設定でもスキップせず最後まで再生し、再生中はスタック判定から除外する。
 * - 音声（BGM、効果音、ボイス、動画音声）はエンジンの出力ノードを AudioWorklet でキャプチャし、タイムスタンプを同期して動画にミックスする。
 * - 映像フレーム（CDP Screencast）と PCM 音声は ffmpeg プロセスへストリーミング書き込みする（実行前に ffmpeg の存在を確認する）。
 * - --split file|chapter 指定時は区切りごとに <出力先>/<連番>_<名前>.mp4 へ分割し、進捗状態を liminalia-video.json に記録する（--resume で中断箇所から再開、--redo <番号> で指定セグメントのみ先頭から再録画）。
 *   再開時は対象セグメント直前の入力待ち時点のセーブデータ（および temp 変数）から非録画で送り、セグメント突入時点から録画を開始することで冒頭のトランジションも欠落なく収録する。
 *   --until や --pages で停止した場合は直後の入力待ち状態のセーブデータを次セグメントの再開点として保存する。
 */
export interface VideoOptions {
  /** 外部からのキャンセル判定コールバック（true になると録画済み範囲をファイナライズして終了する）。 */
  cancelled?: () => boolean;
  /** 画面左上に実行中のシナリオ位置（ファイル:行）をオーバーレイ表示するか（既定は false）。 */
  showLine?: boolean;
  endFile?: string;
  /** 指定した終了地点（until / endFile）に到達する前にゲームが終了した場合をエラー扱いにするか。 */
  requireEnd?: boolean;
  onProgress?: (progress: { pages: number; file: string; line: number; seconds: number }) => void;
  /** 出力先の MP4 ファイルパス（--split 指定時は出力先ディレクトリパス）。 */
  out: string;
  /** 録画する最大ページ数（開始ページを 1 としてカウント。Infinity ならゲーム終了まで）。 */
  pages: number;
  /** 1 ページあたりの読み時間（ミリ秒。テキスト表示完了から次ページ送りまで、および選択肢表示から選択までの待機時間）。 */
  readMs: number;
  /**
   * テキスト送りをエンジン標準のオートモードに委ねるか（文字送りとボイス再生完了後、文字数に応じた待機時間を置いて自動進行する）。
   * true の場合、readMs は選択肢および入力待ち画面での待機時間にのみ使用する。
   */
  auto: boolean;
  /** 選択肢の指定リスト（インデックスまたは部分一致テキスト。先頭から順に使用し、使い切った後は同一選択肢への再訪ごとに次の候補へローテーションする）。 */
  choose: (number | string)[];
  /** 動画の分割単位（"none" は単一の MP4 ファイルに出力）。 */
  split: VideoSplit;
  /** 録画を停止する目標位置（ファイル[#ラベル]。到達した時点でその行は録画せずに停止する）。 */
  until?: string;
  /** 出力先ディレクトリの進捗ファイル（liminalia-video.json）から続きを録画するか。 */
  resume: boolean;
  /** 進捗ファイルに基づき指定番号のセグメントのみを再録画する（次セグメントに入った時点で停止し、他セグメントや全体の完了状態は維持する）。 */
  redo?: number;
  /** スタック判定までの秒数（ページ・行位置が進まず、動画・ボイス・アニメーションも再生中でない状態がこの秒数続くと停止する）。 */
  stuckSeconds: number;
  /** 音声を録音・ミックスするか。 */
  audio: boolean;
  /** 回避する選択肢テキストのリスト（liminalia.json の playtest.avoidChoices に追加適用する）。 */
  avoidChoices: string[];
  /** 回避するエンディング種別のリスト（liminalia.json の playtest.avoidEndings に追加適用する）。 */
  avoidEndings: string[];
}

/** 録画オプションの既定値（--pages, --read, --stuck）。なお --split または --until 指定時の --pages 既定値は無制限（最後まで）になる。 */
export const VIDEO_DEFAULTS = { pages: 20, readMs: 1800, stuckSeconds: 60 } as const;

/** 録画ループの終了理由。 */
export type VideoStop = "pages" | "ended" | "until" | "redone" | "stuck" | "looping" | "interrupted" | "disk" | "error";

/** ページが進まないまま選択操作を繰り返せる上限回数（超過時は無限ループとみなして looping で停止する。選択のたびに画面が変化するため通常のスタック秒数判定では検知できないケース用）。 */
export const MAX_PICKS_WITHOUT_PAGE = 60;

/** 正常完了とみなす終了理由の集合（CLI の終了コードを 0 にする）。 */
const COMPLETE: ReadonlySet<VideoStop> = new Set(["pages", "ended", "until", "redone"]);

/** 左上オーバーレイ用の行ラベルを生成する（"ファイル:行  ソースコード" 形式。60 文字超は省略）。 */
export function lineLabel(file: string, line: number, source: string | undefined): string {
  const code = (source ?? "").trim();
  const cut = code.length > 60 ? `${code.slice(0, 60)}…` : code;
  return cut ? `${file}.lim:${line}\n${cut}` : `${file}.lim:${line}`;
}

/** 終了理由の補足テキストを返す（「動画: ...」行の括弧内に表示。英語出力時は messages-en.ts で翻訳される）。 */
export function stopText(stop: VideoStop, stuckSeconds: number): string {
  return { pages: "", ended: "、プレイが終わりました", until: "、止める所に着きました", redone: "、区切りを録り直しました", stuck: `、${stuckSeconds} 秒進まなかったので止めました`, looping: `、ページが進まないまま ${MAX_PICKS_WITHOUT_PAGE} 回選んだので止めました`, interrupted: "、途中で止めました", disk: "、空きが少なくなったので止めました", error: "、録画の途中でエラーになりました" }[stop];
}

/** 録画完了時のサマリー出力行を生成する（出力ファイル、選択履歴、停止箇所、再開方法。英語出力時は messages-en.ts で翻訳される）。 */
export function videoReport(r: VideoResult, o: { split: VideoSplit; out: string; resumed: boolean; redo?: boolean; avoiding: boolean; stuckSeconds: number }): string[] {
  const how = stopText(r.stopped, o.stuckSeconds);
  const lines: string[] = [];
  if (o.split === "none") lines.push(`動画: ${o.out}（${r.pages} ページ、${r.seconds} 秒${how}）`);
  else {
    lines.push(
      o.redo
        ? `動画: ${o.out}（録り直し ${r.files.length} 本、${r.pages} ページ、${r.seconds} 秒${how}）`
        : o.resumed
          ? `動画: ${o.out}（続きから ${r.files.length} 本、${r.pages} ページ、${r.seconds} 秒${how}）`
          : `動画: ${o.out}（${r.files.length} 本、${r.pages} ページ、${r.seconds} 秒${how}）`,
    );
    for (const f of r.files) lines.push(`  ${f}`);
  }
  if (r.choices.length > 12) lines.push(`選んだもの: ${r.choices.slice(0, 12).join(" → ")} ほか ${r.choices.length - 12} 回`);
  else if (r.choices.length > 0) lines.push(`選んだもの: ${r.choices.join(" → ")}`);
  if (o.avoiding) lines.push(`避けた選択肢: ${r.avoided} 回`);
  if (!COMPLETE.has(r.stopped)) {
    if (r.at) lines.push(`止まった所: ${r.at}`);
    // ctx.offer 未対応のカスタム入力待ち画面でスタックした場合のヒントを表示する
    if (r.stopped === "stuck") lines.push("遊ぶ人の操作を待つ画面で止まったなら、その画面の描画で選べるものを ctx.offer で知らせると、録画が進められます（docs/plugins.md の「録画での進め方」）");
    if (o.split !== "none") lines.push(`録れた所までは残してあります。続きは --resume を付けて録ります（${PROGRESS_FILE}）`);
  } else if (r.continues) {
    lines.push(r.stopped === "until" ? `続きは --resume を付けて録ります（--until は先の所にするか外します。${PROGRESS_FILE}）` : `続きは --resume を付けて録ります（--pages は増やすか外します。${PROGRESS_FILE}）`);
  }
  return lines;
}

/** フレーム受信からエンコーダへ書き出すまでのバッファリング遅延（ミリ秒。遅延到着したフレームもタイムスタンプ順に整列させるため）。 */
const VIDEO_LAG = 250;
/** 音声チャンク受信から書き出すまでのバッファリング遅延（ミリ秒。メインスレッド負荷で遅延した音声もタイムスタンプ順に整列させるため）。 */
const AUDIO_LAG = 1200;
/** ボイス再生完了後に次ページへ送るまでの余白時間（ミリ秒）。 */
const VOICE_GAP = 400;
/** 録画を緊急停止するディスク空き容量の下限（バイト）。 */
const DISK_FLOOR = 512 * 1024 * 1024;
/** ffmpeg のエンコード遅延による未書き込みバックログの上限（バイト。超過時はメモリ枯渇を防ぐため停止する）。 */
const BACKLOG_LIMIT = 512 * 1024 * 1024;

interface PlayerState {
  waiting: boolean;
  pages: number;
  at: [string, number] | null;
  /** サブルーチン呼び出しおよびマクロ展開のネスト深度（0 はシナリオファイルのトップレベル）。 */
  depth: number;
  ended: boolean;
  mode: string;
  /** 現在の画面が提示している選択可能な項目情報（通常の選択肢を含む）。 */
  offer: { id: number; options: (string | null)[]; targets: (string | null)[] | null; proceed: number | null } | null;
  /** @movie（スキップ可能なものを含む）または非ループ動画が再生中かどうか。 */
  playing: boolean;
  /** 有限時間の演出アニメーションが実行中かどうか。 */
  animating: boolean;
  /** 現在再生中のボイスの残り時間（ミリ秒）。 */
  voice: number;
  /** システムのオートモードが有効かどうか（カスタムシステム画面でオート状態を持たない場合は null）。 */
  auto: boolean | null;
}

/** プレイヤーの現在の実行状態を取得するブラウザ内評価式。 */
const STATE_SOURCE = `(() => {
  const l = window.__liminalia;
  const h = l.host;
  const rt = l.runtime();
  let animating = false;
  try {
    animating = document.getAnimations().some((a) => {
      const t = a.effect && a.effect.getComputedTiming();
      return a.playState === "running" && t && Number.isFinite(t.endTime);
    });
  } catch {}
  return {
    waiting: !!h.waiting,
    pages: l.pages(),
    at: rt && rt.at ? [rt.at.file, rt.at.line] : null,
    depth: rt ? rt.state.callStack.length : 0,
    ended: !!l.ended,
    mode: l.screen().mode || "",
    offer: typeof h.offered === "function" ? h.offered() : null,
    // @movie は、飛ばせるものも、流し始める前（読み込み中）から終わるまで。ほかの動画は流れている間（繰り返すものは数えない）
    playing: [...document.querySelectorAll("video")].some((v) => !v.ended && !v.loop && (!v.paused || v.classList.contains("lim-movie"))),
    animating,
    voice: h.audio && typeof h.audio.voiceRemaining === "function" ? h.audio.voiceRemaining() : 0,
    auto: l.system.status && typeof l.system.request === "function" ? !!l.system.status.auto : null,
  };
})()`;

/**
 * 再開用スナップショット（ランタイムのセーブデータおよびセーブ対象外の temp 変数）を取得するブラウザ内評価式。
 * temp 変数は進捗ファイル（liminalia-video.json）へ保存するため JSON シリアライズ可能な値のみ抽出する。
 */
const SNAPSHOT_SOURCE = `(() => {
  const rt = window.__liminalia.runtime();
  const save = rt ? rt.save() : null;
  if (!save) return null;
  let temp = null;
  try {
    temp = JSON.parse(JSON.stringify(rt.state.temp || {}));
  } catch {
    // JSON にできない temp は戻さない（セーブだけで続ける）
    temp = null;
  }
  return { save, temp };
})()`;

/** セーブデータをロードして temp 変数を復元するブラウザ内評価関数（ページ描画開始後に temp を書き戻すことで後続の文から反映させる）。 */
const LOAD_SOURCE = `async ({ save, temp }) => {
  const l = window.__liminalia;
  l.host.automated = false;
  await l.system.loadSave(save);
  const rt = l.runtime();
  if (rt && temp) {
    rt.state.temp = temp;
    rt.variablesChanged("temp");
  }
}`;

/** SNAPSHOT_SOURCE の取得結果と VideoChooser の状態を進捗ファイル保存用の ResumeSnapshot にまとめる（空の temp は省略）。 */
function snapshotOf(snap: { save: unknown; temp: Record<string, unknown> | null }, chooser: VideoChooser): ResumeSnapshot {
  return { save: snap.save, ...(snap.temp && Object.keys(snap.temp).length > 0 ? { temp: snap.temp } : {}), chooser: chooser.snapshot() as ChooserState };
}

/**
 * 対象セグメント直前の入力待ちスナップショット（lead）をロードした状態から、非録画のまま自動進行して対象セグメント（key）に突入するまで進める。
 * セグメント冒頭のトランジション等を通し録画時と同一に収録するための処理。突入できれば true、ゲーム終了または stuckMs 超過時は false を返す。
 */
async function enterSegment(page: Page, o: { key: string; split: VideoSplit; chapters: Project["config"]["chapters"]; chooser: VideoChooser; stuckMs: number }): Promise<boolean> {
  // 直前の advance でクリック待ちが解除されたことを確認してから次を送る（同一待機状態で二重に送らないため）
  let left = true;
  let lastSent = "";
  /** 直近に選択操作を行った offer ID とその実行時刻。 */
  let pickedId = -1;
  let pickedAt = 0;
  let signature = "";
  let movedAt = Date.now();
  for (;;) {
    // 状態を取得できない場合（ページクローズ等）は進行失敗として扱う
    const s = (await page.evaluate(STATE_SOURCE).catch(() => null)) as PlayerState | null;
    if (!s || s.ended || s.mode === "title") return false;
    if (s.at && s.depth === 0 && segmentKey(o.split, s.at[0], o.chapters).key === o.key) return true;
    const now = Date.now();
    const sig = JSON.stringify([s.pages, s.at, s.waiting, s.offer?.id ?? null, s.mode, s.depth]);
    if (sig !== signature || s.playing || s.voice > 0 || s.animating) {
      signature = sig;
      movedAt = now;
    }
    if (now - movedAt > o.stuckMs) return false;
    const offer = s.offer;
    if (offer) {
      // 通常の選択肢は 1 回だけ選択し、進行確認ボタン（閉じる / OK など proceed 指定）は画面が閉じなければ一定間隔で再送する
      if (pickedId !== offer.id || (offer.proceed !== null && now - pickedAt > 1000)) {
        const index = offer.proceed ?? o.chooser.pick(offer.options, offer.targets).index;
        pickedId = offer.id;
        pickedAt = now;
        // 選択呼び出しが失敗した場合は次のポーリングで再確認する
        await page.evaluate(([id, i]) => window.__liminalia!.host.chooseOffered(id, i), [offer.id, index] as const).catch(() => false);
      }
    } else if (!s.waiting) left = true;
    else if (left || JSON.stringify([s.pages, s.at]) !== lastSent) {
      left = false;
      lastSent = JSON.stringify([s.pages, s.at]);
      // advance 呼び出しが失敗した場合もスタック判定に達するまでポーリングを続ける
      await page.evaluate(() => window.__liminalia!.host.advance()).catch(() => undefined);
    }
    await page.waitForTimeout(30);
  }
}

/** システムのオートモードを切り替えるブラウザ内評価関数（@auto start / stop と同等）。 */
const AUTO_SOURCE = `(on) => window.__liminalia.system.request({ name: "auto", args: { mode: on ? "start" : "stop" } })`;

/** 開発モード右上の位置ステータス表示を非表示にするブラウザ内評価式（録画時は常に適用する）。 */
const HIDE_STATUS_SOURCE = `(() => {
  const style = document.createElement("style");
  style.textContent = ".status { display: none !important; }";
  document.head.append(style);
})()`;

/** 左上のシナリオ行オーバーレイ要素を生成・更新するブラウザ内評価関数（showLine: true の場合のみ使用）。 */
const LABEL_SOURCE = `(text) => {
  let el = document.getElementById("lim-video-line");
  if (!el) {
    el = document.createElement("div");
    el.id = "lim-video-line";
    Object.assign(el.style, { position: "fixed", left: "12px", top: "10px", zIndex: "2147483647", background: "rgba(0, 0, 0, 0.72)", color: "#ffd84a", font: "14px/1.5 ui-monospace, Menlo, 'Hiragino Sans', monospace", padding: "6px 10px", maxWidth: "70vw", whiteSpace: "pre", overflow: "hidden", pointerEvents: "none" });
    document.body.append(el);
  }
  el.textContent = text;
}`;

/** エンジン音声をキャプチャする AudioWorklet コード（16-bit PCM に変換し、約 0.1 秒ごとに末尾サンプルの出力タイムスタンプとともに送信する）。 */
const WORKLET_SOURCE = `class LiminaliaVideoTap extends AudioWorkletProcessor {
  constructor() { super(); this.parts = []; this.frames = 0; this.limit = Math.round(sampleRate / 10); }
  process(inputs) {
    const input = inputs[0];
    const n = input && input.length > 0 ? input[0].length : 128;
    const left = input && input[0];
    const right = input && (input[1] || input[0]);
    const out = new Int16Array(n * 2);
    if (left) {
      for (let i = 0; i < n; i++) {
        out[i * 2] = Math.max(-32768, Math.min(32767, Math.round(left[i] * 32767)));
        out[i * 2 + 1] = Math.max(-32768, Math.min(32767, Math.round(right[i] * 32767)));
      }
    }
    this.parts.push(out);
    this.frames += n;
    if (this.frames >= this.limit) {
      const all = new Int16Array(this.frames * 2);
      let at = 0;
      for (const p of this.parts) { all.set(p, at); at += p.length; }
      this.port.postMessage({ data: all.buffer, end: currentTime + n / sampleRate }, [all.buffer]);
      this.parts = [];
      this.frames = 0;
    }
    return true;
  }
}
registerProcessor("liminalia-video-tap", LiminaliaVideoTap);`;

/**
 * エンジンの音声出力（AudioPlayer.capture）に AudioWorklet を接続し、window.__liminaliaVideoAudio(base64, timestamp) へストリーム送信するブラウザ内評価関数。
 * timestamp は AudioContext.getOutputTimestamp() で Date.now() 基準に換算した再生時刻（ミリ秒）。サンプルレートを返す。
 */
const AUDIO_SOURCE = `async (code) => {
  const audio = window.__liminalia.host.audio;
  const ctx = audio.context;
  if (ctx.state !== "running") await ctx.resume().catch(() => undefined);
  await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: "text/javascript" })));
  const node = new AudioWorkletNode(ctx, "liminalia-video-tap", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: "explicit", channelInterpretation: "speakers" });
  const sink = ctx.createGain();
  sink.gain.value = 0;
  node.connect(sink).connect(ctx.destination);
  node.port.onmessage = (e) => {
    const ts = ctx.getOutputTimestamp();
    const perf = performance.now();
    const end = ts && ts.performanceTime > 0 ? Date.now() + (ts.performanceTime - perf) + (e.data.end - ts.contextTime) * 1000 : Date.now() - (ctx.currentTime - e.data.end) * 1000;
    const bytes = new Uint8Array(e.data.data);
    let s = "";
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    window.__liminaliaVideoAudio(btoa(s), end);
  };
  audio.capture(node);
  return { rate: ctx.sampleRate, state: ctx.state };
}`;

/** 録画実行の結果サマリー。 */
export interface VideoResult {
  pages: number;
  seconds: number;
  stopped: VideoStop;
  /** 出力した MP4 ファイルのパス一覧（セグメント順）。 */
  files: string[];
  choices: string[];
  avoided: number;
  /** 停止時点のシナリオ位置（ファイル:行）。 */
  at: string | null;
  /** --until または --pages で停止し、再開用スナップショットを進捗ファイルに保存済みかどうか（--resume で続行可能）。 */
  continues: boolean;
}

/** 現在録画中のセグメント状態。 */
interface Segment {
  record: SegmentRecord | null;
  key: string;
  writer: SegmentWriter;
  start: number;
  audio: AudioAligner | null;
  /** セグメントの終了時刻（クローズ処理開始時に設定される）。 */
  end: number | null;
  /** このセグメントの録画開始時点での累計ページ数。 */
  pagesAtStart: number;
  /** このセグメントに入る直前の入力待ちスナップショット（再録画・再開時にここから非録画で送り、セグメント先頭から録画するために保持）。 */
  lead?: ResumeSnapshot;
}

/** lim shot --video の実行本体（呼び出し元の runShot で開始位置と ffmpeg の存在を検証済み）。正常に録画完了すれば true を返す。 */
export async function runShotVideo(project: Project, o: { target: string; skip: number; language?: string; video: VideoOptions }): Promise<boolean> {
  const v = o.video;
  const split = v.split;
  const outPath = resolve(v.out);
  const folder = split === "none" ? dirname(outPath) : outPath;
  if (split === "chapter" && !project.config.chapters?.length) throw new Error("--split chapter には liminalia.json の chapters が要ります（章を書くか、--split file で分けます）");
  if (v.resume && split === "none") throw new Error("--resume は --split と一緒に使います（どこまで録ったかを出力フォルダに書くため）");
  if (v.redo !== undefined && split === "none") throw new Error("--redo は --split と一緒に使います（区切りの番号は出力フォルダの記録にあります）");
  if (v.redo !== undefined && v.resume) throw new Error("--redo と --resume は一緒に使いません（--redo は一つの区切りだけ、--resume は続きを録ります）");
  if (split === "none" && existsSync(outPath) && statSync(outPath).isDirectory()) throw new Error(`${outPath} はフォルダです（--split を付けると、フォルダに区切りごとの mp4 を書きます）`);
  mkdirSync(folder, { recursive: true });
  const until = v.until ? untilPoint(project, resolveShotTarget(project, v.until)) : null;
  const avoidChoices = [...(project.config.playtest?.avoidChoices ?? []), ...v.avoidChoices].filter((x) => x !== "");
  const avoidEndings = [...(project.config.playtest?.avoidEndings ?? []), ...v.avoidEndings].filter((x) => x !== "");
  const map = await projectStoryMap(project);
  const kinds = endingKinds(project.config.endingKinds);
  const traps = new Set(endingTraps(map, avoidEndings, kinds));
  for (const line of avoidEndingNotes(map, avoidEndings, kinds)) console.log(line);

  // 分割録画（--split）時の進捗管理と再開・再録画対象の解決
  let progress: VideoProgress | null = null;
  let resumeFrom: SegmentRecord | null = null;
  /** 再開によって上書きされる既存セグメント一覧（録画開始直前にバックアップしてから元ファイルを削除する）。 */
  let overwritten: SegmentRecord[] = [];
  if (split !== "none") {
    const old = readProgress(folder);
    if (v.redo !== undefined) {
      // 指定番号のセグメントのみ再録画する（他セグメントの MP4 や全体の完了フラグは維持する）
      if (!old) throw new Error(`${folder} に録った記録（${PROGRESS_FILE}）がありません（--redo は録った区切りを録り直します）`);
      if (old.split !== split) throw new Error(`前の録画は --split ${old.split} で分けています（同じ分け方で録り直します）`);
      resumeFrom = redoSegment(old, v.redo);
      rmSync(join(folder, resumeFrom.file), { force: true });
      progress = old;
    } else if (v.resume) {
      if (!old) throw new Error(`${folder} に録った記録（${PROGRESS_FILE}）がありません（--resume を外すと、はじめから録ります）`);
      if (old.split !== split) throw new Error(`前の録画は --split ${old.split} で分けています（同じ分け方で続けます）`);
      if (recordedToEnd(old)) {
        console.log(`動画: ${folder}（もう最後まで録ってあります。録り直すなら、フォルダを消すか別のフォルダに書きます）`);
        return true;
      }
      resumeFrom = resumePoint(old);
      if (!resumeFrom) throw new Error("続きから録れる所がありません（最初のページを録る前に止まりました）。--resume を外して録り直します（フォルダの中身を消してから）");
      // --pages 到達で停止した状態から再開する場合は、既録画ページ数より大きい --pages（または指定解除）が必要
      const from = resumeFrom.resume?.pages ?? 1;
      if (from > v.pages) throw new Error(`${from - 1} ページ目まではもう録ってあります。続けるなら --pages を ${from} 以上にするか外します`);
      // 再開対象のセグメントおよび後続の未完了セグメントは再録画対象とする（録画開始直前に既存ファイルをバックアップして削除する）
      overwritten = old.segments.filter((s) => s.n >= resumeFrom!.n);
      old.segments = old.segments.filter((s) => s.n < resumeFrom!.n);
      delete old.stopped;
      progress = old;
    } else {
      if (old) throw new Error(`${folder} には録った記録（${PROGRESS_FILE}）があります。続きから録るなら --resume を付け、録り直すならフォルダを消すか別のフォルダに書きます`);
      progress = { version: 1, project: project.config.id, split, start: o.target, segments: [], finished: false, updated: "" };
    }
  }

  // 推定出力サイズとディスク空き容量の事前チェック
  const startAt = resumeFrom ? resumeTarget(resumeFrom) : o.target;
  const pagesLeft = v.pages - (resumeFrom?.resume?.pages ?? 1) + 1;
  const estimate = estimateVideo(project, map, { start: startAt, until, pages: pagesLeft, readMs: v.readMs, audio: v.audio });
  const free = freeBytes(folder);
  console.log(`見込み: 約 ${formatDuration(estimate.seconds)}、${formatBytes(estimate.bytes)}（${estimate.pages} ページ。分かれ道はどれも通るものとして数えます）。空き: ${formatBytes(free)}`);
  if (free < estimate.bytes + DISK_FLOOR) {
    throw new Error(`空きが足りません（見込み ${formatBytes(estimate.bytes)} と残しておく ${formatBytes(DISK_FLOOR)} に対して、空き ${formatBytes(free)}）。--pages か --until で短くするか、空きを作ってから録ります`);
  }

  const lang = o.language !== undefined ? `lang=${encodeURIComponent(o.language)}` : "";
  // 録画ファイル（MP4 や liminalia-video.json）がプロジェクト内に書き出されてもライブリロードが発火しないようファイル監視を無効化する
  const { server, gameUrl: url } = await startPlayerServer(project, 0, true, { server: { watch: null } });
  const { chromium } = await import("playwright-core");
  // 音声ありの場合はユーザー操作なしの自動再生を許可しつつホスト側のスピーカー出力を抑止して実時間クロックで再生させる
  // SIGINT / SIGTERM は自前で捕捉して録画済みフレームをファイナライズしてから終了する（Playwright によるブラウザ即時終了を無効化）
  const browser = await chromium.launch({ executablePath: findChromium(), args: v.audio ? ["--autoplay-policy=no-user-gesture-required", "--disable-audio-output"] : ["--mute-audio"], handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
  const errors: string[] = [];
  let interrupted = false;
  const onSignal = () => {
    if (interrupted) process.exit(130);
    interrupted = true;
    console.log("止めています（ここまでの動画を書き終えます。もう一度押すとすぐ止めます）");
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  try {
    const page = await browser.newPage({ viewport: { width: project.screen.width, height: project.screen.height }, bypassCSP: true });
    // 長時間録画でのメモリ肥大化を防ぐため、エラーログは重複を除いて最大 200 件まで保持する
    const note = (line: string) => {
      if (errors.length < 200 && !errors.includes(line)) errors.push(line);
    };
    page.on("console", (m) => {
      if (m.type() === "error" || m.type() === "warning") note(`${m.type()}: ${m.text()}`);
    });
    page.on("pageerror", (e) => note(`pageerror: ${e.message}`));
    // ブラウザからの PCM 音声受信ハンドラ（現在録画中およびクローズ待機中のセグメントへ振り分ける）
    const open: Segment[] = [];
    await page.exposeFunction("__liminaliaVideoAudio", (b64: string, end: number) => {
      const pcm = Buffer.from(b64, "base64");
      for (const s of open) if (s.audio) for (const b of s.audio.chunk(end, pcm)) s.writer.writeAudio(b);
    });
    let chooser = new VideoChooser(v.choose, { choices: avoidChoices, traps }, resumeFrom?.resume?.chooser);
    /** 再開処理: タイトル画面を起動してからセーブデータと temp 変数を復元する（以降の入力待ち画面や動画再生は通常どおり描画させる）。 */
    const loadAt = async (at: ResumeSnapshot) => {
      await page.goto(`${url}?autostart=1&autoplay=1${lang ? `&${lang}` : ""}`);
      await page.waitForFunction(() => window.__liminalia?.screen().mode === "title", null, { timeout: 90_000 });
      await page.evaluate(`(${LOAD_SOURCE})(${JSON.stringify({ save: at.save, temp: at.temp ?? null })})`);
    };
    let entered = false;
    if (resumeFrom?.resume?.lead) {
      // 直前の入力待ちスナップショット（lead）から非録画で対象セグメント突入まで進め、冒頭のトランジションも欠落なく収録する
      await loadAt(resumeFrom.resume.lead);
      chooser = new VideoChooser(v.choose, { choices: avoidChoices, traps }, resumeFrom.resume.lead.chooser);
      entered = await enterSegment(page, { key: resumeFrom.key, split, chapters: project.config.chapters, chooser, stuckMs: v.stuckSeconds * 1000 });
      if (!entered) {
        console.log("区切りの前の所から区切りまで進められなかったので、区切りの最初のページから録ります（区切りの頭の演出は入りません）");
        chooser = new VideoChooser(v.choose, { choices: avoidChoices, traps }, resumeFrom.resume.chooser);
      }
    }
    if (resumeFrom && !entered) await loadAt(resumeFrom.resume!);
    else if (!resumeFrom) {
      // 新規開始時は ?autoplay=1 を付与し、開始位置に到達するまでの入力待ち画面や動画を自動スキップする
      await page.goto(`${url}?start=${encodeURIComponent(o.target)}&skip=${o.skip}&autostart=1&autoplay=1${lang ? `&${lang}` : ""}`);
    }
    // enterSegment でセグメント突入済みの場合は既に実行中のため開始待機をスキップして即座に録画を始める
    if (!entered) {
      await page.waitForFunction(
        (target) => {
          const l = window.__liminalia;
          return !!l && (l.ended || (l.pages() >= target && (l.host.waiting || !!l.host.offered?.())));
        },
        resumeFrom ? 0 : o.skip,
        { timeout: 90_000 },
      );
    }
    // ゲーム側で撮影保留（host.holdShot）が設定されている場合は解除されるまで待機する
    await page.waitForFunction(() => window.__liminalia?.shotReady?.() !== false, null, { timeout: 60_000 }).catch(() => undefined);
    // --until で停止した地点から再開する場合は、より先の地点を指定するか --until を外す必要がある（同一地点のままだと即座に停止するため）
    if (resumeFrom && until) {
      const s = (await page.evaluate(STATE_SOURCE)) as PlayerState;
      if (reachedUntil(until, s.at ? { file: s.at[0], line: s.at[1] } : null, s.depth)) throw new Error(`止める所（--until ${until.target}）にはもう着いています。続けるなら --until を先の所にするか外します`);
    }
    // 自動スキップモードを解除し、以降は通常のプレイヤー表示・動画再生モードに切り替える
    await page.evaluate(() => void (window.__liminalia!.host.automated = false));
    const audioFormat: AudioFormat | null = v.audio ? { rate: ((await page.evaluate(`(${AUDIO_SOURCE})(${JSON.stringify(WORKLET_SOURCE)})`)) as { rate: number }).rate, channels: 2 } : null;
    // 再開時は上書き対象の既存動画と進捗ファイルを退避してから削除する（録画開始前にエラー停止した場合は既存ファイルを損なわない）
    let backup: string | null = null;
    if (overwritten.length > 0) {
      backup = backupResume(folder, overwritten);
      console.log(`録り直す前の動画と記録: ${backup}`);
      for (const s of overwritten) rmSync(join(folder, s.file), { force: true });
    }
    const r = await record(page, project, {
      v,
      folder,
      outPath,
      progress,
      resumeFrom,
      until,
      chooser,
      audio: audioFormat,
      open,
      interrupted: () => interrupted || v.cancelled?.() === true,
    });
    for (const line of videoReport(r, { split, out: split === "none" ? outPath : folder, resumed: resumeFrom !== null, redo: v.redo !== undefined, avoiding: avoidChoices.length > 0 || avoidEndings.length > 0, stuckSeconds: v.stuckSeconds })) console.log(line);
    // 正常完了時は退避したバックアップを削除し、中断・失敗時は復旧用に残してパスを案内する
    if (backup && COMPLETE.has(r.stopped)) rmSync(backup, { recursive: true, force: true });
    else if (backup) console.log(`録り直す前の動画と記録は ${backup} に残しています`);
    for (const e of errors) console.log(e);
    return COMPLETE.has(r.stopped);
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    // ブラウザが既に閉じている場合のエラーは無視する
    await browser.close().catch(() => undefined);
    await server.close();
  }
}

/** 再開対象セグメントの残り容量見積もり用に、セーブデータ上の開始シナリオファイル名を返す。 */
function resumeTarget(s: SegmentRecord): string {
  const unit = (s.resume?.save as { position?: { unit?: unknown } } | undefined)?.position?.unit;
  return typeof unit === "string" ? unit.split("::")[0]! : s.name;
}

interface RecordContext {
  v: VideoOptions;
  folder: string;
  outPath: string;
  progress: VideoProgress | null;
  resumeFrom: SegmentRecord | null;
  until: ReturnType<typeof untilPoint> | null;
  chooser: VideoChooser;
  audio: AudioFormat | null;
  /** 音声チャンクを受け取るアクティブなセグメント配列（runShotVideo の音声コールバックと共有）。 */
  open: Segment[];
  interrupted(): boolean;
}

/** 録画のメインループを実行する（開始位置の入力待ち状態まで到達済みのページを受け取る）。 */
async function record(page: Page, project: Project, c: RecordContext): Promise<VideoResult> {
  const { v, progress } = c;
  const split = v.split;
  const sources = new Map<string, string[]>();
  const sourceLine = (file: string, line: number): string | undefined => {
    if (!sources.has(file)) {
      const path = join(project.paths.scenario, `${file}.lim`);
      sources.set(file, existsSync(path) ? readFileSync(path, "utf8").split("\n") : []);
    }
    return sources.get(file)![line - 1];
  };
  const files: string[] = [];
  const choices: string[] = [];
  const feeder = new FrameFeeder();
  const cdp = await page.context().newCDPSession(page);
  const setLabel = (text: string) => page.evaluate(`(${LABEL_SOURCE})(${JSON.stringify(text)})`);
  let state = (await page.evaluate(STATE_SOURCE)) as PlayerState;
  let label = state.at ? lineLabel(state.at[0], state.at[1], sourceLine(state.at[0], state.at[1])) : "";
  // ステータス非表示スタイル注入に失敗しても録画自体は続行する
  await page.evaluate(HIDE_STATUS_SOURCE).catch(() => undefined);
  if (v.showLine === true) await setLabel(label);
  /** 録画済みの合計時間（ミリ秒。各セグメント長の合計）。 */
  let recorded = 0;
  let failure: string | null = null;
  let seg: Segment | null = null;
  const closing: Promise<void>[] = [];
  // 開始位置の最初のページを 1 ページ目として数える（再開時はそのセグメント開始時点の累計ページ数から引き継ぐ）
  let shown = c.resumeFrom?.resume?.pages ?? 1;
  let nextNumber = c.resumeFrom?.n ?? 1;
  /** 直近の入力待ち（クリック待ちまたは選択画面）時点のスナップショットと所属セグメントキー（次セグメントの lead 候補）。 */
  let lastWait: (ResumeSnapshot & { key: string }) | null = null;
  /** lastWait を取得した待機位置の識別子（同一の待機状態で重複取得しないため）。 */
  let lastWaitAt = "";

  /** 新しい録画セグメントを開始する。 */
  const openSegment = async (key: string, name: string): Promise<Segment> => {
    const n = nextNumber++;
    const file = split === "none" ? c.outPath : join(c.folder, segmentFileName(n, name));
    const writer = await SegmentWriter.open(file, c.audio);
    const start = Date.now();
    const record: SegmentRecord | null = progress ? { n, name, key, file: segmentFileName(n, name), status: "recording" } : null;
    if (progress && record) {
      // 単一セグメント再録画（--redo）時は進捗配列内の同じ番号のエントリを置き換える
      const at = progress.segments.findIndex((x) => x.n === n);
      if (at >= 0) progress.segments[at] = record;
      else progress.segments.push(record);
      writeProgress(c.folder, progress);
    }
    const s: Segment = { record, key, writer, start, audio: c.audio ? new AudioAligner(c.audio.rate, c.audio.channels, start) : null, end: null, pagesAtStart: shown };
    c.open.push(s);
    files.push(file);
    return s;
  };

  /** セグメントの録画を終了して MP4 をファイナライズする（遅延音声の到着を待ってから閉じる。done は正常完了したセグメントか）。 */
  const closeSegment = (s: Segment, done: boolean): Promise<void> => {
    const end = Date.now();
    s.end = end;
    recorded += end - s.start;
    s.audio?.limit(end);
    for (const f of feeder.take(s.start, s.writer.frames, end)) s.writer.writeFrame(f);
    const job = (async () => {
      // 遅延到着する音声チャンクを待機する（中断・異常終了時は最小限の待機に留め、不足分は無音で埋める）
      if (s.audio) await new Promise((r) => setTimeout(r, done ? AUDIO_LAG : 200));
      const silence = s.audio?.fill(end);
      if (silence) s.writer.writeAudio(silence);
      c.open.splice(c.open.indexOf(s), 1);
      await s.writer.close(done, () => freeBytes(c.folder));
      if (s.record && progress) {
        s.record.status = done ? "done" : "recording";
        s.record.seconds = Math.round((end - s.start) / 100) / 10;
        s.record.pages = Math.max(0, shown - s.pagesAtStart + 1);
        writeProgress(c.folder, progress);
      }
    })();
    // セグメント切り替え時は前セグメントのエンコード完了を待たずに次セグメントの録画を開始する（書き込みエラーは最後に一括検証する）
    job.catch(() => undefined);
    closing.push(job);
    return job;
  };

  // 最初のセグメントキーを開始位置のシナリオファイル（再開・再録画時は対象セグメントの記録）から決定する
  const firstKey = split === "none" || !progress ? { key: "", name: "" } : c.resumeFrom ? { key: c.resumeFrom.key, name: c.resumeFrom.name } : segmentKey(split, progress.start.split("#")[0]!, project.config.chapters);
  seg = await openSegment(firstKey.key, firstKey.name);

  // CDP Screencast フレーム受信（画面に変化があったときのみ配信される）
  cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
    feeder.push(metadata.timestamp ? metadata.timestamp * 1000 : Date.now(), Buffer.from(data, "base64"));
    // セッション終了直前等で ACK 送信に失敗しても無視して録画終了処理を継続する
    cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => undefined);
  });
  const size = page.viewportSize() ?? { width: 1280, height: 720 };
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 85, maxWidth: size.width, maxHeight: size.height, everyNthFrame: 1 });
  // 一定間隔で映像フレームと無音補完データをタイムライン順に書き出しつつ、ディスク空き容量と ffmpeg のバックログを監視する
  let lastDiskCheck = Date.now();
  let lowDisk = false;
  const pump = setInterval(() => {
    const now = Date.now();
    const s = seg;
    if (!s || s.end !== null) return;
    if (feeder.ready) for (const f of feeder.take(s.start, s.writer.frames, now - VIDEO_LAG)) s.writer.writeFrame(f);
    const silence = s.audio?.fill(now - AUDIO_LAG);
    if (silence) s.writer.writeAudio(silence);
    if (s.writer.error) failure ??= s.writer.error;
    else if (s.writer.backlog > BACKLOG_LIMIT) failure ??= "ffmpeg が録る速さに追いつきません（ほかの重い処理を止めるか、--no-audio で音を外します）";
    if (now - lastDiskCheck > 20_000) {
      lastDiskCheck = now;
      if (freeBytes(c.folder) < DISK_FLOOR) lowDisk = true;
    }
  }, 100);

  const read = v.readMs;
  // エンジン標準のオート送りはシステム画面がオート機能に対応している場合のみ使用する（非対応のカスタムシステム画面では --read 間隔で送る）
  const autoMode = v.auto && state.auto !== null;
  if (v.auto && !autoMode) console.log("このシステム画面はオートを受け付けないので、--read の時間で送ります");
  const stuckMs = v.stuckSeconds * 1000;
  let lastPages = state.pages;
  let readSince: number | null = state.waiting ? Date.now() : null;
  let wasWaiting = state.waiting;
  let quietSince: number | null = null;
  let offerSince = null as { id: number; at: number } | null;
  const tried = new Map<number, number>();
  let signature = "";
  let movedAt = Date.now();
  let picks = { pages: state.pages, count: 0 };
  let endedAt: number | null = null;
  let stopped: VideoStop = "pages";
  const startedAt = Date.now();
  let progressAt = 0;
  let enteredFile = false;
  try {
    for (;;) {
      if (c.interrupted()) {
        stopped = "interrupted";
        break;
      }
      if (failure) {
        stopped = "error";
        break;
      }
      if (lowDisk) {
        stopped = "disk";
        break;
      }
      await page.waitForTimeout(50);
      try {
        state = (await page.evaluate(STATE_SOURCE)) as PlayerState;
      } catch (e) {
        failure = e instanceof Error ? e.message.split("\n")[0]! : String(e);
        stopped = "error";
        break;
      }
      const now = Date.now();
      if (state.at) {
        const next = lineLabel(state.at[0], state.at[1], sourceLine(state.at[0], state.at[1]));
        if (next !== label) {
          label = next;
          // 行ラベルの DOM 更新に失敗しても録画は続行する
          if (v.showLine === true) await setLabel(label).catch(() => undefined);
        }
      }
      const at = state.at ? { file: state.at[0], line: state.at[1] } : null;
      if (v.onProgress && now - progressAt >= 1000) {
        progressAt = now;
        v.onProgress({ pages: shown, file: at?.file ?? "", line: at?.line ?? 0, seconds: Math.floor((now - startedAt) / 1000) });
      }
      if (v.endFile && at && state.depth === 0) {
        if (at.file === v.endFile) enteredFile = true;
        else if (enteredFile) { stopped = "until"; break; }
      }
      if (reachedUntil(c.until, at, state.depth)) {
        stopped = "until";
        break;
      }
      // セグメント境界の判定（トップレベルのファイル位置のみで判定し、サブルーチン呼び出しやマクロ展開中は切り替えない）
      if (split !== "none" && at && state.depth === 0) {
        const k = segmentKey(split, at.file, project.config.chapters);
        // 単一セグメント再録画（--redo）時は次のセグメントに入った時点で録画を完了する
        if (k.key !== seg.key && v.redo !== undefined) {
          stopped = "redone";
          break;
        }
        if (k.key !== seg.key) {
          void closeSegment(seg, true);
          // 前セグメント最後の入力待ちスナップショットを新セグメントの lead として引き継ぐ（再録画時に前セグメント末尾から送って冒頭演出を収録するため）
          const lead = lastWait && lastWait.key === seg.key ? lastWait : null;
          seg = await openSegment(k.key, k.name);
          if (lead) seg.lead = { save: lead.save, ...(lead.temp ? { temp: lead.temp } : {}), chooser: lead.chooser };
        }
      }
      // 入力待ち（クリック待ちまたは選択画面）ごとにスナップショットを取得する。セグメント最初の待機は再開地点（resume）として進捗ファイルに記録し、
      // 最新の待機は次セグメント用の lead として保持する（選択実行前に取得するため VideoChooser の状態も選択前のものになる）
      const waitAt = state.offer ? `offer:${state.offer.id}` : state.waiting ? `page:${state.pages}` : "";
      if (progress && waitAt !== "" && waitAt !== lastWaitAt) {
        // スナップショット取得に失敗した場合は再開地点を更新せず次回のポーリングで再試行する
        const snap = (await page.evaluate(SNAPSHOT_SOURCE).catch(() => null)) as { save: unknown; temp: Record<string, unknown> | null } | null;
        if (snap) {
          lastWaitAt = waitAt;
          const here = snapshotOf(snap, c.chooser);
          lastWait = { ...here, key: seg.key };
          if (seg.record && !seg.record.resume) {
            seg.record.resume = { ...here, pages: shown, ...(seg.lead ? { lead: seg.lead } : {}) };
            writeProgress(c.folder, progress);
          }
        }
      }
      const sig = JSON.stringify([state.pages, state.at, state.waiting, state.offer?.id ?? null, state.mode, state.depth]);
      // @movie 再生中（スキップ可能なものを含む）、ボイス再生中、有限アニメーション実行中はスタック判定タイマーをリセットする
      if (sig !== signature || state.playing || state.voice > 0 || state.animating) {
        signature = sig;
        movedAt = now;
      }
      if (state.ended || state.mode === "title") {
        // ゲーム終了またはタイトル画面復帰後は、終了時の画面を 1.5 秒間収録してから停止する
        endedAt ??= now;
        if (now - endedAt > 1500) {
          stopped = "ended";
          break;
        }
        continue;
      }
      if (now - movedAt > stuckMs) {
        stopped = "stuck";
        break;
      }
      const offer = state.offer;
      if (offer) {
        // 選択肢および ctx.offer で提示された入力待ち画面（read ミリ秒表示してから選択する）
        if (offerSince?.id !== offer.id) {
          offerSince = { id: offer.id, at: now };
          // offer.id は単調増加するため、古い ID の試行履歴は削除する
          for (const id of tried.keys()) if (id !== offer.id) tried.delete(id);
        }
        const last = tried.get(offer.id);
        const proceed = offer.proceed;
        // 進行確認のみ（閉じる / OK など proceed 指定）は画面が閉じなければ一定間隔で再クリックし、通常の選択肢は 1 回だけ選択する
        if (now - offerSince.at >= read && (last === undefined || (proceed !== null && now - last >= read + 1000))) {
          // オートモード有効中のクリック操作はオート解除に消費されてしまうため、選択実行前に明示的にオートを停止する（次のクリック待ちで再有効化する）
          if (state.auto === true) await page.evaluate(`(${AUTO_SOURCE})(false)`).catch(() => undefined);
          const index = proceed ?? c.chooser.pick(offer.options, offer.targets).index;
          if (proceed === null) {
            // ページ数が進まないまま選択操作が上限回数を超えた場合は無限ループとみなして停止する
            if (state.pages !== picks.pages) picks = { pages: state.pages, count: 0 };
            if (++picks.count > MAX_PICKS_WITHOUT_PAGE) {
              stopped = "looping";
              break;
            }
          }
          // 画面遷移と競合して選択できなかった場合は次のポーリングで再試行する
          const ok = (await page.evaluate(([id, i]) => window.__liminalia!.host.chooseOffered(id, i), [offer.id, index] as const).catch(() => false)) as boolean;
          tried.set(offer.id, now);
          if (ok && proceed === null) choices.push(offer.options[index] ?? String(index));
        }
        continue;
      }
      offerSince = null;
      if (autoMode) {
        // オートモード進行: クリック待ち状態でオートが解除されていれば有効化し、指定ページ数を表示し終えて次へ送られた時点で停止する
        if (!state.waiting) {
          if (wasWaiting && shown >= v.pages) {
            stopped = "pages";
            break;
          }
          wasWaiting = false;
          continue;
        }
        if (!wasWaiting || state.pages !== lastPages) {
          // テキストが短く非待機状態の瞬間がポーリング間隔内に観測できなかった場合もページ番号の変化で検出する
          if (state.pages !== lastPages && shown >= v.pages) {
            stopped = "pages";
            break;
          }
          wasWaiting = true;
          if (state.pages !== lastPages) {
            lastPages = state.pages;
            shown++;
          }
        }
        // オート再有効化に失敗しても次ループ以降の処理で継続する
        if (state.auto === false) await page.evaluate(`(${AUTO_SOURCE})(true)`).catch(() => undefined);
        continue;
      }
      if (!state.waiting) {
        wasWaiting = false;
        continue;
      }
      if (!wasWaiting || state.pages !== lastPages || readSince === null) {
        // 短いテキストでは非待機状態を挟まず次の待機状態へ遷移することがあるため、ページ番号の変化や送信直後も新規待機開始として扱う
        wasWaiting = true;
        readSince = now;
        if (state.pages !== lastPages) {
          lastPages = state.pages;
          shown++;
        }
      }
      // ボイス再生中は再生完了後 VOICE_GAP ミリ秒経過するまでページ送りを待つ
      if (state.voice > 0) quietSince = null;
      else quietSince ??= now;
      if (readSince !== null && now - readSince >= read && quietSince !== null && now - quietSince >= VOICE_GAP) {
        if (shown >= v.pages) {
          stopped = "pages";
          break;
        }
        await page.evaluate(() => window.__liminalia!.host.advance());
        readSince = null;
      }
    }
    // 再開可能な停止（--until / --pages）の場合は、停止位置より先へ勝手に進まないようオートモードを解除する
    if (progress && RESUMABLE_STOPS.has(stopped) && state.auto === true) await page.evaluate(`(${AUTO_SOURCE})(false)`).catch(() => undefined);
    await page.waitForTimeout(300);
  } finally {
    clearInterval(pump);
    // Screencast 停止コマンドが失敗しても受信済みフレームで動画生成を完了させる
    await cdp.send("Page.stopScreencast").catch(() => undefined);
    // CDP セッションが既に切断されている場合のエラーは無視する
    await cdp.detach().catch(() => undefined);
  }
  if (v.requireEnd && stopped === "ended" && ((v.endFile && !enteredFile) || c.until)) {
    failure = `指定した終了地点（${v.endFile ?? c.until?.target}）に到達する前にゲームが終わりました`;
    stopped = "error";
  }
  const complete = COMPLETE.has(stopped);
  if (seg) {
    try {
      await closeSegment(seg, complete);
    } catch (e) {
      failure ??= e instanceof Error ? e.message : String(e);
    }
  }
  const results = await Promise.allSettled(closing);
  for (const r of results) if (r.status === "rejected") failure ??= r.reason instanceof Error ? r.reason.message : String(r.reason);
  let continues = false;
  // 単一セグメント再録画（--redo）時は全体の完了フラグや後続の再開点を変更せず書き戻す（対象セグメントの記録は closeSegment 内で更新済み）
  if (progress && v.redo !== undefined) writeProgress(c.folder, progress);
  else if (progress) {
    // 全体の録画完了（finished）はゲーム終了到達時のみ true とし、--until や --pages で停止した場合は直後の入力待ち状態を次セグメントの再開点として保存する
    let ended = stopped === "ended";
    if (RESUMABLE_STOPS.has(stopped) && !failure) {
      const next = await nextResume(page, { advance: stopped === "pages" && !autoMode, lastPages, shown, chooser: c.chooser, stuckMs });
      if (next === "ended") ended = true;
      else if (next) {
        const unit = (next.save as { position?: { unit?: unknown } }).position?.unit;
        const file = typeof unit === "string" ? unit.split("::")[0]! : (state.at?.[0] ?? "");
        const k = segmentKey(split, file, project.config.chapters);
        const n = nextNumber++;
        progress.segments.push({ n, name: k.name, key: k.key, file: segmentFileName(n, k.name), status: "recording", resume: next });
        continues = true;
      } else console.log("続きから録る所のセーブを取れませんでした（--resume では、最後の区切りを頭から録り直します）");
    }
    progress.finished = ended;
    // 停止位置の直後にゲーム終了へ到達していた場合は再開不要（ended）として記録する
    progress.stopped = ended ? "ended" : stopped;
    writeProgress(c.folder, progress);
  }
  if (failure && stopped !== "error") stopped = "error";
  if (failure) console.error(`録画のエラー: ${failure}`);
  return {
    pages: shown,
    seconds: Math.round(recorded / 100) / 10,
    stopped,
    files: split === "none" ? files : files.map((f) => f.slice(c.folder.length + 1)),
    choices,
    avoided: c.chooser.avoided,
    at: state.at ? `${state.at[0]}:${state.at[1]}` : null,
    continues,
  };
}

/**
 * --until または --pages で停止した位置から、非録画で次の入力待ち（クリック待ちまたは選択画面）まで進めて再開用スナップショットを取得する。
 * advance が true の場合は最初に 1 回ページ送りを行う（非オート時の --pages 停止では最終ページの読み時間が完了しているため）。
 * ゲーム終了に到達した場合は "ended"、stuckMs 以内に待機状態へ到達しなければ null を返す。
 */
async function nextResume(page: Page, o: { advance: boolean; lastPages: number; shown: number; chooser: VideoChooser; stuckMs: number }): Promise<NonNullable<SegmentRecord["resume"]> | "ended" | null> {
  // advance を送った場合は一度現在のクリック待ち状態から抜けるのを待つ（送り前の待機位置でスナップショットを取らないため）
  let left = !o.advance;
  // advance 呼び出しに失敗した場合（ページ終了中など）も後続のスタック判定でタイムアウトさせる
  if (o.advance) await page.evaluate(() => window.__liminalia!.host.advance()).catch(() => undefined);
  let signature = "";
  let movedAt = Date.now();
  for (;;) {
    await page.waitForTimeout(50);
    // 状態取得に失敗した場合（ページクローズ等）は再開用スナップショット保存を断念して null を返す
    const s = (await page.evaluate(STATE_SOURCE).catch(() => null)) as PlayerState | null;
    if (!s) return null;
    if (s.ended || s.mode === "title") return "ended";
    const now = Date.now();
    const sig = JSON.stringify([s.pages, s.at, s.waiting, s.offer?.id ?? null, s.mode, s.depth]);
    if (sig !== signature || s.playing || s.voice > 0 || s.animating) {
      signature = sig;
      movedAt = now;
    }
    if (now - movedAt > o.stuckMs) return null;
    if (!left) {
      left = !s.waiting || s.pages !== o.lastPages || !!s.offer;
      if (!left) continue;
    }
    if (!s.waiting && !s.offer) continue;
    // スナップショット取得に失敗した場合は null を返す（呼び出し側で再開点なしとして扱う）
    const snap = (await page.evaluate(SNAPSHOT_SOURCE).catch(() => null)) as { save: unknown; temp: Record<string, unknown> | null } | null;
    if (!snap) return null;
    return { ...snapshotOf(snap, o.chooser), pages: s.pages !== o.lastPages ? o.shown + 1 : o.shown };
  }
}
