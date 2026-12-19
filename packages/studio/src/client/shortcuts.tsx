import { For } from "solid-js";
import { pushLayer } from "./ui/layers.tsx";
import { closeOnOutside, Modal } from "./ui/modal.tsx";
import { isMac, S } from "./strings.ts";

/**
 * キーボードショートカット一覧ダイアログ（`?` または `⌘/` で表示）。
 * ショートカット定義はこのテーブルに一元化し、Mac 表記（⌘ ⌥ ⇧）を Windows / Linux では Ctrl+ / Alt+ / Shift+ に変換して表示する。
 * 各項目の説明文は strings.ts の S.shortcuts.items で定義する。
 */
export type ShortcutGroup = "general" | "scenario" | "code" | "preview";

export interface Shortcut {
  id: string;
  group: ShortcutGroup;
  /** 入力キー表記（複数ある場合は並べて表示）。 */
  keys: readonly string[];
}

export const SHORTCUTS: readonly Shortcut[] = [
  { id: "quickOpen", group: "general", keys: ["⌘K"] },
  { id: "save", group: "general", keys: ["⌘S"] },
  { id: "reload", group: "general", keys: ["⌘⇧R"] },
  { id: "search", group: "general", keys: ["⌘⇧F"] },
  { id: "back", group: "general", keys: ["⌘[", "⌘]"] },
  { id: "screens", group: "general", keys: ["⌘1〜9"] },
  { id: "zoom", group: "general", keys: ["⌘＋", "⌘−", "⌘0"] },
  { id: "undoView", group: "general", keys: ["⌘Z", "⇧⌘Z"] },
  { id: "panes", group: "general", keys: ["F6", "⇧F6"] },
  { id: "shortcuts", group: "general", keys: ["?", "⌘/"] },
  { id: "find", group: "scenario", keys: ["⌘F"] },
  { id: "gotoTarget", group: "scenario", keys: ["F12"] },
  { id: "macroUses", group: "scenario", keys: ["⇧F12"] },
  { id: "playFrom", group: "scenario", keys: ["⌘⌥P"] },
  { id: "comment", group: "scenario", keys: ["⌘⌥M"] },
  { id: "bookmark", group: "scenario", keys: ["⌘⌥K"] },
  { id: "nextBookmark", group: "scenario", keys: ["F2", "⇧F2"] },
  { id: "ruby", group: "scenario", keys: ["⌘⌥R"] },
  { id: "consult", group: "scenario", keys: ["⌘⌥A"] },
  { id: "memoInsert", group: "scenario", keys: ["⌘⌥D"] },
  { id: "memoExpand", group: "scenario", keys: ["⌘⌥Enter"] },
  { id: "rowMenu", group: "scenario", keys: ["⇧F10"] },
  { id: "moveLine", group: "code", keys: ["⌥↑", "⌥↓"] },
  { id: "copyLine", group: "code", keys: ["⇧⌥↑", "⇧⌥↓"] },
  { id: "addCursor", group: "code", keys: ["⌘⌥↑", "⌘⌥↓"] },
  { id: "selectLine", group: "code", keys: ["⌘L"] },
  { id: "toggleComment", group: "code", keys: ["⌘/"] },
  { id: "deleteLine", group: "code", keys: ["⇧⌘K"] },
  { id: "addNext", group: "code", keys: ["⌘D"] },
  { id: "sceneJump", group: "code", keys: ["⌥PageUp", "⌥PageDown"] },
  { id: "pause", group: "preview", keys: ["⌘⇧P"] },
  { id: "mute", group: "preview", keys: ["⌘⇧M"] },
  { id: "large", group: "preview", keys: ["⌘⇧B"] },
  { id: "fullscreen", group: "preview", keys: ["⌘⇧Enter"] },
  { id: "follow", group: "preview", keys: ["⌘⇧J"] },
];

const GROUPS: readonly ShortcutGroup[] = ["general", "scenario", "code", "preview"];

/** ショートカット表記を現在の OS 向けに整形する（Windows / Linux では ⌘ ⌥ ⇧ を Ctrl+ Alt+ Shift+ に変換）。 */
export function keyLabel(keys: string, mac = isMac): string {
  if (mac) return keys;
  const mods: string[] = [];
  let rest = keys;
  while (/^[⌘⌥⇧]/.test(rest) && rest.length > 1) {
    mods.push(rest[0] === "⌘" ? "Ctrl" : rest[0] === "⌥" ? "Alt" : "Shift");
    rest = rest.slice(1);
  }
  // 修飾キーの表示順を Ctrl → Shift → Alt に統一する
  const order = ["Ctrl", "Shift", "Alt"];
  return [...mods.sort((a, b) => order.indexOf(a) - order.indexOf(b)), rest].join("+");
}

let open: HTMLDialogElement | null = null;

/*
 * ShortcutsDialog コンポーネント（dialog 要素本体）:
 *   closeRef(el) で開いた直後の初期フォーカス先となる閉じるボタンを受け取り、外側クリックは closeOnOutside で閉じる。
 * toggleShortcuts() は Studio ルートのレイヤースタック（ui/layers.tsx）へダイアログをマウント・トグルする。
 */

/** ショートカット一覧ダイアログを開閉する。 */
export function toggleShortcuts(): void {
  if (open) {
    open.close();
    return;
  }
  let close: HTMLButtonElement | null = null;
  // Studio ルートのレイヤースタック（ui/layers.tsx）に追加し、閉じた時点でアンマウントする
  const remove = pushLayer(() => {
    const el = (<ShortcutsDialog closeRef={(b) => (close = b)} onClose={() => open?.close()} />) as HTMLDialogElement;
    el.addEventListener("mousedown", (e) => closeOnOutside(e as MouseEvent & { currentTarget: HTMLDialogElement }));
    open = el;
    const closed = () => {
      open = null;
      remove();
    };
    return (
      <Modal closed={closed} focus={() => close}>
        {el}
      </Modal>
    );
  });
}

/** SHORTCUTS テーブルからグループ別のショートカット一覧を描画するダイアログコンポーネント。 */
export function ShortcutsDialog(props: { closeRef(el: HTMLButtonElement): void; onClose(): void }) {
  const T = S.shortcuts;
  return (
    <dialog class="dialog shortcuts" aria-labelledby="shortcuts-title">
      <h3 id="shortcuts-title">{T.title}</h3>
      <div class="shortcuts-groups">
        <For each={GROUPS}>
          {(g) => (
            <section class="shortcuts-group">
              <h4>{T.groups[g] ?? g}</h4>
              <dl>
                <For each={SHORTCUTS.filter((s) => s.group === g)}>
                  {(s) => (
                    <>
                      <dt>{s.keys.map((k, i) => [i > 0 ? " " : null, <kbd>{keyLabel(k)}</kbd>])}</dt>
                      <dd>{T.items[s.id] ?? s.id}</dd>
                    </>
                  )}
                </For>
              </dl>
            </section>
          )}
        </For>
      </div>
      <footer>
        <button type="button" class="primary" ref={(el) => props.closeRef(el)} onClick={() => props.onClose()}>
          {T.close}
        </button>
      </footer>
    </dialog>
  );
}
