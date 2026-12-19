// Ink、Yarn Spinner、Ren'Py、Twine のシナリオを .lim に変換するコアモジュール（ブラウザ環境でも動作可）。ファイル I/O を伴うインポート処理は ./node で提供する。
export { importInk, type InkImportOptions } from "./ink.ts";
export { importYarn, type YarnSource } from "./yarn.ts";
export { importRenpy, renpyLanguageCode, type RenpyAsset, type RenpyCast, type RenpyOptions, type RenpyResult, type RenpySource, type RenpyTranslation } from "./renpy.ts";
export { importTwine, type TwineImportOptions } from "./twine.ts";
export { DEFAULT_COMMANDS, mapCommand, splitCommand, type CommandMap } from "./commands.ts";
export { recheck, storyReport, type StoryCheck } from "./report.ts";
export { limFileName, type StoryFile, type StoryImportOptions, type StoryImportResult } from "./session.ts";
export type { EndMode, Issue, Outcome } from "./ir.ts";
