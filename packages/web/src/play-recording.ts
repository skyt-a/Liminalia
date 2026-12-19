import { playableKey, RECORDING_FORMAT, RECORDING_LIMIT, type PlayAction, type PlayRecording, type PlayState, type PlayStep } from "@liminalia/editor/play-recording";

/** フィードバック添付用のプレイ操作履歴を記録する（各入力直前のページ・選択肢状態のみ記録し、セーブデータ本体や自由入力文字列は含めない）。 */
export function recordPlay(stage: HTMLElement, project: string, state: () => PlayState): () => PlayRecording | null {
  const params = new URLSearchParams(location.search);
  const start = params.get("start");
  const autostart = params.get("autostart") === "1";
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const steps: PlayStep[] = [];
  let incomplete = params.has("from") || params.has("resume") || Number(params.get("skip") ?? 0) !== 0;
  if (viewport.width > 4096 || viewport.height > 4096) incomplete = true;

  const add = (action: PlayAction) => {
    if (stage.querySelector(".lm-feedback-backdrop")) return;
    if (viewport.width !== window.innerWidth || viewport.height !== window.innerHeight || steps.length >= RECORDING_LIMIT - 1) incomplete = true;
    if (!incomplete) steps.push({ action, expect: state() });
  };
  const form = (target: EventTarget | null) => target instanceof Element && !!target.closest("input, textarea, select, [contenteditable=true]");
  const point = (e: MouseEvent) => {
    if (!e.isTrusted || !(e.target instanceof Element) || !stage.contains(e.target) || e.target.closest(".lm-feedback-button, .lm-feedback-backdrop")) return null;
    const r = stage.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null;
  };
  const click = (e: MouseEvent, button: "left" | "middle" | "right") => {
    const p = point(e);
    if (!p) return;
    if (form(e.target)) {
      incomplete = true;
      return;
    }
    add({ type: "click", ...p, button });
  };
  window.addEventListener("click", (e) => { if (e.detail > 0) click(e, "left"); }, true);
  window.addEventListener("auxclick", (e) => { if (e.button === 1) click(e, "middle"); }, true);
  window.addEventListener("contextmenu", (e) => click(e, "right"), true);
  window.addEventListener("wheel", (e) => {
    const p = point(e);
    if (!p || e.ctrlKey || e.deltaY === 0) return;
    let delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? viewport.height : 1);
    delta = Math.max(-1200, Math.min(1200, delta));
    add({ type: "wheel", ...p, delta });
  }, { capture: true, passive: true });
  window.addEventListener("keydown", (e) => {
    if (!e.isTrusted || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.isComposing || stage.querySelector(".lm-feedback-backdrop")) return;
    if (form(e.target)) {
      incomplete = true;
      return;
    }
    const key = e.key === " " ? "Space" : e.key;
    if (playableKey(key)) add({ type: "key", key });
  }, true);
  return () => incomplete || steps.length === 0 ? null : {
    format: RECORDING_FORMAT,
    version: 1,
    project,
    viewport,
    ...(start ? { start } : {}),
    ...(autostart ? { autostart: true } : {}),
    steps: [...steps, { action: { type: "expect" }, expect: state() }],
  };
}
