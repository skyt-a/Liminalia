/** 戻る・進む履歴の 1 地点を表すデータ（編集画面では file と line を持ち、他画面では file が null で画面固有の navState を保持する）。 */
export type Place = { surface: string; file: string | null; line: number; state?: unknown; /** 編集画面を AI ワイド表示レイアウトで開いていたかどうか。 */ wide?: boolean };

/** 2 つの履歴地点が同一位置を指しているか判定する（画面固有 state は JSON 文字列化して比較）。 */
export const samePlace = (a: Place, b: Place) => a.surface === b.surface && !!a.wide === !!b.wide && a.file === b.file && a.line === b.line && JSON.stringify(a.state) === JSON.stringify(b.state);

/**
 * 戻る・進むのナビゲーション履歴 slice。実配列はプレーンに保持し（UI 側は shell の canBack / canForward を購読）、更新は nav-actions.ts が行う。
 * held カウンタが正の間（履歴移動中やファイルオープンに伴う自動画面遷移中）は新規記録を抑止する。
 */
export interface NavSlice {
  back: Place[];
  forward: Place[];
  held: number;
  /** 同期関数 f の実行中だけ履歴への新規記録を一時停止する（非同期で await を跨ぐ箇所は呼び出し側で held を直接増減させる）。 */
  hold<T>(f: () => T): T;
}

export function navSlice(): NavSlice {
  const nav: NavSlice = {
    back: [],
    forward: [],
    held: 0,
    hold: (f) => {
      nav.held++;
      try {
        return f();
      } finally {
        nav.held--;
      }
    },
  };
  return nav;
}
