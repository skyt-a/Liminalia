import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js";
import type { Api } from "./api.ts";
import { middleTruncated } from "./dom.ts";
import { errorText } from "./errors.ts";
import {
  AUDIO_COMPRESS_BITRATES,
  AUDIO_COMPRESS_FORMATS,
  canCompressAsset,
  compressionDelta,
  computeImageDiff,
  defaultImageOptions,
  IMAGE_COMPRESS_FORMATS,
  IMAGE_RESIZE_PRESETS,
  imageFormatInfo,
  replacedAssetPath,
  targetDimensions,
  type AudioCompressBitrate,
  type AudioCompressFormat,
  type DiffStats,
  type ImageCompressFormat,
  type ImageResizePreset,
} from "./model/asset-compress.ts";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";
import { closeOnOutside, Modal } from "./ui/modal.tsx";

export interface AssetCompressProps {
  api: Api;
  kind: string;
  file: { path: string; bytes: number; width?: number | undefined; height?: number | undefined };
  url: string;
  screen: { width: number; height: number };
  apply(to: string, blob: Blob, beforeBytes: number): Promise<boolean>;
  close(): void;
}

type CompareMode = "slider" | "side" | "diff";

/** 差分計算時の最大辺ピクセル数（4K 画像でも数十ミリ秒以内に差分ヒートマップを描画できるようにする上限）。 */
const DIFF_MAX_SIDE = 1280;

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const whole = Math.floor(sec);
  const m = Math.floor(whole / 60);
  const s = whole % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** `OffscreenCanvas` を使って `ImageBitmap` を指定サイズ・フォーマットの圧縮 `Blob` にエンコードする。 */
async function encodeImageBitmap(bitmap: ImageBitmap, width: number, height: number, format: ImageCompressFormat, quality: number): Promise<Blob> {
  const { mime, lossy } = imageFormatInfo(format);
  if (typeof OffscreenCanvas === "undefined") throw new Error("OffscreenCanvas is unavailable");
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D context is unavailable");
  if (format === "jpeg") {
    // 透過 PNG を JPEG へ変換する際は透過部分が黒潰れしないよう白背景を敷く
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
  }
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, width, height);
  return await canvas.convertToBlob({ type: mime, ...(lossy ? { quality: quality / 100 } : {}) });
}

/**
 * 大容量の素材（画像・音声）を Studio 上で圧縮し、前後比較（ファイルサイズ・画質スライダー・並列表示・ピクセル差分・音声 A/B 試聴）を
 * 確認してから差し替えるモーダル。拡張子が変わる場合は参照箇所も一括更新し、⌘Z で元に戻せる。
 */
export function AssetCompressModal(props: AssetCompressProps) {
  const media = createMemo(() => canCompressAsset(props.file.path));
  const fullPath = () => `${props.kind}/${props.file.path}`;
  return (
    <Show when={media()}>
      {(kindMedia) => (
        <Modal closed={props.close} back>
          <dialog class="dialog asset-compress-dialog" aria-labelledby="asset-compress-title" onMouseDown={closeOnOutside}>
            <div class="asset-compress-head">
              <div class="asset-compress-head-text">
                <h2 id="asset-compress-title">{S.assets.compress.title}</h2>
                <span class="asset-compress-path" title={fullPath()}>{middleTruncated(fullPath())}</span>
              </div>
              <button type="button" class="ghost icon-btn" title={S.assets.compress.close} aria-label={S.assets.compress.close} onClick={() => props.close()}>
                <Icon name="close" />
              </button>
            </div>
            <Show
              when={kindMedia() === "image"}
              fallback={<AudioCompressBody api={props.api} kind={props.kind} file={props.file} url={props.url} apply={props.apply} close={props.close} />}
            >
              <ImageCompressBody kind={props.kind} file={props.file} url={props.url} screen={props.screen} apply={props.apply} close={props.close} />
            </Show>
          </dialog>
        </Modal>
      )}
    </Show>
  );
}

