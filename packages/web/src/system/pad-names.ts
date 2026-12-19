/**
 * ゲームパッドのボタン表示ラベル変換（操作説明および設定画面の「操作」用）。
 * 内部ボタン識別子は標準配置（a: 下、b: 右、x: 左、y: 上）で統一し、表示文字列のみコントローラ種別（Xbox / PlayStation / Nintendo）に合わせる。
 * 設定の「ボタンの表記」が未指定の場合は接続中ゲームパッドの ID 文字列から自動判定する。
 */
export const PAD_STYLES = ["xbox", "playstation", "nintendo"] as const;
export type PadStyle = (typeof PAD_STYLES)[number];

const NAMES: Record<PadStyle, Record<string, string>> = {
  xbox: { a: "A", b: "B", x: "X", y: "Y", lb: "LB", rb: "RB", lt: "LT", rt: "RT", start: "START", select: "SELECT", l3: "LS", r3: "RS" },
  playstation: { a: "✕", b: "○", x: "□", y: "△", lb: "L1", rb: "R1", lt: "L2", rt: "R2", start: "OPTIONS", select: "SHARE", l3: "L3", r3: "R3" },
  // Nintendo 配置では物理位置に対する刻印が下: B、右: A、左: Y、上: X となる
  nintendo: { a: "B", b: "A", x: "Y", y: "X", lb: "L", rb: "R", lt: "ZL", rt: "ZR", start: "+", select: "−", l3: "LS", r3: "RS" },
};

/** 接続中ゲームパッドの識別文字列（Gamepad.id）からボタン表記スタイルを自動判定する（判別不能時は "xbox"）。 */
export function detectPadStyle(ids: readonly string[] = connectedPads()): PadStyle {
  for (const id of ids) {
    if (/054c|playstation|dualshock|dualsense|wireless controller/i.test(id)) return "playstation";
    if (/057e|nintendo|pro controller|joy-?con/i.test(id)) return "nintendo";
  }
  return "xbox";
}

function connectedPads(): string[] {
  try {
    return typeof navigator !== "undefined" && typeof navigator.getGamepads === "function" ? [...navigator.getGamepads()].flatMap((p) => (p ? [p.id] : [])) : [];
  } catch {
    return [];
  }
}

/** 指定ボタンの表示ラベルを返す（style が空文字の場合は接続中ゲームパッドから自動判定）。 */
export function padLabel(button: string, style: string): string {
  const s: PadStyle = (PAD_STYLES as readonly string[]).includes(style) ? (style as PadStyle) : detectPadStyle();
  return NAMES[s][button] ?? button.toUpperCase();
}
