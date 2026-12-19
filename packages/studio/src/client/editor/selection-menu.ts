import { completionStatus } from "@codemirror/autocomplete";
import type { EditorState, Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, keymap, type ViewUpdate } from "@codemirror/view";
import { icon, type IconName } from "../icons.tsx";
import { canRuby } from "../model/ruby.ts";
import { S } from "../strings.ts";
import { analysisField } from "./context.ts";

/**
 * テキスト選択時に選択範囲の上部へ表示するフローティングクイックメニュー。
 * CodeMirror のトランザクション（`dispatch`）や `showTooltip` による毎フレーム計測を使わず、
 * 単一の固定配置 DOM を選択確定時のみ表示することでエディタ描画への負荷を抑える。
 */

export interface SelectionMenuInfo {
  from: number;
  to: number;
  startLine: number;
  endLine: number;
  text: string;
  singleLine: boolean;
  /** 単一行の本文内で、インライン記法（`{…}`）を含まない通常テキストのみを選択しているか（ルビ・傍点の適用可否）。 */
  canMarkup: boolean;
  readOnly: boolean;
}

export interface SelectionMenuItem {
  id: string;
  icon: IconName;
  label: string;
  run: () => void;
}

/** 現在の選択範囲からメニュー表示判定用の情報を組み立てる（空選択時は `null`）。 */
export function selectionMenuInfo(state: EditorState): SelectionMenuInfo | null {
  const sel = state.selection.main;
  if (sel.empty) return null;
  const startLineObj = state.doc.lineAt(sel.from);
  const endPos = sel.to > sel.from && state.doc.lineAt(sel.to).from === sel.to ? sel.to - 1 : sel.to;
  const endLineObj = state.doc.lineAt(endPos);
  const singleLine = startLineObj.number === endLineObj.number;
  const inLine = sel.to <= startLineObj.to;
  const info = inLine ? state.field(analysisField, false)?.table[startLineObj.number - 1] : undefined;
  const canMarkup = Boolean(inLine && info && canRuby(startLineObj.text, info, sel.from - startLineObj.from, sel.to - startLineObj.from));
  return {
    from: sel.from,
    to: sel.to,
    startLine: startLineObj.number,
    endLine: endLineObj.number,
    text: state.sliceDoc(sel.from, sel.to),
    singleLine,
    canMarkup,
    readOnly: state.readOnly,
  };
}

/** メニューを選択範囲の上側（収まらなければ下側）に配置するスクリーン座標を計算する。 */
export function placeSelectionMenu(
  anchor: { left: number; top: number; bottom: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  gap = 8,
  margin = 8,
): { left: number; top: number } {
  const maxLeft = Math.max(margin, viewport.width - size.width - margin);
  const left = Math.min(Math.max(margin, anchor.left), maxLeft);
  const above = anchor.top - size.height - gap;
  const top = above >= margin ? above : Math.min(viewport.height - size.height - margin, anchor.bottom + gap);
  return { left: Math.round(left), top: Math.round(Math.max(margin, top)) };
}

const KEYBOARD_DELAY_MS = 200;

export function selectionMenuExtensions(getItems: (info: SelectionMenuInfo) => SelectionMenuItem[]): Extension {
  const controller = ViewPlugin.fromClass(
    class {
      private box: HTMLDivElement | null = null;
      private open = false;
      private dragging = false;
      private timer: ReturnType<typeof setTimeout> | null = null;
      private raf: number | null = null;
      private readonly onMouseDown: (e: MouseEvent) => void;
      private readonly onMouseUp: () => void;
      private readonly onScroll: () => void;

      constructor(private readonly view: EditorView) {
        this.onMouseDown = (e: MouseEvent) => {
          if (this.box && e.target instanceof Node && this.box.contains(e.target)) return;
          this.dragging = true;
          this.clearPending();
          if (this.open) this.hide();
        };
        this.onMouseUp = () => {
          if (!this.dragging) return;
          this.dragging = false;
          this.clearPending();
          if (this.view.state.selection.main.empty) return;
          this.raf = requestAnimationFrame(() => {
            this.raf = null;
            this.showIfReady();
          });
        };
        this.onScroll = () => {
          if (this.open) this.hide();
        };
        this.view.dom.addEventListener("mousedown", this.onMouseDown);
        this.view.scrollDOM.addEventListener("scroll", this.onScroll, { passive: true });
        window.addEventListener("mouseup", this.onMouseUp);
      }

      private clearPending(): void {
        if (this.timer !== null) {
          clearTimeout(this.timer);
          this.timer = null;
        }
        if (this.raf !== null) {
          cancelAnimationFrame(this.raf);
          this.raf = null;
        }
      }

      hide(): boolean {
        if (!this.open) return false;
        this.open = false;
        if (this.box) this.box.hidden = true;
        return true;
      }

      private ensureBox(): HTMLDivElement {
        if (!this.box) {
          const dom = document.createElement("div");
          dom.className = "cm-selection-menu";
          dom.setAttribute("role", "toolbar");
          dom.setAttribute("aria-label", S.selectionMenu.label);
          dom.hidden = true;
          document.body.append(dom);
          this.box = dom;
        }
        return this.box;
      }

      private showIfReady(): void {
        if (this.dragging || this.view.composing || !this.view.hasFocus) return;
        const state = this.view.state;
        if (state.selection.main.empty || completionStatus(state) === "active") return;
        const info = selectionMenuInfo(state);
        if (!info) return;
        const items = getItems(info);
        if (items.length === 0) return;
        const coords = this.view.coordsAtPos(info.from);
        if (!coords) return;

        const box = this.ensureBox();
        box.textContent = "";
        for (const item of items) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "cm-selection-menu-btn";
          btn.dataset.action = item.id;
          btn.append(icon(item.icon));
          const span = document.createElement("span");
          span.textContent = item.label;
          btn.append(span);
          btn.addEventListener("mousedown", (e) => e.preventDefault());
          btn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.hide();
            item.run();
          });
          box.append(btn);
        }

        box.hidden = false;
        const rect = box.getBoundingClientRect();
        const pos = placeSelectionMenu(coords, rect, { width: window.innerWidth, height: window.innerHeight });
        box.style.left = `${pos.left}px`;
        box.style.top = `${pos.top}px`;
        this.open = true;
      }

      update(u: ViewUpdate): void {
        if (u.docChanged) {
          this.clearPending();
          if (this.open) this.hide();
          return;
        }
        if (u.focusChanged && !u.view.hasFocus) {
          this.clearPending();
          if (this.open) this.hide();
          return;
        }
        if (u.selectionSet) {
          this.clearPending();
          if (this.open) this.hide();
          if (!this.dragging && !u.view.composing && u.view.hasFocus && !u.state.selection.main.empty) {
            this.timer = setTimeout(() => {
              this.timer = null;
              this.showIfReady();
            }, KEYBOARD_DELAY_MS);
          }
        }
      }

      destroy(): void {
        this.clearPending();
        this.view.dom.removeEventListener("mousedown", this.onMouseDown);
        this.view.scrollDOM.removeEventListener("scroll", this.onScroll);
        window.removeEventListener("mouseup", this.onMouseUp);
        this.box?.remove();
        this.box = null;
      }
    },
  );

  const esc = keymap.of([
    {
      key: "Escape",
      run(view) {
        return view.plugin(controller)?.hide() ?? false;
      },
    },
  ]);

  return [controller, esc];
}