function ImageCompressBody(props: {
  kind: string;
  file: { path: string; bytes: number; width?: number | undefined; height?: number | undefined };
  url: string;
  screen: { width: number; height: number };
  apply(to: string, blob: Blob, beforeBytes: number): Promise<boolean>;
  close(): void;
}) {
  const C = S.assets.compress;
  const T = S.assets;
  const defaults = untrack(() => defaultImageOptions(props.kind, props.file.width, props.file.height, props.screen));
  const [format, setFormat] = createSignal<ImageCompressFormat>(defaults.format);
  const [quality, setQuality] = createSignal(defaults.quality);
  const [resize, setResize] = createSignal<ImageResizePreset>(defaults.resize);
  const [mode, setMode] = createSignal<CompareMode>("slider");
  const [zoom, setZoom] = createSignal<"fit" | "actual">("fit");
  const [split, setSplit] = createSignal(50);

  const [sourceBitmap, setSourceBitmap] = createSignal<ImageBitmap | null>(null);
  const [sourceSize, setSourceSize] = createSignal<{ width: number; height: number }>(
    untrack(() => ({
      width: props.file.width ?? 0,
      height: props.file.height ?? 0,
    })),
  );
  const [result, setResult] = createSignal<{ blob: Blob; url: string; width: number; height: number } | null>(null);
  const [busy, setBusy] = createSignal(true);
  const [applying, setApplying] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [diffStats, setDiffStats] = createSignal<DiffStats | null>(null);

  let diffCanvas: HTMLCanvasElement | null = null;
  let stageEl: HTMLDivElement | null = null;
  let dragging = false;

  // 元画像を1回だけデコードして ImageBitmap として保持する
  createEffect(
    () => props.url,
    (srcUrl) => {
      const controller = new AbortController();
      let activeBitmap: ImageBitmap | null = null;
      setBusy(true);
      setError(null);
      void (async () => {
        try {
          const res = await fetch(srcUrl, { signal: controller.signal });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const blob = await res.blob();
          const bitmap = await createImageBitmap(blob);
          if (controller.signal.aborted) {
            bitmap.close();
            return;
          }
          activeBitmap = bitmap;
          setSourceSize({ width: bitmap.width, height: bitmap.height });
          setSourceBitmap(bitmap);
        } catch (e) {
          if (!controller.signal.aborted) {
            setError(C.failed(errorText(e)));
            setBusy(false);
          }
        }
      })();
      return () => {
        controller.abort();
        activeBitmap?.close();
        setSourceBitmap(null);
      };
    },
  );

  const targetSize = createMemo(() => {
    const s = sourceSize();
    return targetDimensions(s.width, s.height, resize(), props.screen);
  });

  const nextPath = createMemo(() => replacedAssetPath(props.file.path, imageFormatInfo(format()).ext));
  const resized = createMemo(() => {
    const s = sourceSize();
    const t = targetSize();
    return s.width > 0 && (t.width !== s.width || t.height !== s.height);
  });

  // 圧縮設定の変更時はデバウンスして再エンコードする
  let encodeSeq = 0;
  let lastObjectUrl: string | null = null;
  onCleanup(() => {
    if (lastObjectUrl) URL.revokeObjectURL(lastObjectUrl);
  });

  createEffect(
    () => ({ bitmap: sourceBitmap(), format: format(), quality: quality(), size: targetSize() }),
    (cfg) => {
      if (!cfg.bitmap || cfg.size.width <= 0 || cfg.size.height <= 0) return;
      const seq = ++encodeSeq;
      setBusy(true);
      setError(null);
      const timer = setTimeout(() => {
        void (async () => {
          try {
            const blob = await encodeImageBitmap(cfg.bitmap!, cfg.size.width, cfg.size.height, cfg.format, cfg.quality);
            if (seq !== encodeSeq) return;
            const url = URL.createObjectURL(blob);
            if (lastObjectUrl) URL.revokeObjectURL(lastObjectUrl);
            lastObjectUrl = url;
            setResult({ blob, url, width: cfg.size.width, height: cfg.size.height });
          } catch (e) {
            if (seq === encodeSeq) setError(C.failed(errorText(e)));
          } finally {
            if (seq === encodeSeq) setBusy(false);
          }
        })();
      }, 90);
      return () => clearTimeout(timer);
    },
  );

  // 差分表示モード中は圧縮前後のピクセル差分を計算して canvas に描画する
  let diffSeq = 0;
  createEffect(
    () => ({ active: mode() === "diff", before: sourceBitmap(), after: result()?.blob ?? null }),
    (state) => {
      if (!state.active || !state.before || !state.after) {
        setDiffStats(null);
        return;
      }
      const seq = ++diffSeq;
      void (async () => {
        let afterBitmap: ImageBitmap | null = null;
        try {
          afterBitmap = await createImageBitmap(state.after!);
          if (seq !== diffSeq || !diffCanvas || typeof OffscreenCanvas === "undefined") return;
          const scale = Math.min(1, DIFF_MAX_SIDE / Math.max(state.before!.width, state.before!.height));
          const w = Math.max(1, Math.round(state.before!.width * scale));
          const h = Math.max(1, Math.round(state.before!.height * scale));
          const cBefore = new OffscreenCanvas(w, h);
          const ctxBefore = cBefore.getContext("2d");
          const cAfter = new OffscreenCanvas(w, h);
          const ctxAfter = cAfter.getContext("2d");
          if (!ctxBefore || !ctxAfter) return;
          ctxBefore.drawImage(state.before!, 0, 0, w, h);
          ctxAfter.drawImage(afterBitmap, 0, 0, w, h);
          const dBefore = ctxBefore.getImageData(0, 0, w, h).data;
          const dAfter = ctxAfter.getImageData(0, 0, w, h).data;
          diffCanvas.width = w;
          diffCanvas.height = h;
          const ctxOut = diffCanvas.getContext("2d");
          if (!ctxOut) return;
          const outImage = ctxOut.createImageData(w, h);
          const stats = computeImageDiff(dBefore, dAfter, outImage.data);
          ctxOut.putImageData(outImage, 0, 0);
          if (seq === diffSeq) setDiffStats(stats);
        } catch {
          // 差分計算の中断やデコード失敗時は統計値のみクリアする
          if (seq === diffSeq) setDiffStats(null);
        } finally {
          afterBitmap?.close();
        }
      })();
    },
  );

  const delta = createMemo(() => {
    const r = result();
    return r ? compressionDelta(props.file.bytes, r.blob.size) : null;
  });

  const updateSplit = (clientX: number) => {
    if (!stageEl) return;
    const rect = stageEl.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSplit(Math.max(0, Math.min(100, Math.round(pct * 10) / 10)));
  };

  const apply = async () => {
    const r = result();
    if (!r || applying() || busy()) return;
    setApplying(true);
    try {
      if (await props.apply(nextPath(), r.blob, props.file.bytes)) props.close();
    } finally {
      setApplying(false);
    }
  };

  const lossy = () => imageFormatInfo(format()).lossy;
  const formatLabel = (f: ImageCompressFormat) => (f === "webp" ? "WebP" : f === "jpeg" ? "JPEG" : "PNG");

  return (
    <div class="asset-compress-body">
      <div class="asset-compress-controls">
        <label class="asset-compress-field">
          <span>{C.format}</span>
          <select aria-label={C.format} value={format()} onChange={(e) => setFormat(e.currentTarget.value as ImageCompressFormat)}>
            <For each={IMAGE_COMPRESS_FORMATS}>{(f) => <option value={f}>{formatLabel(f)}</option>}</For>
          </select>
        </label>
        <label class="asset-compress-field is-quality">
          <span>{`${C.quality} ${quality()}%`}</span>
          <input
            type="range"
            min="40"
            max="95"
            step="1"
            aria-label={C.quality}
            disabled={!lossy()}
            value={String(quality())}
            onInput={(e) => setQuality(Number(e.currentTarget.value))}
          />
        </label>
        <label class="asset-compress-field">
          <span>{C.resize}</span>
          <select aria-label={C.resize} value={resize()} onChange={(e) => setResize(e.currentTarget.value as ImageResizePreset)}>
            <For each={IMAGE_RESIZE_PRESETS}>
              {(p) => {
                const dim = () => {
                  const s = sourceSize();
                  if (s.width <= 0) return "";
                  const d = targetDimensions(s.width, s.height, p, props.screen);
                  return S.paren(T.size(d.width, d.height));
                };
                return <option value={p}>{`${C.resizeLabels[p]!}${dim()}`}</option>;
              }}
            </For>
          </select>
        </label>
        <div class="asset-compress-view-modes">
          <div class="segmented" role="group" aria-label={C.title}>
            <button type="button" class={{ on: mode() === "slider" }} aria-pressed={mode() === "slider" ? "true" : "false"} onClick={() => setMode("slider")}>
              {C.modeSlider}
            </button>
            <button type="button" class={{ on: mode() === "side" }} aria-pressed={mode() === "side" ? "true" : "false"} onClick={() => setMode("side")}>
              {C.modeSide}
            </button>
            <button type="button" class={{ on: mode() === "diff" }} aria-pressed={mode() === "diff" ? "true" : "false"} onClick={() => setMode("diff")}>
              {C.modeDiff}
            </button>
          </div>
          <div class="segmented" role="group">
            <button type="button" class={{ on: zoom() === "fit" }} aria-pressed={zoom() === "fit" ? "true" : "false"} onClick={() => setZoom("fit")}>
              {C.zoomFit}
            </button>
            <button type="button" class={{ on: zoom() === "actual" }} aria-pressed={zoom() === "actual" ? "true" : "false"} onClick={() => setZoom("actual")}>
              {C.zoomActual}
            </button>
          </div>
        </div>
      </div>

      <Show when={error()}>{(msg) => <p class="asset-compress-error" role="alert">{msg()}</p>}</Show>

      <div class={["asset-compress-stage", `is-${mode()}`, { "is-actual": zoom() === "actual" }]}>
        <Show when={mode() === "slider"}>
          <div class="asset-compress-slider-outer">
            <div
              class="asset-compress-slider-wrap"
              ref={(el) => (stageEl = el)}
              onPointerDown={(e) => {
                dragging = true;
                e.currentTarget.setPointerCapture(e.pointerId);
                updateSplit(e.clientX);
              }}
              onPointerMove={(e) => {
                if (dragging) updateSplit(e.clientX);
              }}
              onPointerUp={() => {
                dragging = false;
              }}
              onPointerCancel={() => {
                dragging = false;
              }}
            >
              <img class="asset-compress-img is-before" src={props.url} alt={C.before} draggable="false" />
              <Show when={result()}>
                {(r) => (
                  <img
                    class="asset-compress-img is-after"
                    src={r().url}
                    alt={C.after}
                    draggable="false"
                    style={{ "clip-path": `inset(0 0 0 ${split()}%)` }}
                  />
                )}
              </Show>
              <span class="asset-compress-badge is-left">{C.before}</span>
              <span class="asset-compress-badge is-right">{C.after}</span>
              <div
                class="asset-compress-divider"
                role="slider"
                tabindex={0}
                aria-label={C.sliderLabel}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(split())}
                style={{ left: `${split()}%` }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowLeft") {
                    e.preventDefault();
                    setSplit((v) => Math.max(0, v - (e.shiftKey ? 10 : 2)));
                  } else if (e.key === "ArrowRight") {
                    e.preventDefault();
                    setSplit((v) => Math.min(100, v + (e.shiftKey ? 10 : 2)));
                  }
                }}
              >
                <span class="asset-compress-handle" aria-hidden="true" />
              </div>
            </div>
          </div>
        </Show>

        <Show when={mode() === "side"}>
          <div class="asset-compress-side-grid">
            <figure class="asset-compress-side-pane">
              <figcaption>{C.before}</figcaption>
              <div class="asset-compress-side-frame">
                <img class="asset-compress-img" src={props.url} alt={C.before} draggable="false" />
              </div>
            </figure>
            <figure class="asset-compress-side-pane">
              <figcaption>{C.after}</figcaption>
              <div class="asset-compress-side-frame">
                <Show when={result()} fallback={<span class="asset-compress-loading">{C.processing}</span>}>
                  {(r) => <img class="asset-compress-img" src={r().url} alt={C.after} draggable="false" />}
                </Show>
              </div>
            </figure>
          </div>
        </Show>

        <Show when={mode() === "diff"}>
          <div class="asset-compress-diff-wrap">
            <canvas class="asset-compress-diff-canvas" ref={(el) => (diffCanvas = el)} />
            <Show when={diffStats()}>
              {(st) => <p class="asset-compress-diff-stats">{C.diffStats(st().meanDiff, st().maxDiff, st().changedPercent)}</p>}
            </Show>
          </div>
        </Show>
      </div>

      <CompressSummary
        beforeName={props.file.path}
        afterName={nextPath()}
        beforeBytes={props.file.bytes}
        afterBytes={result()?.blob.size ?? null}
        beforeDim={sourceSize().width > 0 ? T.size(sourceSize().width, sourceSize().height) : ""}
        afterDim={result() ? T.size(result()!.width, result()!.height) : ""}
        delta={delta()}
        busy={busy()}
        notes={[
          ...(nextPath() !== props.file.path ? [C.renameNote(nextPath())] : []),
          ...(resized() && props.kind !== "backgrounds" ? [C.resizeNote] : []),
        ]}
      />

      <div class="asset-compress-footer">
        <button type="button" class="ghost" onClick={() => props.close()} disabled={applying()}>
          {C.cancel}
        </button>
        <button type="button" class="primary" disabled={!result() || busy() || applying() || !!error()} onClick={() => void apply()}>
          {applying() ? C.applying : C.apply}
        </button>
      </div>
    </div>
  );
}

