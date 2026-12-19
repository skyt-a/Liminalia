import type { Accessor } from "solid-js";
import type { MergeResult, Resolution } from "../model/merge3.ts";
import type { HistorySource } from "../panes/history.tsx";
import type { MergeOptions, MergeRequest, QuickItem } from "../panes/overlays.tsx";
import { cell } from "./cell.ts";

/**
 * 各種モーダル・オーバーレイの状態 slice 群（⌘K クイックパレット、競合マージ、変更履歴、素材ドロップ確認、ガイドツアー）。
 * 各オーバーレイの開閉はデータ値（null で閉鎖）で表し、app/shell.tsx 内のコンポーネントが購読する。
 * 手続き型レイヤーからの更新は原則 microtask で描画・フォーカス制御されるが、⌘K の再オープンや履歴クローズ後のエディタフォーカス復帰のみ host.paint で同期描画する。
 */
export interface OverlaysSlice {
  quick: QuickSlice;
  merge: MergeSlice;
  history: HistorySlice;
  drop: DropSlice;
  tour: TourSlice;
}

/** ⌘K クイックパレットの状態 slice。 */
export interface QuickSlice {
  /** パレットに表示する候補リスト（閉鎖中は null。開いたまま非同期候補を追記する際は新配列で更新する）。 */
  items: Accessor<readonly QuickItem[] | null>;
  isOpen(): boolean;
  /** パレットを開く（既に開いている場合は一旦閉じて入力クエリと選択インデックスをリセットしてから開き直す）。 */
  open(items: readonly QuickItem[]): void;
  /** パレット表示中に非同期取得された候補を追加する（入力クエリと選択状態は維持し、既に閉じていれば無視する）。 */
  add(items: readonly QuickItem[]): void;
  close(): void;
}

/** 競合マージ解決ダイアログの状態 slice。 */
export interface MergeSlice {
  shown: Accessor<MergeRequest | null>;
  isOpen(): boolean;
  /** 競合箇所を表示してユーザーの選択完了を待機する（both が false の場合は「両方残す」選択肢を非表示にする）。 */
  resolve(file: string, result: MergeResult, options?: MergeOptions): Promise<Resolution[]>;
  /** マージ選択を確定して待機中の Promise を解決する（キャンセル時は null）。 */
  finish(value: Resolution[] | null): void;
}

/** ファイル変更履歴オーバーレイの状態 slice。 */
export interface HistorySlice {
  /** 表示対象ファイルの履歴ソース（閉鎖中は null。同一ファイルでも新オブジェクトが渡されれば再取得する）。 */
  source: Accessor<HistorySource | null>;
  isOpen(): boolean;
  /** 履歴オーバーレイを開き、世代一覧と先頭世代の読み込みおよびリストへの初期フォーカス完了まで待機する。 */
  show(source: HistorySource): Promise<void>;
  /** コンポーネント側での初期読み込み完了を通知し、show の待機 Promise を解決する。 */
  loaded(): void;
  /** 履歴オーバーレイを閉じ、host.historyClosed を呼び出す。 */
  close(): void;
}

/** ドロップされた素材ファイルのインポート確認ダイアログ状態 slice。 */
export interface DropSlice {
  files: Accessor<readonly File[] | null>;
  isOpen(): boolean;
  show(files: readonly File[]): void;
  close(): void;
}

/** 初回ガイドツアーの状態 slice（現在表示中のステップ番号、非表示時は null）。 */
export interface TourSlice {
  index: Accessor<number | null>;
  /** 指定ステップへ遷移する（null でツアー終了。各ステップの事前準備フック before は呼び出し元の tourIndex が先に実行する）。 */
  go(index: number | null): void;
}

/** OverlaysSlice が外部から受け取る同期描画・フォーカス復帰フック。 */
export interface OverlaysHost {
  /** store の変更を即座に DOM へ同期反映する（クローズ直後の再オープンやエディタフォーカス復帰時のみ使用）。 */
  paint(): void;
  /** 変更履歴オーバーレイ閉鎖時の後処理（エディタへのフォーカス復帰など）。 */
  historyClosed(): void;
}

export function overlaysSlice(host: OverlaysHost): OverlaysSlice {
  return { quick: quickSlice(host), merge: mergeSlice(), history: historySlice(host), drop: dropSlice(), tour: tourSlice(host) };
}

function quickSlice(host: OverlaysHost): QuickSlice {
  const [items, setItems, peek] = cell<readonly QuickItem[] | null>(null);
  return {
    items,
    isOpen: () => peek() !== null,
    open: (list) => {
      if (peek() !== null) {
        setItems(null);
        // 再オープン前に一度閉鎖状態を同期描画し、QuickOverlay の effect が開閉遷移を検知してフォーカス復帰先を再記録できるようにする
        host.paint();
      }
      setItems([...list]);
    },
    add: (list) => {
      const now = peek();
      if (now === null || list.length === 0) return;
      setItems([...now, ...list]);
    },
    close: () => {
      if (peek() === null) return;
      setItems(null);
      // パレット項目から続けて別のパレットを開くケースでも開閉遷移が検知されるよう閉鎖を同期描画する
      host.paint();
    },
  };
}

function mergeSlice(): MergeSlice {
  const [shown, setShown, peek] = cell<MergeRequest | null>(null);
  // 競合解決要求の待機キュー（先頭 1 件のみ表示し、メインエディタ・分割エディタ・データフォームで同時に競合しても後続要求で上書きしない）
  const pending: { request: MergeRequest; done: (value: Resolution[] | null) => void }[] = [];
  const show = () => setShown(pending[0]?.request ?? null);
  return {
    shown,
    isOpen: () => peek() !== null,
    resolve: (file, result, options = {}) =>
      new Promise<Resolution[] | null>((resolve) => {
        pending.push({ request: { file, result, options, cancelable: false }, done: resolve });
        if (pending.length === 1) show();
      }) as Promise<Resolution[]>,
    finish: (value) => {
      const head = pending.shift();
      show();
      head?.done(value);
    },
  };
}

function historySlice(host: OverlaysHost): HistorySlice {
  const [source, setSource, peek] = cell<HistorySource | null>(null);
  /** show() が待機している初期ロード完了コールバック（ロード完了またはクローズ時に解決する）。 */
  let waiting: (() => void) | null = null;
  const settle = () => {
    const w = waiting;
    waiting = null;
    w?.();
  };
  return {
    source,
    isOpen: () => peek() !== null,
    show: (s) => {
      settle();
      return new Promise<void>((resolve) => {
        waiting = resolve;
        setSource(s);
      });
    },
    loaded: settle,
    close: () => {
      setSource(null);
      // オーバーレイ非表示を同期描画してからエディタへフォーカスを戻し、外側クリック時のデフォルトフォーカス移動と競合しないようにする
      host.paint();
      settle();
      host.historyClosed();
    },
  };
}

function dropSlice(): DropSlice {
  const [files, setFiles, peek] = cell<readonly File[] | null>(null);
  return {
    files,
    isOpen: () => peek() !== null,
    show: (list) => {
      setFiles([...list]);
    },
    close: () => {
      setFiles(null);
    },
  };
}

function tourSlice(host: OverlaysHost): TourSlice {
  const [index, setIndex] = cell<number | null>(null);
  return {
    index,
    go: (i) => {
      setIndex(i);
      // ガイドツアーは前面でキー・ポインタ入力を捕捉するため、開閉やステップ遷移を同期描画して背後ペインへの誤入力を防ぐ
      host.paint();
    },
  };
}
