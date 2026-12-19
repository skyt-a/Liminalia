import { castSides, type CommandSpec } from "@liminalia/lang";
import { createEffect, createMemo, createSignal, For, onSettled, Show, useContext } from "solid-js";
import { AppContext, type StudioApp } from "./app/context.ts";
import type { CardTarget } from "./editor/cards.tsx";
import { nearestState, sweepField } from "./editor/context.ts";
import { LookFace, type Look } from "./look.tsx";
import {
  applyCameraPreset,
  CAMERA_PRESETS,
  CAMERA_ZOOM_MAX,
  CAMERA_ZOOM_MIN,
  cameraEdits,
  cameraToFrame,
  clampCameraToStage,
  DEFAULT_CAMERA,
  focusCharacterCamera,
  parseCameraInspection,
  resolveCharacterAnchors,
  roundCamera,
  snapCameraAngle,
  snapCameraPosition,
  stageSceneViewport,
  type CameraFrame,
  type CameraPresetId,
  type CameraValues,
  type CharacterAnchor,
  type Size,
} from "./model/camera-gizmo.ts";
import type { ArgEdits } from "./model/rewrite.ts";
import { deviceSize } from "./panes/stage.tsx";
import { S } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";
import { workScreen } from "./work-screen.ts";

export interface CameraInspectorContext {
  before: CameraValues;
  screen: Size;
  anchors: readonly CharacterAnchor[];
}

/** 指定した `@camera` 行の直前のカメラ状態・プロジェクト解像度・表示中キャラクターの顔アンカー座標を収集する（sweep 更新にもリアクティブに追従）。 */
export function cameraTargetContext(app: StudioApp, target: CardTarget): CameraInspectorContext {
  app.store.file.script();
  app.store.stage.tag();
  const ed = app.tools.script.editor;
  const project = app.store.project.peek();
  const screen = project?.screen ?? workScreen();
  if (!ed || !project) return { before: DEFAULT_CAMERA, screen, anchors: [] };
  const state = ed.state;
  const currentNear = nearestState(state, target.line);
  const beforeNear = target.inline
    ? currentNear
    : target.line > 1
      ? nearestState(state, target.line - 1)
      : null;
  const baseStage = state.field(sweepField, false)?.sweep.base.stage ?? null;
  const beforeStage = beforeNear?.state.stage ?? baseStage;
  const before = beforeStage?.camera ?? DEFAULT_CAMERA;
  const sprites = (target.inline ? currentNear?.state.stage.sprites : beforeStage?.sprites ?? currentNear?.state.stage.sprites) ?? {};
  const anchors = resolveCharacterAnchors(sprites, project.cast, screen, {
    faces: app.tools.look.faces,
    heads: app.tools.look.heads,
    layout: {
      ...(project.autoLayout ? { rules: project.autoLayout } : {}),
      side: castSides(project.cast),
    },
  });
  return { before, screen, anchors };
}

