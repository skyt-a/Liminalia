/** シナリオのカーソル行で表示中の立ち絵情報（キャラクター画面での初期選択に使用）。 */
export interface SpritePick {
  who: string;
  appearance: string;
  variant: string;
  position: string;
}

/** 立ち絵位置調整（Caster）画面（開発サーバーの `/__liminalia/cast`）の埋め込み用 URL（Studio 内ではヘッダーとゲーム画面リンクを非表示）。 */
export const CASTER_PAGE = "/__liminalia/cast?embed=1";
