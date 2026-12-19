import { SYSTEM_ACTIONS, type SystemAction, type SystemController } from "./plugin.ts";
import type { PadButton } from "./system/navigation.ts";
import { pressPadButton } from "./system/input.ts";

/**
 * ストア側のコントローラ入力（Steam Input、`liminalia.json` の `build.steam.input`）をゲーム内操作へ変換する。
 * デスクトップ版のメインプロセス（`main.cjs`）からアクションの押下・解放イベントを受け取り、
 * ゲームパッドボタン名（`a`, `b`, `start` 等、`advance` は `a`、`back` は `b` にマップ）は標準ゲームパッド入力として処理し、
 * システムアクション名（`auto`, `quick-save` 等）は押下時に `SystemController.perform` を呼び出す。
 */

const PAD_BUTTONS: readonly PadButton[] = ["a", "b", "x", "y", "lb", "rb", "lt", "rt", "select", "start", "l3", "r3", "up", "down", "left", "right"];
const ALIASES: Record<string, PadButton> = { advance: "a", back: "b" };

/** Steam Input のアクション名を対応するゲームパッドボタンまたはシステムアクションへ解決する。 */
export function inputActionTarget(action: string): { pad: PadButton } | { system: SystemAction } | null {
  const pad = ALIASES[action] ?? (PAD_BUTTONS as readonly string[]).find((b) => b === action);
  if (pad) return { pad: pad as PadButton };
  if ((SYSTEM_ACTIONS as readonly string[]).includes(action)) return { system: action as SystemAction };
  return null;
}

/** デスクトップ版のストアコントローラ入力イベントを購読する（非対応環境では何もしない）。 */
export function bindStoreInput(system: SystemController): void {
  window.liminaliaDesktop?.onInputAction?.((action, pressed) => {
    const target = inputActionTarget(action);
    if (!target) return;
    if ("pad" in target) pressPadButton(target.pad, pressed);
    else if (pressed) void system.perform?.(target.system);
  });
}
