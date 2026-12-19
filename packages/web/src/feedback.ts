import type { PlayRecording, PlayState } from "@liminalia/editor/play-recording";
import { recordPlay } from "./play-recording.ts";
import { markFeedbackShot } from "./feedback-mark.ts";
import { saveFile } from "./system/download.ts";
import { TEXT } from "./system/strings.ts";
import { captureStage } from "./system/thumbnail.ts";
import { button, el, swallow, toast } from "./system/ui.ts";

/**
 * テストビルド用のフィードバック送信 UI（テスターやレビュアーがプレイ中の該当箇所にコメントを残す機能）。
 * テストビルド（lim build --feedback、Studio の「テスト版」エクスポート、または build.variants の feedback: true）にのみ含まれ、
 * 製品ビルドでは __LIMINALIA_FEEDBACK__ が false となるためバンドルから除外される。
 *
 * ステージ隅の「指摘」ボタン（または F8 キー）で現在ページのスクリーンショットを撮影してからダイアログを開く。
 * 入力内容は liminalia.json の build.feedback.url があれば JSON で POST 送信し、無ければローカルファイル（.liminalia-feedback.json）として保存する。
 * 保存・受信したデータは Studio のコメントパネル「指摘を取り込む」から該当シナリオ行のコメントとしてインポートできる（ページキーで行位置を追跡）。
 */

/** フィードバックの送信・保存レコード形式（POST JSON および保存ファイルの構造。Studio の server/reviews.ts の importFeedback が読み込む）。 */
export interface FeedbackRecord {
  kind: "liminalia-feedback";
  format: 1;
  project: string;
  version: string;
  variant?: string;
  /** ビルド日時（ISO 8601）。 */
  build?: string;
  /** 対象ページのシナリオ位置と安定したページ識別キー（行の追加・削除後も追跡可能な @liminalia/lang の pageKeys）。 */
  at: { file: string; line: number; key?: string } | null;
  body: string;
  author: string;
  time: string;
  /** スクリーンショット画像（data:image/jpeg;base64,…）。 */
  shot?: string;
  recording?: PlayRecording;
  userAgent: string;
}

export interface FeedbackOptions {
  stage: HTMLElement;
  project: { id: string; version?: string; variant?: { name: string }; feedback?: { url?: string } };
  build: { date?: string } | null;
  playState(): PlayState;
  where(): { file: string; line: number; key?: string } | null;
}

/** 保存ファイルの拡張子サフィックス（Studio はこのサフィックスのファイルを取り込む）。 */
export const FEEDBACK_SUFFIX = ".liminalia-feedback.json";
const NAME_KEY = "liminalia:feedback-author";
/** スクリーンショットの最大長辺サイズ（px）。 */
const SHOT_SIZE = 960;

function rememberedName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? "";
  } catch {
    return "";
  }
}

function rememberName(name: string): void {
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch {
    // localStorage に投稿者名を保存できなくてもフィードバック送信は継続する
  }
}

