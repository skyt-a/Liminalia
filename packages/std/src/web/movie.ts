import type { StageState, Value } from "@liminalia/runtime";
import { keepAwake, type Renderer, type RenderContext, type Restorer } from "@liminalia/web";
import { bgMovie as bgMovieState, type BgMovie } from "../commands/movie.ts";
import "./movie.css";

/**
 * 全画面動画再生（@movie、TyranoScript の [movie bgmode=false] 相当）の描画処理。
 * 黒背景の全画面ビデオを配置し、再生終了後に要素を除去して進行する。
 * skip=true の動画、または skip-seen（既定 true）で一度最後まで視聴済みの動画（システム変数 movies_watched に記録）はスキップ可能とし、
 * クリック・決定キー・タップやスキップモード開始で即座に終了する（スキップ再生中は再生自体を省略）。
 * スキップ不可の動画はスキップ再生中も再生する（ただし開発用の ?skip=N 早送り中は省略）。
 * 自動検証（lim playtest / lim shot）時はコマンド側の autoplay により描画せず通過する（commands/movie.ts）。
 * 再生中はクイックメニューを非表示にし（menu=true で維持）、画面スリープ防止（Wake Lock）を有効化する。
 */
let active: { video: HTMLVideoElement; end: () => void } | null = null;

/** 視聴完了した動画を記録する全セーブ共通システム変数名（動画ファイルパス → true）。 */
export const MOVIES_WATCHED = "movies_watched";

function watched(ctx: RenderContext): Record<string, Value> | null {
  const vars = ctx.host.system?.systemVariables;
  if (!vars) return null;
  const v = vars[MOVIES_WATCHED];
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, Value>) : null;
}

export async function movie(ctx: RenderContext, a: Record<string, Value>, wait: boolean): Promise<void> {
  removeMovie();
  const file = String(a.file ?? "");
  const skippable = a.skip === true || (a["skip-seen"] !== false && watched(ctx)?.[file] === true);
  if (ctx.skipping && (skippable || ctx.host.devSkipping)) return;
  const video = document.createElement("video");
  video.className = "lim-movie";
  video.src = ctx.asset("video", file);
  video.muted = a.mute === true;
  // 実効音量は コマンドの volume × コンフィグの動画音量（ui.sound.movie の分類）× マスター音量（ミュート設定も連動）
  ctx.audio.bindMedia(video, typeof a.volume === "number" ? a.volume : 100);
  video.playsInline = true;
  Object.assign(video.style, { position: "absolute", inset: "0", width: "100%", height: "100%", background: "#000", display: "none", opacity: "0" });
  // 字幕（WebVTT）トラック。mode が "disabled" のままだとブラウザがファイルをフェッチせず load イベントも発火しない。
  // また WebKit は動的に追加した default 付き track を自動で "showing" にしないため、load 完了後に明示的に "showing" へ切り替える。
  const subtitles = typeof a.subtitles === "string" && a.subtitles !== "" ? a.subtitles : "";
  if (subtitles) {
    const track = document.createElement("track");
    track.kind = "subtitles";
    track.default = true;
    track.src = ctx.asset("video", subtitles);
    video.append(track);
  }
  ctx.layers.overlay.append(video);
  const uncover = a.menu === true ? () => undefined : ctx.host.coverUi();

  keepAwake("movie", true);
  let offSkip: () => void = () => undefined;
  let ended = false;
  const done = new Promise<void>((resolve) => {
    const end = () => {
      if (ended) return;
      ended = true;
      if (active?.video === video) active = null;
      offSkip();
      keepAwake("movie", false);
      uncover();
      video.pause();
      video.remove();
      resolve();
    };
    active = { video, end };
    video.addEventListener(
      "ended",
      () => {
        // 最後まで再生完了したらシステム変数に視聴済みとして記録する（次回以降 skip-seen でスキップ可能になる）
        const system = ctx.host.system;
        if (system) {
          const seen = watched(ctx) ?? ((system.systemVariables[MOVIES_WATCHED] = {}) as Record<string, Value>);
          if (seen[file] !== true) {
            seen[file] = true;
            system.saveSystemVariables();
          }
        }
        end();
      },
      { once: true },
    );
    video.addEventListener("error", () => {
      console.warn(`動画を再生できません: ${video.src}`);
      end();
    });
    if (skippable) {
      video.addEventListener("click", (e) => {
        e.stopPropagation();
        end();
      });
      // 決定キーや host.advance() による進行要求、およびスキップ開始時にも再生を終了する
      offSkip = ctx.host.onSkipRequest(end);
    } else {
      // スキップ不可時はクリックイベントがステージの本文送りへ伝播しないよう遮断する
      video.addEventListener("click", (e) => e.stopPropagation());
    }
  });

  video.addEventListener(
    "canplay",
    () => {
      video.style.display = "";
      void ctx.fade(video, 1, typeof a.time === "number" ? a.time : 0);
      video.play().catch(() => {
        // 音声付き自動再生がブラウザに拒否された場合はミュートに切り替えて再生を再試行する
        video.muted = true;
        void video.play().catch(() => active?.end());
      });
    },
    { once: true },
  );
  video.load();
  const track = video.querySelector("track");
  if (track) track.track.mode = "showing";
  if (wait) await done;
}

