/**
 * 開発サーバー専用の開発者向けオーバーレイ UI（変数インスペクタ、パフォーマンス計測、立ち絵位置調整リンク、行番号表示）の表示言語判定。
 * ゲーム本編の言語設定とは切り離し、Studio 本体および立ち絵位置調整ツール（caster/main.ts）と同じ優先順
 * （URL の ?lang= → 同一オリジン localStorage の Studio 言語設定 → ブラウザ言語）で決定する。
 */
export const devEnglish: boolean = (() => {
  if (typeof location === "undefined") return false;
  const given = new URLSearchParams(location.search).get("lang");
  if (given === "ja" || given === "en") return given === "en";
  try {
    const v = localStorage.getItem("liminalia.studio.language");
    if (v === "ja" || v === "en") return v === "en";
  } catch {
    // localStorage にアクセスできない場合はブラウザ言語にフォールバックする
  }
  return typeof navigator !== "undefined" && !navigator.language.toLowerCase().startsWith("ja");
})();

/** 現在の開発ツール表示言語に応じた文言を返す。 */
export const devText = (ja: string, en: string): string => (devEnglish ? en : ja);
