import type { StudioStore } from "./store.ts";
import type { NoticeButton } from "./tools.ts";

/** 下部通知バーの状態更新アクション。 */
export type NoticeAction =
  /** 下部通知バーにメッセージを表示する（action 指定時は「元に戻す」等のボタンを添え、表示中だった前回の Undo 付き通知は上段スタックへ退避する）。 */
  | { type: "notice/show"; text: string; action?: NoticeButton }
  /** 現在表示中の通知バーのアクションボタンを実行する（先に通知を閉じてから実行。more は第 2 ボタン）。 */
  | { type: "notice/run"; more?: boolean }
  /** 上段スタックに残された通知のアクションボタンを実行し、その通知を消去する。 */
  | { type: "notice/kept"; id: number }
  /** 表示中の「元に戻す」付き通知を一括消去する（ごみ箱画面から手動復元した後など、二重復元を防ぐために呼ぶ）。 */
  | { type: "notice/clear-undo" };

/** ボタン付き通知および通常通知の自動消去までの表示時間（ms）。 */
const ACTION_SHOWN = 12000;
const PLAIN_SHOWN = 6000;
/** 上段スタックへ退避した通知に保証する最低表示時間（ms）。 */
const KEPT_MIN = 4000;
/** 上段スタックに保持する通知の最大件数。 */
const KEPT_MAX = 3;

/**
 * 通知バーの usecase を生成する。ボタンのコールバック関数とタイマーは store のプロキシに入れずクロージャ内のプレーン変数で管理する。
 * ここでは store 更新のみ行い、即時描画が必要な境界呼び出しは tools.notify、スタック位置の計測は Notices コンポーネントの effect が担う。
 */
export function noticeUsecases(store: StudioStore): (action: NoticeAction) => void {
  const n = store.notice;
  /** 現在メイン通知バーに表示中のボタン付き通知データと有効期限（未表示時は null）。 */
  let current: { text: string; action: NoticeButton; until: number } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** 上段スタックに退避中の通知 ID から実行コールバックへのマップ（store.notice.kept と同じ順序に対応）。 */
  const keptActions = new Map<number, () => void>();
  let keptSeq = 0;

  const hide = () => n.show({ ...n.peekShown(), hidden: true });

  /** 有効期限の残っている「元に戻す」付き通知を上段スタックへ退避する（最大 3 件。期限切れまたは押下時に消去）。 */
  const keep = (notice: { text: string; action: NoticeButton; until: number }) => {
    const id = ++keptSeq;
    keptActions.set(id, () => notice.action.run());
    const list = [...(n.peekKept() ?? []), { id, text: notice.text, label: notice.action.label }];
    for (const gone of list.splice(0, Math.max(0, list.length - KEPT_MAX))) keptActions.delete(gone.id);
    n.setKept(list);
    setTimeout(() => removeKept(id), Math.max(KEPT_MIN, notice.until - Date.now()));
  };

  const removeKept = (id: number) => {
    keptActions.delete(id);
    const list = n.peekKept();
    if (list?.some((k) => k.id === id)) n.setKept(list.filter((k) => k.id !== id));
  };

  return (action) => {
    switch (action.type) {
      case "notice/show": {
        const { text, action: button } = action;
        // 直前の通知の「元に戻す」ボタンが新しい通知の上書きで失われないよう上段へ退避する
        const before = current;
        if (before && !n.peekShown().hidden && before.until > Date.now()) keep(before);
        current = button ? { text, action: button, until: Date.now() + ACTION_SHOWN } : null;
        n.show({ text, label: button ? button.label : null, more: button?.more?.label ?? null, hidden: false });
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          hide();
          current = null;
        }, button ? ACTION_SHOWN : PLAIN_SHOWN);
        return;
      }
      case "notice/run": {
        const run = action.more ? current?.action.more : current?.action;
        hide();
        current = null;
        run?.run();
        return;
      }
      case "notice/kept": {
        const run = keptActions.get(action.id);
        removeKept(action.id);
        run?.();
        return;
      }
      case "notice/clear-undo":
        keptActions.clear();
        if (n.peekKept()) n.setKept([]);
        if (current) {
          hide();
          current = null;
        }
        return;
    }
  };
}