/** 保存用のファイル名を生成する（プロジェクト ID と日時。Windows を含む全 OS で安全な文字のみ使用）。 */
export function feedbackFileName(projectId: string, time: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${time.getFullYear()}${p(time.getMonth() + 1)}${p(time.getDate())}-${p(time.getHours())}${p(time.getMinutes())}${p(time.getSeconds())}`;
  return `${projectId.replace(/[^\w-]/g, "_")}-${stamp}${FEEDBACK_SUFFIX}`;
}

/** フィードバックを送信またはファイル保存する（url 指定時は POST 送信、未指定時はファイル保存）。成功時は "sent" / "saved"、失敗・キャンセル時は false。 */
export async function deliverFeedback(record: FeedbackRecord, url: string | undefined, save: (name: string, data: Blob) => Promise<boolean> = saveFile): Promise<"sent" | "saved" | false> {
  if (url) {
    try {
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(record) });
      return res.ok ? "sent" : false;
    } catch {
      return false;
    }
  }
  const ok = await save(feedbackFileName(record.project, new Date(record.time)), new Blob([`${JSON.stringify(record, null, 2)}\n`], { type: "application/json" }));
  return ok ? "saved" : false;
}

/** ダイアログのマウント先要素を返す（標準システム画面の .lm-sys を優先し、無ければ stage 直下）。システム画面と共通のフォント・配色を継承する。 */
function layerOf(stage: HTMLElement): HTMLElement {
  return stage.querySelector<HTMLElement>(":scope > .lm-sys") ?? stage;
}

/** ステージ隅のフィードバックボタンと F8 ショートカットを登録する。 */
export function installFeedback(o: FeedbackOptions): void {
  const T = TEXT.feedback;
  const recording = recordPlay(o.stage, o.project.id, o.playState);
  const open = () => {
    if (o.stage.querySelector(".lm-feedback-backdrop")) return;
    // ダイアログ自身が写り込まないよう、開く前にスクリーンショットを撮影する
    const w = o.stage.offsetWidth || 1280;
    const h = o.stage.offsetHeight || 720;
    const scale = Math.min(1, SHOT_SIZE / Math.max(w, h));
    let shot = "";
    try {
      shot = captureStage(o.stage, Math.round(w * scale), Math.round(h * scale), "image/jpeg");
    } catch {
      // スクリーンショットの撮影に失敗してもテキストのみで送信できるようにする
    }
    showDialog(o, shot, recording());
  };
  const trigger = button("lm-button lm-feedback-button", T.button, open);
  trigger.title = T.buttonTitle;
  swallow(trigger);
  layerOf(o.stage).append(trigger);
  window.addEventListener("keydown", (e) => {
    if (e.key === "F8" && !e.repeat) {
      e.preventDefault();
      open();
    }
  });
  installStyle();
}

function showDialog(o: FeedbackOptions, shot: string, recording: PlayRecording | null): void {
  const T = TEXT.feedback;
  const at = o.where();
  const body = el("textarea", "lm-feedback-body");
  body.rows = 4;
  body.placeholder = T.placeholder;
  body.setAttribute("aria-label", T.placeholder);
  const name = el("input", "lm-feedback-name");
  name.type = "text";
  name.value = rememberedName();
  name.placeholder = T.namePlaceholder;
  name.setAttribute("aria-label", T.name);
  const status = el("p", "lm-feedback-status");
  const send = button("lm-button lm-primary", o.project.feedback?.url ? T.send : T.save, () => void submit());
  const cancel = button("lm-button", T.cancel, () => close(), "cancel");
  const markedShot = shot ? markFeedbackShot(shot) : null;
  const attach = Object.assign(el("input"), { type: "checkbox" });
  const box = el(
    "div",
    "lm-dialog lm-feedback",
    el("h2", "lm-screen-title", T.title),
    el("p", "lm-feedback-where", at ? T.where(at.file, at.line) : T.nowhere),
    ...(markedShot ? [markedShot.element] : []),
    body,
    el("label", "lm-feedback-label", T.name, name),
    ...(recording ? [el("label", "lm-feedback-label", attach, T.attachRecording)] : []),
    status,
    el("div", "lm-dialog-buttons", cancel, send),
  );
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-label", T.title);
  const root = el("div", "lm-dialog-backdrop lm-feedback-backdrop", box);
  swallow(root);
  // 入力中のキー操作で背面のページ送りやショートカットが発火しないよう伝播を止める
  root.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Escape") close();
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing) void submit();
  });
  root.addEventListener("keyup", (e) => e.stopPropagation());
  const close = () => root.remove();
  let sending = false;
  const submit = async () => {
    if (sending) return;
    const text = body.value.trim();
    if (text === "") {
      status.textContent = T.empty;
      body.focus();
      return;
    }
    sending = true;
    send.disabled = true;
    rememberName(name.value.trim());
    const record: FeedbackRecord = {
      kind: "liminalia-feedback",
      format: 1,
      project: o.project.id,
      version: o.project.version ?? "",
      ...(o.project.variant ? { variant: o.project.variant.name } : {}),
      ...(o.build?.date ? { build: o.build.date } : {}),
      at,
      body: text,
      author: name.value.trim(),
      time: new Date().toISOString(),
      ...(markedShot ? { shot: markedShot.image() } : {}),
      ...(recording && attach.checked ? { recording } : {}),
      userAgent: navigator.userAgent,
    };
    const done = await deliverFeedback(record, o.project.feedback?.url);
    sending = false;
    send.disabled = false;
    if (!done) {
      status.textContent = o.project.feedback?.url ? T.sendFailed : T.saveFailed;
      return;
    }
    close();
    toast(layerOf(o.stage), done === "sent" ? T.sent : T.saved, 2400);
  };
  layerOf(o.stage).append(root);
  // マウント直後にテキスト欄へ同期フォーカスする（次フレームまで遅らせると、その間の Escape 押下が背面に流れてシステムメニューが開くのを防ぐ）
  body.focus({ preventScroll: true });
}

/** フィードバックダイアログ専用のスタイルシートを注入する（テストビルド限定機能のため標準の style.css には含めない）。 */
function installStyle(): void {
  if (document.getElementById("lm-feedback-style")) return;
  const style = document.createElement("style");
  style.id = "lm-feedback-style";
  style.textContent = `
.lm-feedback-button, .lm-feedback { color: var(--lm-fg, #ecebe6); font-family: var(--lm-ui-font, sans-serif); }
.lm-feedback button { color: inherit; font-family: inherit; }
.lm-feedback-button { position: absolute; top: 8px; left: 8px; z-index: 60; padding: 2px 10px; font-size: 14px; opacity: 0.72; }
.lm-feedback-button:hover, .lm-feedback-button:focus-visible { opacity: 1; }
.lm-feedback-backdrop { z-index: 70; }
.lm-feedback { display: flex; flex-direction: column; gap: 8px; width: min(560px, 90%); max-height: 92%; overflow: auto; text-align: left; }
.lm-feedback .lm-screen-title { margin: 0; font-size: 18px; }
.lm-feedback-where, .lm-feedback-status { margin: 0; font-size: 14px; color: var(--lm-fg-muted); }
.lm-feedback-status:empty { display: none; }
.lm-feedback-mark { display: grid; justify-items: center; gap: 6px; min-width: 0; }
.lm-feedback-mark-frame { position: relative; max-width: 100%; cursor: crosshair; touch-action: none; }
.lm-feedback-shot { display: block; max-width: 100%; max-height: min(180px, 28vh); width: auto; height: auto; pointer-events: none; }
.lm-feedback-mark-outline { position: absolute; box-sizing: border-box; border: 1px solid #ffda60; box-shadow: 0 0 0 1px #101014, inset 0 0 0 1px #101014; pointer-events: none; }
.lm-feedback-body, .lm-feedback-name { width: 100%; box-sizing: border-box; font: inherit; font-size: 16px; color: var(--lm-fg); background: var(--lm-control-bg); border: 0.5px solid var(--lm-border); border-radius: var(--lm-radius); padding: 6px 8px; }
.lm-feedback-body { resize: vertical; }
.lm-feedback-label { display: flex; flex-direction: column; gap: 4px; font-size: 14px; }
`;
  document.head.append(style);
}