/** セーブデータのロード時などに再生中の動画を停止して除去する。 */
export function removeMovie(): void {
  active?.end();
  active = null;
}

// ---- @bg-movie ----

/**
 * 背景動画（@bg-movie）。背景画像の前面・立ち絵の背面に配置する（TyranoScript の [bgmovie] 互換）。
 * 再生中に次の @bg-movie が呼ばれた場合は現在の動画のループを解除し、再生完了時点で次の動画へ切り替える。
 */
let queued: BgMovie | null = null;

function bgMovieLayer(ctx: RenderContext): HTMLDivElement {
  let layer = ctx.camera.querySelector<HTMLDivElement>(":scope > .lim-bgmovie");
  if (!layer) {
    layer = document.createElement("div");
    layer.className = "lim-bgmovie";
    ctx.layers.background.after(layer);
  }
  return layer;
}

function currentBgVideo(ctx: RenderContext): HTMLVideoElement | null {
  return bgMovieLayer(ctx).querySelector<HTMLVideoElement>(":scope > video:not([data-transient])");
}

function startBgMovie(ctx: RenderContext, m: BgMovie, fade: number): HTMLVideoElement {
  const layer = bgMovieLayer(ctx);
  const video = document.createElement("video");
  video.src = ctx.asset("video", m.file);
  video.loop = m.loop;
  video.muted = m.mute;
  ctx.audio.bindMedia(video, m.volume);
  video.playsInline = true;
  video.style.opacity = "0";
  layer.append(video);
  video.addEventListener("ended", () => {
    if (!queued) return;
    const next = queued;
    queued = null;
    const after = startBgMovie(ctx, next, 0);
    // 次の背景動画が再生可能（canplay）になってから旧動画要素を除去してちらつきを防ぐ
    after.addEventListener("canplay", () => video.remove(), { once: true });
  });
  // 音声付き自動再生がブロックされた場合はミュートして再試行し、それでも失敗した場合（非対応コーデック等）はコンソールに警告を出す
  video.play().catch(() => {
    video.muted = true;
    void video.play().catch((e: unknown) => console.warn(`背景の動画を再生できません: ${m.file}`, e));
  });
  void ctx.fade(video, 1, fade);
  return video;
}

function bgMovieArgs(a: Record<string, Value>): BgMovie {
  return { file: String(a.file ?? ""), volume: typeof a.volume === "number" ? a.volume : 100, loop: a.loop !== false, mute: a.mute === true };
}

function bgMovie(ctx: RenderContext, a: Record<string, Value>): void {
  const current = currentBgVideo(ctx);
  if (current && !current.ended) {
    current.loop = false;
    queued = bgMovieArgs(a);
    return;
  }
  current?.remove();
  startBgMovie(ctx, bgMovieArgs(a), ctx.time(typeof a.time === "number" ? a.time : 300));
}

async function stopBgMovie(ctx: RenderContext, a: Record<string, Value>, wait: boolean): Promise<void> {
  queued = null;
  const videos = [...bgMovieLayer(ctx).querySelectorAll("video")];
  for (const v of videos) v.dataset.transient = "";
  const done = Promise.all(videos.map((v) => ctx.fade(v, 0, ctx.time(typeof a.time === "number" ? a.time : 300)))).then(() => {
    for (const v of videos) {
      v.pause();
      v.remove();
    }
  });
  if (wait) await done;
}

/** 背景動画のループを解除して現在の再生終了まで待機する（スキップ再生中は待機しない）。 */
async function waitBgMovie(ctx: RenderContext): Promise<void> {
  const video = currentBgVideo(ctx);
  if (!video || video.ended) return;
  video.loop = false;
  if (ctx.skipping) return;
  await new Promise<void>((resolve) => {
    video.addEventListener("ended", () => resolve(), { once: true });
    video.addEventListener("error", () => resolve(), { once: true });
  });
}

/** セーブデータのロード時にステージ状態の背景動画を先頭から再生し直す。 */
function restoreBgMovie(ctx: RenderContext, stage: StageState): void {
  queued = null;
  for (const v of bgMovieLayer(ctx).querySelectorAll("video")) {
    v.pause();
    v.remove();
  }
  const m = bgMovieState(stage.extra);
  if (m) startBgMovie(ctx, m, 0);
}

export const bgMovieRenderers: Record<string, Renderer> = {
  "bg-movie": (ctx, a) => bgMovie(ctx, a),
  "stop-bg-movie": (ctx, a, wait) => stopBgMovie(ctx, a, wait),
  "wait-bg-movie": (ctx) => waitBgMovie(ctx),
};

export const bgMovieRestorers: Restorer[] = [restoreBgMovie];
