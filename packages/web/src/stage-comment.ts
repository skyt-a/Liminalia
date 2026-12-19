import { pickDetailLabels, type PickDetailKind } from "@liminalia/editor/pick";
import type { ReviewStageBox, ReviewStageMark, StageMessage, StageReply } from "@liminalia/studio/protocol";
import { devText } from "./dev-language.ts";
import { detectDetailAt, detectDetailInBox, stageBounds, type DetailedHit } from "./pick.ts";
import "./stage-comment.css";

/**
 * 別ウィンドウで開いたプレビュー（/?studio=1 の popup）内でコメントを追加する UI。
 * クリック（ピン）とドラッグ（矩形範囲）で細かい DOM 要素を検出し、ウィンドウ内のカードから親の Studio へ送る。
 * 保存・スクリーンショット撮影・AI への引き継ぎはすべて親の Studio が行う。
 */

const DRAG_MIN_PX = 8;
const ACK_TIMEOUT_MS = 8000;
const SHOT_KEY = "liminalia.studio.markShot";
const SUBMIT_KEYS = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘↩" : "Ctrl+↩";

const unit = (n: number): number => Math.round(Math.min(1, Math.max(0, n)) * 10000) / 10000;
const nextId = (): string => `sc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

type CommentStateMsg = Extract<StageMessage, { type: "liminalia:stage-comment-state" }>;
type CommentAckMsg = Extract<StageMessage, { type: "liminalia:stage-comment-ack" }>;

export interface StageCommentHandle {
  /** 親 Studio からのコメント関連メッセージを処理する。対象メッセージなら true。 */
  handle(msg: StageMessage): boolean;
  /** 表示行やウィンドウサイズが変わった際に仮選択枠・ピン座標を再同期する。 */
  syncBounds(): void;
}

function defaultLabels(): Record<PickDetailKind, string> {
  return {
    message: devText("メッセージウィンドウ", "Message window"),
    name: devText("名前欄", "Name box"),
    face: devText("顔", "Face"),
    background: devText("背景", "Background"),
    sprite: devText("立ち絵", "Sprite"),
    choice: devText("選択肢", "Choices"),
    menu: devText("メニュー", "Menu"),
    image: devText("画像", "Image"),
    ui: "UI",
  };
}

function readShotWanted(): boolean {
  try {
    return localStorage.getItem(SHOT_KEY) !== "0";
  } catch {
    // `localStorage` を参照できない環境ではデフォルトの「スクリーンショットを添付」を有効にする
    return true;
  }
}

function writeShotWanted(on: boolean): void {
  try {
    localStorage.setItem(SHOT_KEY, on ? "1" : "0");
  } catch {
    // `localStorage` への保存失敗は無視して続行する
  }
}

export function installStageComment(o: { reply(msg: StageReply): void; currentAt(): { file: string; line: number } | null }): StageCommentHandle {
  let state: Pick<CommentStateMsg, "open" | "ai" | "line" | "pins"> = { open: 0, ai: false, line: null, pins: [] };
  let labels: Record<PickDetailKind, string> = defaultLabels();
  let active = false;
  let draft: ReviewStageMark | null = null;
  let hoverHit: DetailedHit | null = null;
  let drag: { id: number; startX: number; startY: number; clientX: number; clientY: number } | null = null;
  let pending: { id: string; timer: ReturnType<typeof setTimeout> } | null = null;
  let toastTimer: ReturnType<typeof setTimeout> | null = null;

  const root = document.createElement("div");
  root.className = "lm-stage-comment";

  const stageWrap = document.createElement("div");
  stageWrap.className = "lm-stage-comment-stage";

  const layer = document.createElement("div");
  layer.className = "lm-stage-comment-layer";
  layer.hidden = true;
  layer.tabIndex = 0;
  layer.setAttribute("role", "application");
  layer.setAttribute("aria-label", devText("クリックまたはドラッグしてコメントを追加（Esc でキャンセル）", "Click or drag to add a comment (Esc to cancel)"));

  const dragRect = document.createElement("div");
  dragRect.className = "lm-stage-comment-rect";
  dragRect.hidden = true;

  const pinsHost = document.createElement("div");
  const draftHost = document.createElement("div");

  stageWrap.append(layer, dragRect, pinsHost, draftHost);

  const hoverBox = document.createElement("div");
  hoverBox.className = "lm-stage-comment-hover";
  hoverBox.hidden = true;
  const hoverTag = document.createElement("div");
  hoverTag.className = "lm-stage-comment-hover-tag";
  hoverBox.append(hoverTag);

  const corner = document.createElement("div");
  corner.className = "lm-stage-comment-corner";
  const bar = document.createElement("div");
  bar.className = "lm-stage-comment-bar";

  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className = "lm-stage-comment-btn";
  toggleBtn.setAttribute("aria-pressed", "false");
  const toggleText = document.createElement("span");
  const toggleKbd = document.createElement("kbd");
  toggleKbd.className = "lm-stage-comment-kbd";
  toggleKbd.textContent = "M";
  toggleBtn.append(toggleText, toggleKbd);
  bar.append(toggleBtn);

  const hint = document.createElement("div");
  hint.className = "lm-stage-comment-hint";
  hint.textContent = devText("クリックでピン、ドラッグで範囲を指定（Esc で終了）", "Click to pin or drag to select an area (Esc to cancel)");
  hint.hidden = true;

  const toastEl = document.createElement("div");
  toastEl.className = "lm-stage-comment-toast";
  toastEl.hidden = true;

  // コメント入力カード
  const card = document.createElement("div");
  card.className = "lm-stage-comment-card";
  card.hidden = true;
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", devText("コメントを追加", "Add a comment"));

  const cardHead = document.createElement("div");
  cardHead.className = "lm-stage-comment-card-head";
  const cardTitles = document.createElement("div");
  cardTitles.className = "lm-stage-comment-card-titles";
  const cardTitle = document.createElement("b");
  cardTitle.className = "lm-stage-comment-card-title";
  const cardSub = document.createElement("span");
  cardSub.className = "lm-stage-comment-card-sub";
  cardTitles.append(cardTitle, cardSub);

  const shotLabel = document.createElement("label");
  shotLabel.className = "lm-stage-comment-shot";
  const shotCheck = document.createElement("input");
  shotCheck.type = "checkbox";
  shotCheck.checked = readShotWanted();
  shotCheck.addEventListener("change", () => writeShotWanted(shotCheck.checked));
  const shotText = document.createElement("span");
  shotText.textContent = devText("スクショ添付", "Screenshot");
  shotLabel.append(shotCheck, shotText);
  cardHead.append(cardTitles, shotLabel);

  const input = document.createElement("textarea");
  input.className = "lm-stage-comment-input";
  input.rows = 3;
  input.placeholder = devText("コメントを入力", "Write a comment");
  input.setAttribute("aria-label", input.placeholder);

  const note = document.createElement("p");
  note.className = "lm-stage-comment-note";

  const acts = document.createElement("div");
  acts.className = "lm-stage-comment-acts";
  const postBtn = document.createElement("button");
  postBtn.type = "button";
  postBtn.className = "is-primary";
  postBtn.textContent = `${devText("コメント", "Comment")} ${SUBMIT_KEYS}`;
  const fixBtn = document.createElement("button");
  fixBtn.type = "button";
  fixBtn.textContent = devText("AI で修正", "Fix with AI");
  const spacer = document.createElement("span");
  spacer.className = "spacer";
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "is-ghost";
  cancelBtn.textContent = devText("キャンセル", "Cancel");
  acts.append(postBtn, fixBtn, spacer, cancelBtn);

  card.append(cardHead, input, note, acts);
  corner.append(bar, hint, card, toastEl);
  root.append(stageWrap, hoverBox, corner);
  document.body.append(root);

  // カード・ボタン上のイベントがゲームへ漏れないようにする
  const shield = (el: HTMLElement) => {
    for (const type of ["click", "pointerdown", "pointerup", "mousedown", "mouseup", "wheel", "contextmenu"] as const) {
      el.addEventListener(type, (e) => e.stopPropagation());
    }
  };
  shield(bar);
  shield(card);

  const syncBounds = () => {
    const b = stageBounds();
    Object.assign(stageWrap.style, { left: `${b.left}px`, top: `${b.top}px`, width: `${b.width}px`, height: `${b.height}px` });
  };

  const showToast = (text: string) => {
    toastEl.textContent = text;
    toastEl.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
      toastTimer = null;
    }, 2200);
  };

  const elementText = (el: ReviewStageMark["element"]): string => {
    if (!el) return "";
    const kind = labels[el.kind] || el.kind;
    return el.name ? `${kind} ${el.name}` : kind;
  };

  const boxText = (box: ReviewStageBox | undefined): string => {
    if (!box) return "";
    const p = (n: number) => Math.round(n * 100);
    return devText(`範囲 ${p(box.x)}%,${p(box.y)}% (${p(box.width)}%×${p(box.height)}%)`, `Area ${p(box.x)}%,${p(box.y)}% (${p(box.width)}%×${p(box.height)}%)`);
  };

  const makeMarkEl = (n: number, mark: { x: number; y: number; box?: ReviewStageBox }, isNew: boolean): HTMLElement => {
    if (mark.box) {
      const box = document.createElement("span");
      box.className = `lm-stage-comment-pin-box${isNew ? " is-new" : ""}`;
      Object.assign(box.style, {
        left: `${mark.box.x * 100}%`,
        top: `${mark.box.y * 100}%`,
        width: `${mark.box.width * 100}%`,
        height: `${mark.box.height * 100}%`,
      });
      const pin = document.createElement("span");
      pin.className = "lm-stage-comment-pin is-in-box";
      pin.textContent = String(n);
      box.append(pin);
      return box;
    }
    const pin = document.createElement("span");
    pin.className = "lm-stage-comment-pin";
    Object.assign(pin.style, { left: `${mark.x * 100}%`, top: `${mark.y * 100}%` });
    pin.textContent = String(n);
    return pin;
  };

  const renderPins = () => {
    pinsHost.replaceChildren(...state.pins.map((p) => makeMarkEl(p.n, p, false)));
    draftHost.replaceChildren(...(draft ? [makeMarkEl(state.open + 1, draft, true)] : []));
  };

  const renderHover = () => {
    if (!active || !hoverHit || !hoverHit.el.isConnected) {
      hoverBox.hidden = true;
      return;
    }
    const r = hoverHit.el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) {
      hoverBox.hidden = true;
      return;
    }
    hoverBox.hidden = false;
    Object.assign(hoverBox.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    hoverTag.textContent = elementText(hoverHit.detail);
    hoverTag.classList.toggle("is-below", r.top < 26);
  };

  const renderButtons = () => {
    const empty = input.value.trim() === "";
    const busy = pending !== null;
    postBtn.disabled = empty || busy;
    fixBtn.disabled = empty || busy;
    fixBtn.hidden = !state.ai;
  };

  const renderToggle = () => {
    toggleBtn.setAttribute("aria-pressed", active ? "true" : "false");
    toggleText.textContent = state.open > 0 ? devText(`コメント ${state.open}`, `Comments ${state.open}`) : devText("コメント", "Comment");
  };

  const renderCard = () => {
    if (!draft) {
      card.hidden = true;
      hint.hidden = !active;
      return;
    }
    hint.hidden = true;
    card.hidden = false;
    const at = o.currentAt() ?? state.line;
    cardTitle.textContent = at ? devText(`${at.line} 行にコメント`, `Comment on line ${at.line}`) : devText("この場面にコメント", "Comment on this scene");
    const sub = [elementText(draft.element), boxText(draft.box)].filter(Boolean).join(" / ");
    cardSub.textContent = sub;
    cardSub.hidden = sub === "";
    renderButtons();
  };

  const setActive = (next: boolean, notifyStudio: boolean) => {
    if (active === next && (next || !draft)) return;
    active = next;
    layer.hidden = !active;
    if (!active) {
      draft = null;
      hoverHit = null;
      drag = null;
      dragRect.hidden = true;
      note.textContent = "";
      input.value = "";
      if (pending) {
        clearTimeout(pending.timer);
        pending = null;
      }
    } else {
      syncBounds();
      requestAnimationFrame(() => layer.focus({ preventScroll: true }));
    }
    renderToggle();
    renderHover();
    renderPins();
    renderCard();
    if (notifyStudio) o.reply({ type: "liminalia:stage-comment-mode", active });
  };

  const pointOf = (e: PointerEvent | MouseEvent) => {
    const b = stageBounds();
    const clamp = (v: number) => Math.max(0, Math.min(1, v));
    return { x: clamp((e.clientX - b.left) / (b.width || 1)), y: clamp((e.clientY - b.top) / (b.height || 1)) };
  };

  const rectBetween = (x1: number, y1: number, x2: number, y2: number): ReviewStageBox => ({
    x: unit(Math.min(x1, x2)),
    y: unit(Math.min(y1, y2)),
    width: unit(Math.abs(x2 - x1)),
    height: unit(Math.abs(y2 - y1)),
  });

  const openDraft = (mark: ReviewStageMark) => {
    draft = mark;
    hoverHit = null;
    note.textContent = "";
    renderHover();
    renderPins();
    renderCard();
    requestAnimationFrame(() => input.focus({ preventScroll: true }));
  };

  const submit = (toAi: boolean) => {
    if (!draft || pending) return;
    const body = input.value.trim();
    if (!body) return;
    const id = nextId();
    note.textContent = "";
    pending = {
      id,
      timer: setTimeout(() => {
        if (pending?.id !== id) return;
        pending = null;
        note.textContent = devText("Studio からの返事がありません", "No response from Studio");
        renderButtons();
      }, ACK_TIMEOUT_MS),
    };
    renderButtons();
    o.reply({ type: "liminalia:stage-comment-submit", id, body, shot: shotCheck.checked, ai: toAi && state.ai, stage: draft });
  };

  toggleBtn.addEventListener("click", () => setActive(!active, true));
  postBtn.addEventListener("click", () => submit(false));
  fixBtn.addEventListener("click", () => submit(true));
  cancelBtn.addEventListener("click", () => setActive(false, true));
  input.addEventListener("input", () => renderButtons());

  card.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Escape" && !e.isComposing) {
      e.preventDefault();
      setActive(false, true);
    } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing) {
      e.preventDefault();
      submit(false);
    }
  });
  card.addEventListener("keyup", (e) => e.stopPropagation());

  layer.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || drag) return;
    e.preventDefault();
    e.stopPropagation();
    const p = pointOf(e);
    drag = { id: e.pointerId, startX: p.x, startY: p.y, clientX: e.clientX, clientY: e.clientY };
    dragRect.hidden = true;
    try {
      layer.setPointerCapture(e.pointerId);
    } catch {
      // 合成イベント等でポインタキャプチャを取得できない場合はそのまま続行する
    }
  });

  layer.addEventListener("pointermove", (e) => {
    const p = pointOf(e);
    if (drag && drag.id === e.pointerId) {
      const dx = Math.abs(e.clientX - drag.clientX);
      const dy = Math.abs(e.clientY - drag.clientY);
      if (dx >= DRAG_MIN_PX || dy >= DRAG_MIN_PX) {
        hoverHit = null;
        renderHover();
        const b = rectBetween(drag.startX, drag.startY, p.x, p.y);
        if (b.width > 0 && b.height > 0) {
          dragRect.hidden = false;
          Object.assign(dragRect.style, { left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.width * 100}%`, height: `${b.height * 100}%` });
        }
      }
      return;
    }
    hoverHit = detectDetailAt(p.x, p.y);
    renderHover();
  });

  layer.addEventListener("pointerup", (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    e.preventDefault();
    e.stopPropagation();
    const p = pointOf(e);
    const dx = Math.abs(e.clientX - drag.clientX);
    const dy = Math.abs(e.clientY - drag.clientY);
    const start = { x: drag.startX, y: drag.startY };
    drag = null;
    dragRect.hidden = true;
    const box = dx >= DRAG_MIN_PX && dy >= DRAG_MIN_PX ? rectBetween(start.x, start.y, p.x, p.y) : null;
    if (box && box.width >= 0.01 && box.height >= 0.01) {
      const hit = detectDetailInBox(box);
      const center = { x: unit(box.x + box.width / 2), y: unit(box.y + box.height / 2) };
      openDraft({ ...center, box, ...(hit ? { element: hit.detail } : {}) });
    } else {
      const hit = detectDetailAt(p.x, p.y);
      openDraft({ x: unit(p.x), y: unit(p.y), ...(hit ? { element: hit.detail } : {}) });
    }
  });

  const cancelDrag = (e: PointerEvent) => {
    if (drag?.id !== e.pointerId) return;
    drag = null;
    dragRect.hidden = true;
  };
  layer.addEventListener("pointercancel", cancelDrag);
  layer.addEventListener("lostpointercapture", cancelDrag);
  layer.addEventListener("pointerleave", () => {
    if (!drag) {
      hoverHit = null;
      renderHover();
    }
  });

  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape" && active) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setActive(false, true);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.repeat || e.isComposing) return;
      if (e.key !== "m" && e.key !== "M") return;
      const target = e.target;
      if (target instanceof HTMLElement && target.closest("input, textarea, select, [contenteditable]")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setActive(!active, true);
    },
    true,
  );

  window.addEventListener("resize", () => {
    syncBounds();
    renderHover();
  });

  syncBounds();
  renderToggle();
  renderPins();

  return {
    syncBounds,
    handle(msg) {
      if (msg.type === "liminalia:stage-comment-state") {
        state = { open: msg.open, ai: msg.ai, line: msg.line, pins: msg.pins };
        if (msg.labels) labels = pickDetailLabels(msg.labels, labels);
        syncBounds();
        renderToggle();
        renderPins();
        renderCard();
        return true;
      }
      if (msg.type === "liminalia:stage-comment-mode") {
        setActive(msg.active, false);
        return true;
      }
      if (msg.type === "liminalia:stage-comment-ack") {
        const ack = msg as CommentAckMsg;
        if (!pending || pending.id !== ack.id) return true;
        clearTimeout(pending.timer);
        pending = null;
        if (ack.ok) {
          setActive(false, true);
          showToast(devText("コメントを追加しました", "Comment added"));
        } else {
          note.textContent = ack.error || devText("コメントを保存できませんでした", "Couldn't save the comment");
          renderButtons();
        }
        return true;
      }
      return false;
    },
  };
}
