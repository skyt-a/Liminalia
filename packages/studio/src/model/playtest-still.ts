import type { NvlPart, StageState } from "@liminalia/runtime";

/**
 * AI テストプレイ用の静止画ステージ状態（ページ時点のステージスナップショットに当該ページの本文を復元したもの）。
 * プレイ状況の UI プレビューと、AI への画面共有時に添付するスクリーンショット（開発サーバー側）の両方で、プレイヤーの stage-still を通じて描画する。
 */

/** 静止画に復元するページ情報（表示本文とキャラクター名欄）。 */
export interface StillPage {
  speaker: string | null;
  name?: string;
  text: string;
}

/** 本文文字列をプレイヤー表示用の NvlPart 配列に変換する（改行は br）。 */
function textParts(text: string): NvlPart[] {
  const style = { bold: false, italic: false, color: null, perChar: null, size: null, mark: null };
  const out: NvlPart[] = [];
  text.split("\n").forEach((line, i) => {
    if (i > 0) out.push({ br: true });
    if (line) out.push({ text: line, ruby: null, style: { ...style } });
  });
  return out;
}

/**
 * プレイヤーで描画するステージ状態（ページ時点のスナップショットに本文を復元したもの）を組み立てる。
 * page が null なら本文を表示せず、hideWindow が true ならメッセージウィンドウも非表示にする（思考中表示用。オーバーレイカードが本文の代わりになる）。
 */
export function stillOf(scene: StageState, page: StillPage | null, hideWindow = false): StageState {
  const stage = structuredClone(scene);
  delete stage.noclickPage;
  delete stage.nvlPages;
  if (hideWindow) {
    stage.window = false;
    return stage;
  }
  if (!page) return stage;
  const shown = { speaker: page.speaker, ...(page.name ? { label: page.name } : {}), parts: textParts(page.text) };
  if (stage.nvl === true) stage.nvlPages = [shown];
  else stage.noclickPage = shown;
  return stage;
}
