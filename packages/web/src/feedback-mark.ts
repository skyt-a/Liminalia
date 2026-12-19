import { TEXT } from "./system/strings.ts";
import { button, el } from "./system/ui.ts";

type Point = { x: number; y: number };
type Box = { x: number; y: number; width: number; height: number };

/** スクリーンショット上でドラッグ選択した範囲を画像に対する相対比率で保持し、送信時に画像へ焼き込んで返す。 */
export function markFeedbackShot(shot: string): { element: HTMLElement; image(): string } {
  const T = TEXT.feedback;
  const img = Object.assign(el("img", "lm-feedback-shot"), { src: shot, alt: T.shot, draggable: false });
  const outline = el("span", "lm-feedback-mark-outline");
  outline.hidden = true;
  const frame = el("div", "lm-feedback-mark-frame", img, outline);
  frame.tabIndex = 0;
  frame.setAttribute("role", "group");
  frame.setAttribute("aria-label", T.mark);
  frame.title = T.mark;
  const controller = el("div", "lm-feedback-mark", frame);
  let selection: Box | null = null;
  let drag: { id: number; from: Point; before: Box | null } | null = null;
  const clear = button("lm-button", T.clearMark, () => {
    show(null);
    frame.focus();
  });
  controller.append(clear);
  show(null);

  function show(box: Box | null): void {
    selection = box;
    outline.hidden = !box;
    clear.hidden = !box;
    if (!box) return;
    const percent = (n: number) => `${n * 100}%`;
    Object.assign(outline.style, { left: percent(box.x), top: percent(box.y), width: percent(box.width), height: percent(box.height) });
  }

  function point(e: PointerEvent): Point {
    const rect = img.getBoundingClientRect();
    const clamp = (value: number) => Math.max(0, Math.min(1, value));
    return { x: clamp((e.clientX - rect.left) / rect.width), y: clamp((e.clientY - rect.top) / rect.height) };
  }

  function move(e: PointerEvent, from: Point): Box {
    const to = point(e);
    return { x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), width: Math.abs(to.x - from.x), height: Math.abs(to.y - from.y) };
  }

  frame.addEventListener("pointerdown", (e) => {
    if (drag || e.button !== 0 || !img.naturalWidth) return;
    e.preventDefault();
    frame.focus({ preventScroll: true });
    drag = { id: e.pointerId, from: point(e), before: selection };
    frame.setPointerCapture(e.pointerId);
  });
  frame.addEventListener("pointermove", (e) => {
    if (drag?.id === e.pointerId) show(move(e, drag.from));
  });
  frame.addEventListener("pointerup", (e) => {
    if (drag?.id !== e.pointerId) return;
    const box = move(e, drag.from);
    show(box.width >= 0.01 && box.height >= 0.01 ? box : drag.before);
    drag = null;
  });
  const cancel = (e: PointerEvent) => {
    if (drag?.id !== e.pointerId) return;
    show(drag.before);
    drag = null;
  };
  frame.addEventListener("pointercancel", cancel);
  frame.addEventListener("lostpointercapture", cancel);
  frame.addEventListener("keydown", (e) => {
    const x = e.key === "ArrowLeft" ? -0.02 : e.key === "ArrowRight" ? 0.02 : 0;
    const y = e.key === "ArrowUp" ? -0.02 : e.key === "ArrowDown" ? 0.02 : 0;
    if (!x && !y) return;
    e.preventDefault();
    const box = selection ?? { x: 0.4, y: 0.4, width: 0.2, height: 0.2 };
    if (e.shiftKey) {
      show({ ...box, width: Math.max(0.02, Math.min(1 - box.x, box.width + x)), height: Math.max(0.02, Math.min(1 - box.y, box.height + y)) });
    } else {
      show({ ...box, x: Math.max(0, Math.min(1 - box.width, box.x + x)), y: Math.max(0, Math.min(1 - box.height, box.y + y)) });
    }
  });

  return {
    element: controller,
    image() {
      if (!selection || !img.naturalWidth) return shot;
      const canvas = document.createElement("canvas");
      const width = (canvas.width = img.naturalWidth);
      const height = (canvas.height = img.naturalHeight);
      const ctx = canvas.getContext("2d");
      if (!ctx) return shot;
      ctx.drawImage(img, 0, 0);
      const margin = 4;
      const x = Math.max(margin, selection.x * width);
      const y = Math.max(margin, selection.y * height);
      const w = Math.min(width - margin - x, selection.width * width);
      const h = Math.min(height - margin - y, selection.height * height);
      ctx.lineWidth = 7;
      ctx.strokeStyle = "#101014";
      ctx.strokeRect(x, y, w, h);
      ctx.lineWidth = 3;
      ctx.strokeStyle = "#ffda60";
      ctx.strokeRect(x, y, w, h);
      return canvas.toDataURL("image/jpeg", 0.9);
    },
  };
}
