import type { Diagnostic } from "./ast.ts";

/** UTF-8 BOM（U+FEFF）。Windows のメモ帳などがシナリオや JSON ファイルの先頭に付与することがある。 */
export const BOM = "\uFEFF";

/**
 * 先頭の UTF-8 BOM を最大 1 つ分離し、外した BOM（なければ ""）と本文を返す。
 * シナリオや設定 JSON の先頭 BOM の除去はこの関数に一本化する（parse、ドラフト判定、フォーマッタ、設定 JSON 読み込み。ブラウザの fetch().text() も BOM を除去するためプレイヤー実行時と挙動が一致する）。
 * ファイルを書き戻す際は元の bom を先頭に復元する。
 */
export function splitBom(text: string): { bom: string; text: string } {
  return text.startsWith(BOM) ? { bom: BOM, text: text.slice(1) } : { bom: "", text };
}

/** 先頭の UTF-8 BOM を最大 1 つ除去した文字列を返す（splitBom のラッパー）。 */
export function stripBom(text: string): string {
  return splitBom(text).text;
}

/**
 * シナリオのバイト列が有効な UTF-8 か検証する。UTF-8 として有効なら null を返し、不正な場合は推定される文字エンコーディング名（"UTF-16", "Shift_JIS", "EUC-JP"、判定不能なら "?"）を返す。
 * Shift_JIS 等で保存された .lim を文字化けしたまま読み込まないために使用する（lim check, lim trace, lim coverage, プロジェクト読み込み）。
 */
export function scenarioEncoding(bytes: Uint8Array): string | null {
  if (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) return "UTF-16";
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return null;
  } catch {
    // 有効な UTF-8 ではないため、後続で可能性の高いレガシー文字エンコーディングを推定する
  }
  for (const [label, name] of [
    ["shift_jis", "Shift_JIS"],
    ["euc-jp", "EUC-JP"],
  ] as const) {
    try {
      new TextDecoder(label, { fatal: true }).decode(bytes);
      return name;
    } catch {
      // このエンコーディングでもデコード失敗したため次の候補を試す
    }
  }
  return "?";
}

/** UTF-8 として読み込めないシナリオファイルに対する診断（bad-encoding）を生成する。encoding には scenarioEncoding の戻り値を渡す。 */
export function encodingDiagnostic(file: string, encoding: string): Diagnostic {
  return {
    severity: "error",
    code: "bad-encoding",
    message: encoding === "?" ? "このファイルは UTF-8 で読めません（文字コードが分かりません）" : `このファイルは UTF-8 で読めません（${encoding} で保存されているようです）`,
    file,
    line: 1,
    hint: "エディタで文字コードを UTF-8 にして保存し直します",
  };
}

/**
 * プロジェクトファイルを書き換えるコマンド（リネーム、フォーマット、lim migrate, lim i18n, lim prose など）が、UTF-8 でないシナリオファイルを検出して
 * 書き込み前に中断する際のエラーメッセージを生成する（文字化けした状態で上書き保存すると復元できなくなるため）。files は拡張子なしのシナリオ名配列。
 */
export function notUtf8StopMessage(files: readonly string[], language: "ja" | "en" = "ja"): string {
  if (language === "en") {
    const one = files.length === 1;
    return `Nothing was rewritten because ${one ? "a script file isn't" : "some script files aren't"} UTF-8: ${files.map((f) => `${f}.lim`).join(", ")}. Save ${one ? "it" : "them"} as UTF-8 in an editor, then run this again`;
  }
  return `UTF-8 で読めないシナリオファイルがあるため、何も書き換えませんでした: ${files.map((f) => `${f}.lim`).join("、")}。エディタで UTF-8 で保存し直してから、もう一度実行します`;
}
