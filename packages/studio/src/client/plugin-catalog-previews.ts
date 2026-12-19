import { thumbnails } from "./plugin-thumbnails.ts";

/** カタログ詳細のスクリーンショットに添える操作・画面キャプション（機能全体の概要はカタログ本体から取得）。 */
const captions = new Map<string, [ja: string, en: string]>([
  ["live2d", ["Live2D 立ち絵の表情と動きを選ぶ", "Choose expressions and motions for a Live2D sprite"]],
  ["spine", ["Spine 立ち絵のアニメーションとスキンを選ぶ", "Choose an animation and skin for a Spine sprite"]],
  ["remote-connect", ["接続用 QR コードをスマホで読み取る", "Scan a QR code to open Studio on your phone"]],
]);

export function catalogPreview(id: string, language: "ja" | "en") {
  return {
    thumbnail: thumbnails[`./plugin-thumbnails/${id}.webp`],
    caption: captions.get(id)?.[language === "en" ? 1 : 0],
  };
}
