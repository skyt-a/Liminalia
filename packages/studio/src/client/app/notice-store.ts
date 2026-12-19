import type { Accessor } from "solid-js";
import { cell } from "./cell.ts";

/** メイン通知バーの表示データ（label は第 1 ボタン、more は第 2 ボタンのラベルで未使用時は null。非表示化後も次回表示まで文面を保持）。 */
export interface NoticeView {
  text: string;
  label: string | null;
  more?: string | null;
  hidden: boolean;
}

/** 上段スタックに退避された「元に戻す」付き通知の表示データ。 */
export interface KeptNotice {
  id: number;
  text: string;
  label: string;
}

/**
 * 通知バーの状態 slice。状態更新は app/notice-actions.ts の usecase が行い、退避スタックの基準位置計測は Notices コンポーネントが行う。
 * ボタン押下時のコールバック自体は store に格納せず usecase 側で保持する。
 */
export interface NoticeSlice {
  shown: Accessor<NoticeView>;
  peekShown(): NoticeView;
  /** メイン通知バーの表示内容を更新する（内容が同一なら再通知しない）。 */
  show(view: NoticeView): void;
  /** 上段に退避中の通知リスト（初回退避までは null としコンテナ要素も描画しない）。 */
  kept: Accessor<readonly KeptNotice[] | null>;
  peekKept(): readonly KeptNotice[] | null;
  setKept(list: readonly KeptNotice[]): void;
  /** 退避通知スタックの下端オフセット CSS 値（--notice-kept-bottom。未計測時は null）。 */
  keptBottom: Accessor<string | null>;
  setKeptBottom(bottom: string): void;
}

export function noticeSlice(): NoticeSlice {
  const [shown, setShown, peekShown] = cell<NoticeView>({ text: "", label: null, hidden: true });
  const [kept, setKept, peekKept] = cell<readonly KeptNotice[] | null>(null);
  const [keptBottom, setKeptBottom, peekBottom] = cell<string | null>(null);
  return {
    shown,
    peekShown,
    show: (view) => {
      const now = peekShown();
      if (now.text === view.text && now.label === view.label && (now.more ?? null) === (view.more ?? null) && now.hidden === view.hidden) return;
      setShown(view);
    },
    kept,
    peekKept,
    setKept,
    keptBottom,
    setKeptBottom: (bottom) => {
      if (bottom !== peekBottom()) setKeptBottom(bottom);
    },
  };
}
