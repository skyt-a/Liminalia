import { defineCommandPlugin, t } from "@liminalia/sdk";

// VS Code 拡張機能テスト用のデモプラグイン。画面を一瞬光らせる @glint コマンドのみを定義する。
export default defineCommandPlugin({
  name: "demo",
  commands: [
    {
      name: "glint",
      summary: "画面を一瞬光らせる",
      params: {
        color: t.color("光の色", "#ffffff"),
        time: t.duration("光っている時間", "200ms"),
      },
      example: "@glint color=#ffeeaa time=300ms",
    },
  ],
});
