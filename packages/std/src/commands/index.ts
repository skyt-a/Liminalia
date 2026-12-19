import { defineCommandPlugin, withEnglish } from "@liminalia/plugin-host";
import { COMMANDS as act } from "./act.ts";
import { COMMANDS as anim } from "./anim.ts";
import { COMMANDS as chapter } from "./chapter.ts";
import { COMMANDS as chat } from "./chat.ts";
import { ARCHIVE_DATA, COMMANDS as archive } from "./archive.ts";
import { checkStdData } from "./data-check.ts";
import { COMMANDS as effect } from "./effect.ts";
import { COMMANDS as emote } from "./emote.ts";
import { STD_COMMANDS_EN } from "./en.ts";
import { COMMANDS as html } from "./html.ts";
import { COMMANDS as hud } from "./hud.ts";
import { COMMANDS as image } from "./image.ts";
import { COMMANDS as investigate, INVESTIGATION_DATA } from "./investigate.ts";
import { COMMANDS as lighting } from "./lighting.ts";
import { COMMANDS as mapChoice } from "./map-choice.ts";
import { COMMANDS as manga } from "./manga.ts";
import { COMMANDS as movie } from "./movie.ts";
import { COMMANDS as notify } from "./notify.ts";
import { COMMANDS as oneshot, checkOneShots } from "./oneshot.ts";
import { COMMANDS as particles } from "./particles.ts";
import { COMMANDS as screen } from "./screen.ts";
import { COMMANDS as staffRoll } from "./staff-roll.ts";
import { COMMANDS as text } from "./text.ts";

/**
 * 標準コマンドプラグイン（画像・レイヤー・ブレンド合成・フィルタ・立ち絵移動・動画・アニメーション・
 * 画面トランジション・カメラ・レイヤーテキスト・静的 HTML・パーティクル・画面エフェクト・チャット・スタッフロール・
 * 通知・単発演出・調査パート・マップ選択・図鑑・常駐 HUD・章演出・漫符・立ち絵アクション・漫画演出）。
 * 全プロジェクトに標準で組み込まれるため、liminalia.json の plugins への明記は不要。
 * TyranoScript（.ks）タグからの変換ルールは @liminalia/ks-import の STD_MAPPINGS 側で管理する。
 */
export default defineCommandPlugin({
  name: "std",
  // 英語メタデータ（summaryEn / docEn / keywordsEn / exampleEn）を en.ts の定義からマージする
  commands: withEnglish([...image, ...movie, ...anim, ...screen, ...text, ...html, ...particles, ...effect, ...lighting, ...chat, ...staffRoll, ...notify, ...oneshot, ...investigate, ...mapChoice, ...archive, ...hud, ...chapter, ...emote, ...act, ...manga], STD_COMMANDS_EN),
  // 標準コマンドが参照する JSON データファイルのスキーマ宣言（静的チェック・Studio のフォーム編集・リネーム追従で使用）
  data: [INVESTIGATION_DATA, ARCHIVE_DATA],
  // 単発演出（@flipbook の連番フレーム定義など）および @investigate / @archive-unlock 等が参照するデータ ID をプロジェクト横断で検証する
  check: (project) => [...checkOneShots(project), ...checkStdData(project)],
});

export * as imageState from "./image.ts";
export * as animState from "./anim.ts";
export * as screenState from "./screen.ts";
export * as textState from "./text.ts";
export * as movieState from "./movie.ts";
export * as particlesState from "./particles.ts";
export * as effectState from "./effect.ts";
export * as chatState from "./chat.ts";
export * as htmlState from "./html.ts";
export * as oneshotState from "./oneshot.ts";
export * as investigation from "./investigate.ts";
export * as mapChoice from "./map-choice.ts";
export * as archive from "./archive.ts";
export * as hudState from "./hud.ts";
export * as emoteState from "./emote.ts";
export * as actState from "./act.ts";
export { leaveParam, presentLeaving } from "./chapter.ts";

// プラグイン SDK（@liminalia/sdk/std の presentLeaving）から呼び出される実体関数を登録する
import { provide as provideToSdk } from "@liminalia/sdk/host";
import { presentLeaving as presentLeavingForSdk } from "./chapter.ts";
provideToSdk("std", { presentLeaving: presentLeavingForSdk });
