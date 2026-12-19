/**
 * AI 依頼に添付する選択行のシナリオ本文抽出。
 * 相談と同様に、依頼時点の保存済みシナリオから選択範囲の本文を切り出して TaskRecord の target.text に保持する
 * （作業コピーは保存済みシナリオから作成されるため、エージェントが参照する行内容と一致する。クライアント側は依頼送信前に未保存変更を保存する）。
 */

/** 添付する選択範囲の最大行数と最大文字数（超過分は末尾を切り詰める）。 */
export const SELECTED_MAX_LINES = 400;
export const SELECTED_MAX_CHARS = 12_000;

/**
 * 保存済みシナリオから選択行範囲（line〜to、1 始まり）の本文を取得する。ファイル読み取り失敗や範囲外の場合は undefined。
 * read はシナリオ名から保存済みテキストを返す関数（読めない場合は例外を投げる）。
 */
export function selectedLines(read: (file: string) => string, target: { file: string; line?: number; to?: number }): string | undefined {
  const from = target.line;
  if (from === undefined || !Number.isInteger(from) || from < 1) return undefined;
  let text: string;
  try {
    text = read(target.file);
  } catch {
    // シナリオが存在しない、または不正なファイル名の場合は本文添付を省略する（依頼自体は続行させる）
    return undefined;
  }
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (from > lines.length) return undefined;
  const end = Math.min(Math.max(from, target.to ?? from), lines.length, from + SELECTED_MAX_LINES - 1);
  const body = lines.slice(from - 1, end).join("\n");
  return body.length > SELECTED_MAX_CHARS ? `${body.slice(0, SELECTED_MAX_CHARS)}…` : body;
}
