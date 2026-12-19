import { children, onSettled } from "solid-js";
import { Portal, type JSX } from "@solidjs/web";
import { closeOnBackIfMobile } from "../mobile-back.ts";

/*
 * コンポーネント `Modal`: `<dialog>` 要素を `Portal` で `document.body` 直下にマウントし、ネイティブモーダルとして開くラッパー。
 * - `children`: `<dialog>` 要素本体（`ConfirmDialog`・`AskTextDialog`・`PickDialog` など）
 * - `closed()`: ダイアログが閉じた際（Esc・`dialog.close()`・外側クリック）に1度だけ呼ばれるコールバック
 * - `back`: `true` の場合、モバイル版の戻る操作でもダイアログを閉じる
 * - `focus`: オープン直後に初期フォーカスを当てる要素を返す関数
 * `<Show when={...}>` 等で開いている間だけマウントし、描画確定後（`onSettled`）に `showModal()`・履歴フック・初期フォーカスを実行する。
 * 関数呼び出し型の `openDialog`（`confirm-dialog.tsx`）はこの `Modal` を `ui/layers.tsx` のレイヤーホストに積んで使用する。
 */
export function Modal(props: { children: JSX.Element; closed(): void; back?: boolean | undefined; focus?: ((dialog: HTMLDialogElement) => HTMLElement | null | undefined) | undefined }) {
  const content = children(() => props.children);
  onSettled(() => {
    const dialog = content.toArray().find((n): n is HTMLDialogElement => n instanceof HTMLDialogElement);
    if (!dialog) return;
    const closed = () => props.closed();
    dialog.addEventListener("close", closed);
    dialog.showModal();
    // モバイル版では端末の「戻る」操作でもキャンセルと同様にモーダルを閉じる
    const release = props.back ? closeOnBackIfMobile(() => dialog.close()) : null;
    props.focus?.(dialog)?.focus();
    return () => {
      dialog.removeEventListener("close", closed);
      release?.();
      if (dialog.open) dialog.close();
    };
  });
  return <Portal>{content()}</Portal>;
}

/** `<dialog>` のバックドロップ（外側領域）クリックで閉じる `onMouseDown` ハンドラ。 */
export function closeOnOutside(e: MouseEvent & { currentTarget: HTMLDialogElement }): void {
  const dialog = e.currentTarget;
  const r = dialog.getBoundingClientRect();
  if (e.target === dialog && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) dialog.close();
}