/** インスペクタ（コマンド編集欄）上部に表示する `@camera` 用の画角プリセットとキャラクターフォーカス操作バー。 */
export function CameraInspectorTools(props: {
  source: string;
  spec: CommandSpec;
  context: () => CameraInspectorContext;
  look?: Look | undefined;
  onEdit(edits: ArgEdits): void;
}) {
  const ctx = createMemo(() => props.context());
  const parsed = createMemo(() => parseCameraInspection(props.source, props.spec, ctx().before));
  const t = S.cameraGizmo;

  const isPresetOn = (id: CameraPresetId, zoom: number): boolean => {
    const c = parsed().camera;
    if (id === "reset") return Math.abs(c.zoom - 1) < 0.01 && Math.abs(c.x) < 1 && Math.abs(c.y) < 1 && Math.abs(c.rotate) < 0.5;
    return Math.abs(c.zoom - zoom) < 0.02;
  };

  const isAnchorOn = (anchor: CharacterAnchor): boolean => {
    const c = parsed().camera;
    return c.zoom > 1.04 && Math.hypot(c.x - anchor.x, c.y - anchor.y) <= 4;
  };

  return (
    <div class="camera-inspector-tools">
      <div class="camera-inspector-row" role="group" aria-label={t.presets}>
        <span class="camera-inspector-label">{t.presets}</span>
        <For each={CAMERA_PRESETS}>
          {(p) => (
            <button
              type="button"
              class="camera-chip"
              aria-pressed={isPresetOn(p.id, p.zoom) ? "true" : "false"}
              title={t.presetTitle[p.id]}
              onClick={() => {
                const next = applyCameraPreset(p.id, parsed().camera, ctx().screen);
                props.onEdit(cameraEdits(next, ctx().before, props.source, props.spec, "to"));
              }}
            >
              {t.preset[p.id]}
            </button>
          )}
        </For>
      </div>
      <Show when={ctx().anchors.length > 0}>
        <div class="camera-inspector-row" role="group" aria-label={t.focusWho}>
          <span class="camera-inspector-label">{t.focusWho}</span>
          <For each={ctx().anchors}>
            {(anchor) => (
              <button
                type="button"
                class="camera-chip"
                aria-pressed={isAnchorOn(anchor) ? "true" : "false"}
                title={t.focusWhoTitle(anchor.speaker)}
                onClick={() => {
                  const next = focusCharacterCamera(anchor, parsed().camera, ctx().screen);
                  props.onEdit(cameraEdits(next, ctx().before, props.source, props.spec, "to"));
                }}
              >
                <Show when={props.look}>
                  {(look) => <LookFace look={look()} who={anchor.who} appearance={anchor.appearance} variant={anchor.variant} class="face-16" />}
                </Show>
                <span>{anchor.speaker}</span>
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

/** 回転矩形（中心 `cx, cy`・幅 `width`・高さ `height`・回転角 `rotate` 度）の SVG パス文字列を生成する（外枠マスク描画用）。 */
function rotatedRectPath(f: CameraFrame): string {
  const rad = (f.rotate * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const hw = f.width / 2;
  const hh = f.height / 2;
  const pt = (dx: number, dy: number) => `${(f.cx + dx * cos - dy * sin).toFixed(2)} ${(f.cy + dx * sin + dy * cos).toFixed(2)}`;
  return `M ${pt(-hw, -hh)} L ${pt(hw, -hh)} L ${pt(hw, hh)} L ${pt(-hw, hh)} Z`;
}

type DragState =
  | {
      kind: "pan" | "pan-from";
      pointerId: number;
      startSx: number;
      startSy: number;
      base: CameraValues;
    }
  | {
      kind: "zoom";
      pointerId: number;
      base: CameraValues;
    }
  | {
      kind: "rotate";
      pointerId: number;
      base: CameraValues;
    };

/**
 * プレビュー領域（`.stage-box`）上に重ねる `@camera` 編集用インタラクティブギズモ。
 * インスペクタの編集対象が `@camera` の間だけ表示し、等倍プレビュー上でカメラ枠のドラッグ移動・リサイズ・回転・トランジション再生を行う。
 */
export function CameraGizmoOverlay() {
  const app = useContext(AppContext);
  const { store, dispatch } = app;
  const t = S.cameraGizmo;

  let svgEl: SVGSVGElement | undefined;
  let drag: DragState | null = null;
  let wheelTimer: ReturnType<typeof setTimeout> | null = null;
  let playTimer: ReturnType<typeof setTimeout> | null = null;
  let syncedToStage = false;

  const [mode, setMode] = createSignal<"guide" | "result">("guide");
  const [spaceHeld, setSpaceHeld] = createSignal(false);
  const [playing, setPlaying] = createSignal(false);
  const [draftTo, setDraftTo] = createSignal<CameraValues | null>(null);
  const [draftFrom, setDraftFrom] = createSignal<CameraValues | null>(null);
  const [snapInfo, setSnapInfo] = createSignal<{ who: string | null; centerX: boolean; centerY: boolean }>({
    who: null,
    centerX: false,
    centerY: false,
  });

  const active = createMemo(() => {
    if (store.stage.popped() || store.stage.empty() || store.stage.disconnected()) return null;
    store.file.script();
    store.stage.tag();
    const target = store.inspector.target();
    const body = store.inspector.body();
    if (!target || !body || body.kind !== "form" || !body.src.spec) return null;
    const cmdName = /^@?([a-z][a-z0-9-]*)/.exec(body.src.source)?.[1];
    if (cmdName !== "camera") return null;
    const ctx = cameraTargetContext(app, target);
    const parsed = parseCameraInspection(body.src.source, body.src.spec, ctx.before);
    const dev = store.stage.device();
    const devBox = deviceSize(dev);
    const viewport = stageSceneViewport(ctx.screen, devBox, {
      phone: dev.startsWith("phone-"),
    });
    return {
      key: `${store.file.name() ?? ""}:${target.line}:${target.inline?.from ?? -1}`,
      source: body.src.source,
      spec: body.src.spec,
      ctx,
      parsed,
      viewport,
    };
  });

  // 編集対象の @camera 行が切り替わったらドラッグ状態や未確定ドラフトをリセットする
  createEffect(
    () => active()?.key ?? null,
    () => {
      drag = null;
      if (wheelTimer) {
        clearTimeout(wheelTimer);
        wheelTimer = null;
      }
      if (playTimer) {
        clearTimeout(playTimer);
        playTimer = null;
      }
      setPlaying(false);
      setDraftTo(null);
      setDraftFrom(null);
      setSnapInfo({ who: null, centerX: false, centerY: false });
    },
  );

  const effectiveMode = createMemo<"guide" | "result">(() => (spaceHeld() ? "result" : mode()));

  // プレビュー側のカメラ変形（等倍表示への切り替え・編集結果の即時反映・解除）を同期する
  createEffect(
    () => {
      const a = active();
      if (!a) return { kind: "off" as const };
      if (playing()) return { kind: "playing" as const };
      const m = effectiveMode();
      const cam = draftTo() ?? a.parsed.camera;
      return { kind: "on" as const, mode: m, cam };
    },
    (state) => {
      if (state.kind === "off") {
        if (syncedToStage) {
          syncedToStage = false;
          store.stage.previewCamera({ mode: "clear" });
        }
        return;
      }
      if (state.kind === "playing") return;
      syncedToStage = true;
      if (state.mode === "guide") {
        store.stage.previewCamera({ mode: "neutral" });
      } else {
        store.stage.previewCamera({ mode: "live", camera: state.cam });
      }
    },
  );

  onSettled(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!active() || e.code !== "Space" || e.repeat) return;
      if (e.target instanceof HTMLElement && e.target.closest("input, textarea, select, button, [contenteditable], .cm-editor")) return;
      e.preventDefault();
      setSpaceHeld(true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpaceHeld(false);
    };
    const onBlur = () => setSpaceHeld(false);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      if (wheelTimer) clearTimeout(wheelTimer);
      if (playTimer) clearTimeout(playTimer);
      if (syncedToStage) {
        syncedToStage = false;
        store.stage.previewCamera({ mode: "clear" });
      }
    };
  });

  const commitCamera = (next: CameraValues, targetKind: "to" | "from" = "to") => {
    const a = active();
    if (!a) return;
    const edits = cameraEdits(next, a.ctx.before, a.source, a.spec, targetKind);
    if (Object.keys(edits).length > 0) {
      dispatch({ type: "inspector/apply", edits });
    }
  };

  const triggerPlay = () => {
    const a = active();
    if (!a) return;
    if (playTimer) clearTimeout(playTimer);
    const cam = draftTo() ?? a.parsed.camera;
    const from = draftFrom() ?? a.parsed.from;
    const ms = a.parsed.durationMs;
    const restoreMode = effectiveMode() === "guide" ? "neutral" : "live";
    setPlaying(true);
    syncedToStage = true;
    store.stage.previewCamera({
      mode: "play",
      camera: cam,
      from,
      durationMs: ms,
      ease: a.parsed.ease,
      yoyo: a.parsed.yoyo,
      restore: restoreMode,
    });
    playTimer = setTimeout(() => {
      playTimer = null;
      setPlaying(false);
    }, ms + (restoreMode === "neutral" ? 210 : 40));
  };

  const stagePoint = (e: PointerEvent, screen: Size): { sx: number; sy: number; pxScale: number } => {
    const rect = svgEl?.getBoundingClientRect();
    const w = rect?.width || screen.width;
    const h = rect?.height || screen.height;
    return {
      sx: ((e.clientX - (rect?.left ?? 0)) / w) * screen.width,
      sy: ((e.clientY - (rect?.top ?? 0)) / h) * screen.height,
      pxScale: screen.width / Math.max(240, w),
    };
  };

  const startDrag = (e: PointerEvent, nextDrag: DragState) => {
    if (e.button !== 0 || drag) return;
    e.preventDefault();
    e.stopPropagation();
    if (playing()) {
      if (playTimer) clearTimeout(playTimer);
      playTimer = null;
      setPlaying(false);
    }
    drag = nextDrag;
    svgEl?.setPointerCapture(e.pointerId);
    svgEl?.focus({ preventScroll: true });
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!drag || drag.pointerId !== e.pointerId) return;
    const a = active();
    if (!a) return;
    const screen = a.ctx.screen;
    const { sx, sy, pxScale } = stagePoint(e, screen);

    if (drag.kind === "pan" || drag.kind === "pan-from") {
      const locks = drag.kind === "pan" ? a.parsed.locks : a.parsed.fromLocks;
      let nextX = locks.x ? drag.base.x : drag.base.x + (sx - drag.startSx);
      let nextY = locks.y ? drag.base.y : drag.base.y + (sy - drag.startSy);
      if (!e.shiftKey && drag.kind === "pan") {
        const snapped = snapCameraPosition(nextX, nextY, a.ctx.anchors, 6 * pxScale);
        if (!locks.x) nextX = snapped.x;
        if (!locks.y) nextY = snapped.y;
        setSnapInfo({ who: snapped.snappedWho, centerX: snapped.snappedCenterX, centerY: snapped.snappedCenterY });
      } else {
        setSnapInfo({ who: null, centerX: false, centerY: false });
      }
      let next: CameraValues = { ...drag.base, x: nextX, y: nextY };
      if (!e.altKey) next = clampCameraToStage(next, screen);
      if (drag.kind === "pan") setDraftTo(roundCamera(next));
      else setDraftFrom(roundCamera(next));
      return;
    }

    if (drag.kind === "zoom") {
      if (a.parsed.locks.zoom) return;
      const cx = screen.width / 2 + drag.base.x;
      const cy = screen.height / 2 + drag.base.y;
      const theta = (drag.base.rotate * Math.PI) / 180;
      const dx = sx - cx;
      const dy = sy - cy;
      // 回転角を逆変換したローカル座標系で中心からの比率を計算する
      const lx = dx * Math.cos(theta) - dy * Math.sin(theta);
      const ly = dx * Math.sin(theta) + dy * Math.cos(theta);
      const ratio = Math.max(0.08, Math.max(Math.abs(lx) / (screen.width / 2), Math.abs(ly) / (screen.height / 2)));
      const zoom = Math.min(CAMERA_ZOOM_MAX, Math.max(CAMERA_ZOOM_MIN, 1 / ratio));
      let next: CameraValues = { ...drag.base, zoom };
      if (!e.altKey) next = clampCameraToStage(next, screen);
      setDraftTo(roundCamera(next));
      return;
    }

    if (drag.kind === "rotate") {
      if (a.parsed.locks.rotate) return;
      const cx = screen.width / 2 + drag.base.x;
      const cy = screen.height / 2 + drag.base.y;
      const frameAngle = (Math.atan2(sx - cx, -(sy - cy)) * 180) / Math.PI;
      let camRotate = -frameAngle;
      if (!e.shiftKey) camRotate = snapCameraAngle(camRotate, 3);
      let next: CameraValues = { ...drag.base, rotate: camRotate };
      if (!e.altKey) next = clampCameraToStage(next, screen);
      setDraftTo(roundCamera(next));
    }
  };

  const finishDrag = (e: PointerEvent, cancel = false) => {
    if (!drag || drag.pointerId !== e.pointerId) return;
    const finished = drag;
    drag = null;
    setSnapInfo({ who: null, centerX: false, centerY: false });
    if (svgEl?.hasPointerCapture(e.pointerId)) svgEl.releasePointerCapture(e.pointerId);
    if (cancel) {
      setDraftTo(null);
      setDraftFrom(null);
      return;
    }
    if (finished.kind === "pan-from") {
      const next = draftFrom();
      setDraftFrom(null);
      if (next) commitCamera(next, "from");
    } else {
      const next = draftTo();
      setDraftTo(null);
      if (next) commitCamera(next, "to");
    }
  };

  return (
    <Show when={active()}>
      {(info) => {
        const currentTo = () => draftTo() ?? info().parsed.camera;
        const currentFrom = () => draftFrom() ?? info().parsed.from;
        const toFrame = () => cameraToFrame(currentTo(), info().ctx.screen);
        const fromFrame = () => cameraToFrame(currentFrom(), info().ctx.screen);
        const showFrom = () => {
          const f = currentFrom();
          const c = currentTo();
          if (info().parsed.hasExplicitFrom) return true;
          const moved = Math.abs(f.zoom - c.zoom) > 0.01 || Math.abs(f.x - c.x) >= 1 || Math.abs(f.y - c.y) >= 1 || Math.abs(f.rotate - c.rotate) >= 0.5;
          const nonDefaultFrom = Math.abs(f.zoom - 1) > 0.01 || Math.abs(f.x) >= 1 || Math.abs(f.y) >= 1 || Math.abs(f.rotate) >= 0.5;
          return moved && nonDefaultFrom;
        };
        const showGizmo = () => effectiveMode() === "guide" && !playing();
        const passive = () => store.reviews.mark.on();
        const unitScale = () => Math.max(1, info().ctx.screen.width / 640);
        const handleSize = () => 8 * unitScale();
        const strokeW = () => 2 * unitScale();

        return (
          <div class="camera-gizmo-wrap" hidden={passive()}>
            <div class="camera-gizmo-bar">
              <div class="camera-gizmo-modes" role="group" aria-label={t.layer}>
                <button
                  type="button"
                  class="camera-gizmo-mode"
                  aria-pressed={effectiveMode() === "guide" && !playing() ? "true" : "false"}
                  title={t.guideTitle}
                  onClick={() => {
                    if (playing()) {
                      if (playTimer) clearTimeout(playTimer);
                      playTimer = null;
                      setPlaying(false);
                    }
                    setMode("guide");
                  }}
                >
                  {t.guide}
                </button>
                <button
                  type="button"
                  class="camera-gizmo-mode"
                  aria-pressed={effectiveMode() === "result" && !playing() ? "true" : "false"}
                  title={t.resultTitle}
                  onClick={() => {
                    if (playing()) {
                      if (playTimer) clearTimeout(playTimer);
                      playTimer = null;
                      setPlaying(false);
                    }
                    setMode("result");
                  }}
                >
                  {t.result}
                </button>
              </div>
              <button
                type="button"
                class="camera-gizmo-play"
                aria-pressed={playing() ? "true" : "false"}
                title={t.playTitle}
                onClick={triggerPlay}
              >
                <Icon name="play" />
                <span>{t.play}</span>
              </button>
              <span class="camera-gizmo-readout">
                {t.readout(currentTo().zoom, Math.round(currentTo().x), Math.round(currentTo().y), Number(currentTo().rotate.toFixed(1)))}
              </span>
            </div>

            <Show when={showGizmo()}>
              <div
                class="camera-gizmo-viewport"
                style={{
                  left: `${info().viewport.left * 100}%`,
                  top: `${info().viewport.top * 100}%`,
                  width: `${info().viewport.width * 100}%`,
                  height: `${info().viewport.height * 100}%`,
                }}
              >
                <svg
                  ref={(el) => (svgEl = el)}
                  class={["camera-gizmo-svg", { "is-passive": passive() }]}
                  viewBox={`0 0 ${info().ctx.screen.width} ${info().ctx.screen.height}`}
                  tabindex="0"
                  role="application"
                  aria-label={t.layer}
                  onPointerMove={onPointerMove}
                  onPointerUp={(e) => finishDrag(e, false)}
                  onPointerCancel={(e) => finishDrag(e, true)}
                  onWheel={(e) => {
                    const a = info();
                    if (a.parsed.locks.zoom) return;
                    e.preventDefault();
                    const cur = currentTo();
                    const factor = Math.exp(-e.deltaY * 0.0014);
                    const zoom = Math.min(CAMERA_ZOOM_MAX, Math.max(CAMERA_ZOOM_MIN, cur.zoom * factor));
                    let next: CameraValues = { ...cur, zoom };
                    if (!e.altKey) next = clampCameraToStage(next, a.ctx.screen);
                    const rounded = roundCamera(next);
                    setDraftTo(rounded);
                    if (wheelTimer) clearTimeout(wheelTimer);
                    wheelTimer = setTimeout(() => {
                      wheelTimer = null;
                      const latest = draftTo();
                      setDraftTo(null);
                      if (latest) commitCamera(latest, "to");
                    }, 220);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape" && drag) {
                      e.preventDefault();
                      drag = null;
                      setDraftTo(null);
                      setDraftFrom(null);
                      setSnapInfo({ who: null, centerX: false, centerY: false });
                      return;
                    }
                    const a = info();
                    const step = e.shiftKey ? 10 : 1;
                    const cur = currentTo();
                    let dx = 0;
                    let dy = 0;
                    if (e.key === "ArrowLeft") dx = -step;
                    else if (e.key === "ArrowRight") dx = step;
                    else if (e.key === "ArrowUp") dy = -step;
                    else if (e.key === "ArrowDown") dy = step;
                    else return;
                    e.preventDefault();
                    let next: CameraValues = {
                      ...cur,
                      x: a.parsed.locks.x ? cur.x : cur.x + dx,
                      y: a.parsed.locks.y ? cur.y : cur.y + dy,
                    };
                    if (!e.altKey) next = clampCameraToStage(next, a.ctx.screen);
                    commitCamera(roundCamera(next), "to");
                  }}
                >
                  <path
                    class="camera-gizmo-dim"
                    fill-rule="evenodd"
                    d={`M 0 0 H ${info().ctx.screen.width} V ${info().ctx.screen.height} H 0 Z ${rotatedRectPath(toFrame())}`}
                  />

                  <Show when={snapInfo().centerX}>
                    <line
                      class="camera-gizmo-snap-guide"
                      x1={info().ctx.screen.width / 2}
                      y1={0}
                      x2={info().ctx.screen.width / 2}
                      y2={info().ctx.screen.height}
                      stroke-width={1.2 * unitScale()}
                    />
                  </Show>
                  <Show when={snapInfo().centerY}>
                    <line
                      class="camera-gizmo-snap-guide"
                      x1={0}
                      y1={info().ctx.screen.height / 2}
                      x2={info().ctx.screen.width}
                      y2={info().ctx.screen.height / 2}
                      stroke-width={1.2 * unitScale()}
                    />
                  </Show>

                  <Show when={showFrom()}>
                    <g transform={`translate(${fromFrame().cx} ${fromFrame().cy}) rotate(${fromFrame().rotate})`}>
                      <rect
                        class={["camera-gizmo-from-frame", { "is-draggable": info().parsed.hasExplicitFrom && (!info().parsed.fromLocks.x || !info().parsed.fromLocks.y) }]}
                        x={-fromFrame().width / 2}
                        y={-fromFrame().height / 2}
                        width={fromFrame().width}
                        height={fromFrame().height}
                        stroke-width={1.5 * unitScale()}
                        onPointerDown={(e) => {
                          if (!info().parsed.hasExplicitFrom) return;
                          const pt = stagePoint(e, info().ctx.screen);
                          startDrag(e, { kind: "pan-from", pointerId: e.pointerId, startSx: pt.sx, startSy: pt.sy, base: { ...currentFrom() } });
                        }}
                      >
                        <title>{t.fromHint}</title>
                      </rect>
                    </g>
                    <line
                      class="camera-gizmo-motion-line"
                      x1={fromFrame().cx}
                      y1={fromFrame().cy}
                      x2={toFrame().cx}
                      y2={toFrame().cy}
                      stroke-width={1.5 * unitScale()}
                    />
                  </Show>

                  <For each={info().ctx.anchors}>
                    {(anchor) => (
                      <g
                        class={["camera-gizmo-anchor", { "is-snapped": snapInfo().who === anchor.who }]}
                        transform={`translate(${anchor.faceStageX} ${anchor.faceStageY})`}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          const next = focusCharacterCamera(anchor, currentTo(), info().ctx.screen);
                          commitCamera(next, "to");
                        }}
                      >
                        <title>{t.focusWhoTitle(anchor.speaker)}</title>
                        <circle class="camera-gizmo-anchor-ring" cx={0} cy={0} r={9 * unitScale()} stroke-width={1.6 * unitScale()} />
                        <circle class="camera-gizmo-anchor-ring" cx={0} cy={0} r={2.4 * unitScale()} stroke-width={0} />
                      </g>
                    )}
                  </For>

                  <g transform={`translate(${toFrame().cx} ${toFrame().cy}) rotate(${toFrame().rotate})`}>
                    <rect
                      class={["camera-gizmo-frame-hit", { "is-locked": info().parsed.locks.x && info().parsed.locks.y }]}
                      x={-toFrame().width / 2}
                      y={-toFrame().height / 2}
                      width={toFrame().width}
                      height={toFrame().height}
                      onPointerDown={(e) => {
                        if (info().parsed.locks.x && info().parsed.locks.y) return;
                        const pt = stagePoint(e, info().ctx.screen);
                        startDrag(e, { kind: "pan", pointerId: e.pointerId, startSx: pt.sx, startSy: pt.sy, base: { ...currentTo() } });
                      }}
                    >
                      <title>{t.panHint}</title>
                    </rect>

                    <line class="camera-gizmo-grid" x1={-toFrame().width / 6} y1={-toFrame().height / 2} x2={-toFrame().width / 6} y2={toFrame().height / 2} stroke-width={unitScale()} />
                    <line class="camera-gizmo-grid" x1={toFrame().width / 6} y1={-toFrame().height / 2} x2={toFrame().width / 6} y2={toFrame().height / 2} stroke-width={unitScale()} />
                    <line class="camera-gizmo-grid" x1={-toFrame().width / 2} y1={-toFrame().height / 6} x2={toFrame().width / 2} y2={-toFrame().height / 6} stroke-width={unitScale()} />
                    <line class="camera-gizmo-grid" x1={-toFrame().width / 2} y1={toFrame().height / 6} x2={toFrame().width / 2} y2={toFrame().height / 6} stroke-width={unitScale()} />

                    <rect
                      class="camera-gizmo-frame-shadow"
                      x={-toFrame().width / 2}
                      y={-toFrame().height / 2}
                      width={toFrame().width}
                      height={toFrame().height}
                      stroke-width={strokeW() + 1.5 * unitScale()}
                    />
                    <rect
                      class={["camera-gizmo-frame", { "is-oob": toFrame().outOfBounds }]}
                      x={-toFrame().width / 2}
                      y={-toFrame().height / 2}
                      width={toFrame().width}
                      height={toFrame().height}
                      stroke-width={strokeW()}
                    />

                    <line x1={0} y1={-2.5 * handleSize()} x2={0} y2={2.5 * handleSize()} stroke="#6eb5ff" stroke-width={1.2 * unitScale()} pointer-events="none" />
                    <line x1={-2.5 * handleSize()} y1={0} x2={2.5 * handleSize()} y2={0} stroke="#6eb5ff" stroke-width={1.2 * unitScale()} pointer-events="none" />

                    <Show when={!info().parsed.locks.rotate}>
                      <line
                        x1={0}
                        y1={-toFrame().height / 2}
                        x2={0}
                        y2={-toFrame().height / 2 - 18 * unitScale()}
                        stroke="#6eb5ff"
                        stroke-width={strokeW()}
                        pointer-events="none"
                      />
                      <circle
                        class="camera-gizmo-handle is-rotate"
                        cx={0}
                        cy={-toFrame().height / 2 - 18 * unitScale()}
                        r={handleSize() * 0.72}
                        stroke-width={1.5 * unitScale()}
                        onPointerDown={(e) => startDrag(e, { kind: "rotate", pointerId: e.pointerId, base: { ...currentTo() } })}
                      >
                        <title>{t.rotateHint}</title>
                      </circle>
                    </Show>

                    <Show when={!info().parsed.locks.zoom}>
                      <rect
                        class="camera-gizmo-handle is-nwse"
                        x={-toFrame().width / 2 - handleSize() / 2}
                        y={-toFrame().height / 2 - handleSize() / 2}
                        width={handleSize()}
                        height={handleSize()}
                        rx={1.5 * unitScale()}
                        stroke-width={1.5 * unitScale()}
                        onPointerDown={(e) => startDrag(e, { kind: "zoom", pointerId: e.pointerId, base: { ...currentTo() } })}
                      >
                        <title>{t.zoomHint}</title>
                      </rect>
                      <rect
                        class="camera-gizmo-handle is-nesw"
                        x={toFrame().width / 2 - handleSize() / 2}
                        y={-toFrame().height / 2 - handleSize() / 2}
                        width={handleSize()}
                        height={handleSize()}
                        rx={1.5 * unitScale()}
                        stroke-width={1.5 * unitScale()}
                        onPointerDown={(e) => startDrag(e, { kind: "zoom", pointerId: e.pointerId, base: { ...currentTo() } })}
                      >
                        <title>{t.zoomHint}</title>
                      </rect>
                      <rect
                        class="camera-gizmo-handle is-nesw"
                        x={-toFrame().width / 2 - handleSize() / 2}
                        y={toFrame().height / 2 - handleSize() / 2}
                        width={handleSize()}
                        height={handleSize()}
                        rx={1.5 * unitScale()}
                        stroke-width={1.5 * unitScale()}
                        onPointerDown={(e) => startDrag(e, { kind: "zoom", pointerId: e.pointerId, base: { ...currentTo() } })}
                      >
                        <title>{t.zoomHint}</title>
                      </rect>
                      <rect
                        class="camera-gizmo-handle is-nwse"
                        x={toFrame().width / 2 - handleSize() / 2}
                        y={toFrame().height / 2 - handleSize() / 2}
                        width={handleSize()}
                        height={handleSize()}
                        rx={1.5 * unitScale()}
                        stroke-width={1.5 * unitScale()}
                        onPointerDown={(e) => startDrag(e, { kind: "zoom", pointerId: e.pointerId, base: { ...currentTo() } })}
                      >
                        <title>{t.zoomHint}</title>
                      </rect>
                    </Show>
                  </g>
                </svg>
              </div>
            </Show>
          </div>
        );
      }}
    </Show>
  );
}
