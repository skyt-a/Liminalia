import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import { S } from "../strings.ts";
import { Icon } from "../ui/icon.tsx";

export interface QuickPreviewVariant {
  label: string;
  url?: string;
  run(): void;
}

export interface QuickPreviewRef {
  file: string;
  line: number;
  run(): void;
}

export interface QuickStageLayer {
  url: string;
  pos?: "left" | "center" | "right";
}

export interface QuickStageComposite {
  bgUrl?: string | undefined;
  bgColor?: string | undefined;
  sprites: readonly QuickStageLayer[];
}

export type QuickPreview =
  | { type: "image"; url: string; meta?: string; stage?: QuickStageComposite }
  | { type: "audio"; url: string; meta?: string }
  | { type: "scene"; title?: string; file: string; line: number; excerpt: readonly string[]; loadExcerpt?: () => Promise<readonly string[]>; marks?: string }
  | { type: "cast"; who: string; speaker?: string; color?: string | null; imageUrl?: string; stageBgUrl?: string; stageBgColor?: string; variants: readonly QuickPreviewVariant[] }
  | { type: "variable"; path: string; writes: readonly QuickPreviewRef[]; reads: readonly QuickPreviewRef[] }
  | { type: "text"; title?: string; lines?: readonly string[]; code?: string };

export interface QuickAudioController {
  toggle(): void;
  stop(): void;
  seek(ratio: number): void;
  playing(): boolean;
  currentTime(): number;
  duration(): number;
}

