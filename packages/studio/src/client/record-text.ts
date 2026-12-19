import { englishLabel, englishRecordText } from "../model/record-text.ts";
import { studioLanguage } from "./strings.ts";

/**
 * TaskRecord に日本語で記録されたシステム定型文（進捗、失敗理由、承認タイトル、回答補足など）を、英語 UI 表示時に英語へ変換する。
 * 変換テーブルにない文（エージェント自身の出力など）はそのまま返す。テーブル定義と網羅性検証は model/record-text.ts を参照。
 */
export function recordText(text: string): string {
  return studioLanguage() === "en" ? englishRecordText(text) : text;
}

/** 案の名称に付随する記録時の選択プリセット名を、英語 UI 表示時に英語へ変換する。 */
export function recordLabel(label: string): string {
  return studioLanguage() === "en" ? englishLabel(label) : label;
}