function AudioCompressBody(props: {
  api: Api;
  kind: string;
  file: { path: string; bytes: number };
  url: string;
  apply(to: string, blob: Blob, beforeBytes: number): Promise<boolean>;
  close(): void;
}) {
  const C = S.assets.compress;
  const [format, setFormat] = createSignal<AudioCompressFormat>("opus");
  const [bitrate, setBitrate] = createSignal<AudioCompressBitrate>(untrack(() => (props.kind === "bgm" ? "128k" : "96k")));
  const [result, setResult] = createSignal<{ blob: Blob; url: string; ext: ".ogg" | ".m4a"; hasLoop: boolean } | null>(null);
  const [busy, setBusy] = createSignal(true);
  const [applying, setApplying] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  // 音声の圧縮前後（A/B）聴き比べ用の再生状態
  const [side, setSide] = createSignal<"before" | "after">("before");
  const [playing, setPlaying] = createSignal(false);
  const [time, setTime] = createSignal(0);
  const [duration, setDuration] = createSignal(0);
  let beforeAudio: HTMLAudioElement | null = null;
  let afterAudio: HTMLAudioElement | null = null;

  let lastUrl: string | null = null;
  onCleanup(() => {
    beforeAudio?.pause();
    afterAudio?.pause();
    if (lastUrl) URL.revokeObjectURL(lastUrl);
  });

  createEffect(
    () => ({ kind: props.kind, path: props.file.path, format: format(), bitrate: bitrate() }),
    (req) => {
      const controller = new AbortController();
      setBusy(true);
      setError(null);
      void props.api
        .compressAudioPreview(req.kind, req.path, req.format, req.bitrate, controller.signal)
        .then((r) => {
          if (controller.signal.aborted) return;
          const url = URL.createObjectURL(r.blob);
          if (lastUrl) URL.revokeObjectURL(lastUrl);
          lastUrl = url;
          setResult({ blob: r.blob, url, ext: r.ext, hasLoop: r.hasLoop });
        })
        .catch((e) => {
          if (controller.signal.aborted) return;
          setError(errorText(e));
        })
        .finally(() => {
          if (!controller.signal.aborted) setBusy(false);
        });
      return () => controller.abort();
    },
  );

  const nextPath = createMemo(() => replacedAssetPath(props.file.path, format() === "opus" ? ".ogg" : ".m4a"));
  const delta = createMemo(() => {
    const r = result();
    return r ? compressionDelta(props.file.bytes, r.blob.size) : null;
  });

  const activeEl = () => (side() === "before" ? beforeAudio : afterAudio);
  const otherEl = () => (side() === "before" ? afterAudio : beforeAudio);

  const togglePlay = () => {
    const el = activeEl();
    if (!el) return;
    if (playing()) {
      el.pause();
      setPlaying(false);
    } else {
      otherEl()?.pause();
      void el.play().then(
        () => setPlaying(true),
        () => {
          // ブラウザの自動再生制限や読み込み未完了時は停止状態に戻す
          setPlaying(false);
        },
      );
    }
  };

  const switchSide = (next: "before" | "after") => {
    if (next === side()) return;
    if (next === "after" && !result()) return;
    const prev = activeEl();
    const target = next === "before" ? beforeAudio : afterAudio;
    const wasPlaying = playing();
    const pos = prev?.currentTime ?? time();
    prev?.pause();
    setSide(next);
    if (target) {
      try {
        target.currentTime = Math.min(pos, Number.isFinite(target.duration) ? target.duration : pos);
      } catch {
        // メタデータ未読込でシークできない場合は先頭から再生する
      }
      if (wasPlaying) {
        void target.play().catch(() => {
          // 再生失敗時は停止状態に戻す
          setPlaying(false);
        });
      }
    }
  };

  const seek = (nextTime: number) => {
    setTime(nextTime);
    const el = activeEl();
    if (el) el.currentTime = nextTime;
  };

  const apply = async () => {
    const r = result();
    if (!r || applying() || busy()) return;
    beforeAudio?.pause();
    afterAudio?.pause();
    setPlaying(false);
    setApplying(true);
    try {
      if (await props.apply(nextPath(), r.blob, props.file.bytes)) props.close();
    } finally {
      setApplying(false);
    }
  };

  return (
    <div class="asset-compress-body">
      <div class="asset-compress-controls">
        <label class="asset-compress-field">
          <span>{C.format}</span>
          <select aria-label={C.format} value={format()} onChange={(e) => setFormat(e.currentTarget.value as AudioCompressFormat)}>
            <For each={AUDIO_COMPRESS_FORMATS}>{(f) => <option value={f}>{C.audioFormatLabels[f]!}</option>}</For>
          </select>
        </label>
        <label class="asset-compress-field">
          <span>{C.bitrate}</span>
          <select aria-label={C.bitrate} value={bitrate()} onChange={(e) => setBitrate(e.currentTarget.value as AudioCompressBitrate)}>
            <For each={AUDIO_COMPRESS_BITRATES}>{(b) => <option value={b}>{b}</option>}</For>
          </select>
        </label>
      </div>

      <Show when={error()}>{(msg) => <p class="asset-compress-error" role="alert">{msg()}</p>}</Show>

      <div class="asset-compress-audio-panel">
        <audio
          ref={(el) => (beforeAudio = el)}
          src={props.url}
          preload="auto"
          onLoadedMetadata={(e) => {
            if (side() === "before") setDuration(e.currentTarget.duration || 0);
          }}
          onTimeUpdate={(e) => {
            if (side() === "before") setTime(e.currentTarget.currentTime);
          }}
          onEnded={() => {
            if (side() === "before") setPlaying(false);
          }}
        />
        <audio
          ref={(el) => (afterAudio = el)}
          src={result()?.url ?? ""}
          preload="auto"
          onLoadedMetadata={(e) => {
            if (side() === "after") setDuration(e.currentTarget.duration || 0);
          }}
          onTimeUpdate={(e) => {
            if (side() === "after") setTime(e.currentTarget.currentTime);
          }}
          onEnded={() => {
            if (side() === "after") setPlaying(false);
          }}
        />
        <div class="asset-compress-audio-row">
          <div class="segmented" role="group">
            <button type="button" class={{ on: side() === "before" }} aria-pressed={side() === "before" ? "true" : "false"} onClick={() => switchSide("before")}>
              {C.listenBefore}
            </button>
            <button
              type="button"
              class={{ on: side() === "after" }}
              aria-pressed={side() === "after" ? "true" : "false"}
              disabled={!result() || busy()}
              onClick={() => switchSide("after")}
            >
              {C.listenAfter}
            </button>
          </div>
          <button type="button" onClick={togglePlay} disabled={side() === "after" && (!result() || busy())}>
            {playing() ? C.pause : C.play}
          </button>
          <span class="asset-compress-audio-time">{`${formatTime(time())} / ${formatTime(duration())}`}</span>
        </div>
        <input
          type="range"
          class="asset-compress-audio-seek"
          min="0"
          max={String(duration() || 0)}
          step="0.1"
          value={String(time())}
          disabled={duration() <= 0}
          onInput={(e) => seek(Number(e.currentTarget.value))}
        />
      </div>

      <CompressSummary
        beforeName={props.file.path}
        afterName={nextPath()}
        beforeBytes={props.file.bytes}
        afterBytes={result()?.blob.size ?? null}
        beforeDim=""
        afterDim=""
        delta={delta()}
        busy={busy()}
        notes={[
          ...(result()?.hasLoop && format() === "opus" ? [C.loopKept] : []),
          ...(nextPath() !== props.file.path ? [C.renameNote(nextPath())] : []),
        ]}
      />

      <div class="asset-compress-footer">
        <button type="button" class="ghost" onClick={() => props.close()} disabled={applying()}>
          {C.cancel}
        </button>
        <button type="button" class="primary" disabled={!result() || busy() || applying() || !!error()} onClick={() => void apply()}>
          {applying() ? C.applying : C.apply}
        </button>
      </div>
    </div>
  );
}