function formatSec(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const s = Math.floor(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * ⌘K パレットの右ペインで音声アセットを即座に試聴するための軽量コントローラ。
 * 候補の切り替えや ⌘K を閉じたタイミングで自動停止する。
 */
export function createQuickAudio(): QuickAudioController {
  const [playing, setPlaying] = createSignal(false);
  const [currentTime, setCurrentTime] = createSignal(0);
  const [duration, setDuration] = createSignal(0);
  let audio: HTMLAudioElement | null = null;
  let currentUrl = "";
  let activeUrl = "";

  const stop = () => {
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
      audio.src = "";
      audio = null;
    }
    currentUrl = "";
    setPlaying(false);
    setCurrentTime(0);
    setDuration(0);
  };

  const play = (url: string) => {
    if (audio && currentUrl === url && !audio.paused) {
      stop();
      return;
    }
    stop();
    try {
      const el = new Audio(url);
      el.volume = 0.65;
      el.addEventListener("loadedmetadata", () => {
        if (audio === el && Number.isFinite(el.duration)) setDuration(el.duration);
      });
      el.addEventListener("timeupdate", () => {
        if (audio === el) setCurrentTime(el.currentTime);
      });
      el.addEventListener("ended", () => {
        if (audio === el) {
          setPlaying(false);
          setCurrentTime(0);
        }
      });
      el.addEventListener("error", () => {
        if (audio === el) setPlaying(false);
      });
      audio = el;
      currentUrl = url;
      setPlaying(true);
      void el.play().catch(() => {
        // 自動再生制限やデコード失敗時は試聴を停止状態に戻すだけにする
        if (audio === el) setPlaying(false);
      });
    } catch {
      // Audio API 非対応環境では試聴を無効として扱う
      setPlaying(false);
    }
  };

  return {
    toggle: () => {
      if (activeUrl) play(activeUrl);
    },
    stop,
    seek: (ratio: number) => {
      if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
      const clamped = Math.max(0, Math.min(1, ratio));
      audio.currentTime = clamped * audio.duration;
      setCurrentTime(audio.currentTime);
    },
    playing,
    currentTime,
    duration,
    // 内部用: 表示中の音声 URL を同期する
    ...({
      setUrl(url: string) {
        if (activeUrl !== url) {
          activeUrl = url;
          if (currentUrl && currentUrl !== url) stop();
        }
      },
    } as Record<string, unknown>),
  };
}

/** 現在のステージ（背景＋立ち絵）を 16:9 のミニフレームに合成表示する。 */
function StageComposite(props: { bgUrl?: string | undefined; bgColor?: string | undefined; sprites: readonly QuickStageLayer[] }) {
  return (
    <div class="quick-stage" style={props.bgColor && !props.bgUrl ? { background: props.bgColor } : undefined}>
      <Show when={props.bgUrl}>
        <img class="quick-stage-bg" src={props.bgUrl} alt="" />
      </Show>
      <div class="quick-stage-sprites">
        <For each={props.sprites}>
          {(sp) => <img class={["quick-stage-sprite", sp.pos ? `pos-${sp.pos}` : "pos-center"]} src={sp.url} alt="" />}
        </For>
      </div>
    </div>
  );
}

/**
 * ⌘K パレットの右ペイン: 選択中項目のライブプレビュー（ステージ合成、画像、音声試聴、シーン抜粋、キャラクター差分、変数参照、コード）。
 */
export function QuickPreviewPane(props: {
  preview: QuickPreview | undefined;
  audio: QuickAudioController;
  audioKeyHint: string;
  runAndClose(fn: () => void): void;
}) {
  const [hoveredVariantUrl, setHoveredVariantUrl] = createSignal<string | null>(null);
  const [loadedExcerpt, setLoadedExcerpt] = createSignal<readonly string[] | null>(null);
  let excerptReq = 0;

  createEffect(
    () => props.preview,
    (p) => {
      setHoveredVariantUrl(null);
      setLoadedExcerpt(null);
      const req = ++excerptReq;
      const setter = (props.audio as unknown as { setUrl?: (u: string) => void }).setUrl;
      if (p?.type === "audio") setter?.(p.url);
      else {
        setter?.("");
        props.audio.stop();
      }
      if (p?.type === "scene" && p.loadExcerpt) {
        void p
          .loadExcerpt()
          .then((lines) => {
            if (req === excerptReq && lines.length > 0) setLoadedExcerpt(lines);
          })
          .catch(() => {
            // 別ファイルの読み込みに失敗しても既存の 1 行目抜粋をそのまま表示する
          });
      }
    },
  );

  onCleanup(() => props.audio.stop());

  const P = S.palette;

  return (
    <>
      {(() => {
        const p = props.preview;
        if (!p) return null;
        if (p.type === "image") {
          return (
            <div class="quick-preview">
              <Show
                when={p.stage && (p.stage.bgUrl || p.stage.bgColor || p.stage.sprites.length > 0)}
                fallback={
                  <div class="quick-preview-media">
                    <img class="quick-preview-img" src={p.url} alt="" />
                  </div>
                }
              >
                <StageComposite bgUrl={p.stage!.bgUrl} bgColor={p.stage!.bgColor} sprites={p.stage!.sprites} />
              </Show>
              <Show when={p.meta}>
                <div class="quick-preview-meta">{p.meta}</div>
              </Show>
            </div>
          );
        }
        if (p.type === "audio") {
          const pct = () => {
            const d = props.audio.duration();
            return d > 0 ? Math.min(100, (props.audio.currentTime() / d) * 100) : 0;
          };
          return (
            <div class="quick-preview">
              <div class="quick-preview-audio">
                <button
                  type="button"
                  class={["quick-audio-btn", { playing: props.audio.playing() }]}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    props.audio.toggle();
                  }}
                >
                  <Icon name={props.audio.playing() ? "pause" : "play"} />
                  <span>{props.audio.playing() ? P.stopPreview : P.playPreview}</span>
                  <kbd>{props.audioKeyHint}</kbd>
                </button>
                <Show when={props.audio.duration() > 0 || props.audio.playing()}>
                  <div class="quick-audio-bar-wrap">
                    <div
                      class="quick-audio-bar"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        const rect = e.currentTarget.getBoundingClientRect();
                        if (rect.width > 0) props.audio.seek((e.clientX - rect.left) / rect.width);
                      }}
                    >
                      <div class="quick-audio-fill" style={{ width: `${pct()}%` }} />
                    </div>
                    <span class="quick-audio-time">
                      {formatSec(props.audio.currentTime())} / {formatSec(props.audio.duration())}
                    </span>
                  </div>
                </Show>
              </div>
              <Show when={p.meta}>
                <div class="quick-preview-meta">{p.meta}</div>
              </Show>
            </div>
          );
        }
        if (p.type === "scene") {
          const lines = () => loadedExcerpt() ?? p.excerpt;
          return (
            <div class="quick-preview">
              <Show when={p.title}>
                <div class="quick-preview-title">{p.title}</div>
              </Show>
              <div class="quick-preview-meta">
                {p.file}.lim {p.line}
                <Show when={p.marks}>
                  <span class="quick-preview-marks">{p.marks}</span>
                </Show>
              </div>
              <Show when={lines().length > 0}>
                <pre class="quick-preview-code">{lines().join("\n")}</pre>
              </Show>
            </div>
          );
        }
        if (p.type === "cast") {
          const shownUrl = () => hoveredVariantUrl() ?? p.imageUrl ?? "";
          const hasStageBg = () => !!(p.stageBgUrl || p.stageBgColor);
          return (
            <div class="quick-preview">
              <div class="quick-preview-cast-head">
                <Show when={p.color}>
                  <span class="quick-preview-swatch" style={{ background: p.color! }} />
                </Show>
                <span class="quick-preview-title">{p.who}</span>
                <Show when={p.speaker && p.speaker !== p.who}>
                  <span class="quick-preview-meta">{p.speaker}</span>
                </Show>
              </div>
              <Show when={shownUrl()}>
                <Show
                  when={hasStageBg()}
                  fallback={
                    <div class="quick-preview-media quick-preview-portrait">
                      <img class="quick-preview-img" src={shownUrl()} alt="" />
                    </div>
                  }
                >
                  <StageComposite bgUrl={p.stageBgUrl} bgColor={p.stageBgColor} sprites={[{ url: shownUrl(), pos: "center" }]} />
                </Show>
              </Show>
              <Show when={p.variants.length > 0}>
                <div class="quick-preview-section">{P.variants}</div>
                <div class="quick-preview-chips">
                  <For each={p.variants}>
                    {(v) => (
                      <button
                        type="button"
                        class="quick-preview-chip"
                        onMouseEnter={() => v.url && setHoveredVariantUrl(v.url)}
                        onMouseLeave={() => setHoveredVariantUrl(null)}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          props.runAndClose(v.run);
                        }}
                      >
                        {v.label}
                      </button>
                    )}
                  </For>
                </div>
              </Show>
            </div>
          );
        }
        if (p.type === "variable") {
          return (
            <div class="quick-preview">
              <div class="quick-preview-title">{p.path}</div>
              <Show when={p.writes.length > 0}>
                <div class="quick-preview-section">{P.writes(p.writes.length)}</div>
                <ul class="quick-preview-refs">
                  <For each={p.writes.slice(0, 6)}>
                    {(ref) => (
                      <li>
                        <button
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            props.runAndClose(ref.run);
                          }}
                        >
                          {ref.file}.lim {ref.line}
                        </button>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
              <Show when={p.reads.length > 0}>
                <div class="quick-preview-section">{P.reads(p.reads.length)}</div>
                <ul class="quick-preview-refs">
                  <For each={p.reads.slice(0, 6)}>
                    {(ref) => (
                      <li>
                        <button
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            props.runAndClose(ref.run);
                          }}
                        >
                          {ref.file}.lim {ref.line}
                        </button>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            </div>
          );
        }
        return (
          <div class="quick-preview">
            <Show when={p.title}>
              <div class="quick-preview-title">{p.title}</div>
            </Show>
            <Show when={p.code}>
              <pre class="quick-preview-code">{p.code}</pre>
            </Show>
            <Show when={p.lines && p.lines.length > 0}>
              <div class="quick-preview-lines">
                <For each={p.lines}>{(l) => <p>{l}</p>}</For>
              </div>
            </Show>
          </div>
        );
      })()}
    </>
  );
}
