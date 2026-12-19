import type { StudioStrings } from "./strings.ts";
import { stringsCommonEn } from "./strings/common-en.ts";
import { stringsProjectEn } from "./strings/project-en.ts";
import { stringsGameEn } from "./strings/game-en.ts";
import { stringsAssetsEn } from "./strings/assets-en.ts";
import { stringsMapEn } from "./strings/map-en.ts";
import { stringsStageEn } from "./strings/stage-en.ts";
import { stringsAgentsEn } from "./strings/agents-en.ts";
import { stringsChecksEn } from "./strings/checks-en.ts";
import { stringsEditorEn } from "./strings/editor-en.ts";

/**
 * Studio の英語 UI 文言定義。
 * strings.ts の S と同じ構造を持ち、studioLanguage() が "en" のときに S へ上書き適用する（網羅性は studio/test/strings.test.ts で検証）。
 */
export const S_EN: StudioStrings = {
  ...stringsCommonEn,
  ...stringsProjectEn,
  ...stringsGameEn,
  ...stringsAssetsEn,
  ...stringsMapEn,
  ...stringsStageEn,
  ...stringsAgentsEn,
  ...stringsChecksEn,
  ...stringsEditorEn,
};