function CompressSummary(props: {
  beforeName: string;
  afterName: string;
  beforeBytes: number;
  afterBytes: number | null;
  beforeDim: string;
  afterDim: string;
  delta: { savedBytes: number; percent: number; smaller: boolean } | null;
  busy: boolean;
  notes: readonly string[];
}) {
  const T = S.assets;
  const C = S.assets.compress;
  return (
    <div class="asset-compress-summary">
      <div class="asset-compress-compare-bar">
        <div class="asset-compress-stat">
          <span class="asset-compress-stat-label">{C.before}</span>
          <strong class="asset-compress-stat-val">{T.bytes(props.beforeBytes)}</strong>
          <Show when={props.beforeDim}>
            <span class="asset-compress-stat-sub">{props.beforeDim}</span>
          </Show>
        </div>
        <span class="asset-compress-arrow" aria-hidden="true">→</span>
        <div class="asset-compress-stat">
          <span class="asset-compress-stat-label">{C.after}</span>
          <strong class="asset-compress-stat-val">{props.busy ? C.processing : props.afterBytes !== null ? T.bytes(props.afterBytes) : "-"}</strong>
          <Show when={props.afterDim && !props.busy}>
            <span class="asset-compress-stat-sub">{props.afterDim}</span>
          </Show>
        </div>
        <Show when={!props.busy && props.delta}>
          {(d) => (
            <span class={["asset-compress-delta", d().smaller ? "is-ok" : d().savedBytes === 0 ? "is-flat" : "is-warn"]}>
              {d().smaller ? C.saved(T.bytes(d().savedBytes), d().percent) : d().savedBytes === 0 ? C.unchanged : C.larger(T.bytes(-d().savedBytes))}
            </span>
          )}
        </Show>
      </div>
      <Show when={props.notes.length > 0}>
        <div class="asset-compress-notes">
          <For each={props.notes}>{(n) => <p>{n}</p>}</For>
        </div>
      </Show>
    </div>
  );
}
