import { settled } from "./actions.ts";
import { bandsField } from "../editor/bands.tsx";
import { trackField } from "../editor/context.ts";
import { localDiagnostics } from "../editor/lint.tsx";
import { standaloneFileTabs, type FileTabsActions } from "../file-tabs.tsx";
import type { StudioApp } from "./context.ts";

/**
 * テストおよび検証スクリプト（dev/verify*.ts）用のデバッグインターフェース（`window.__liminaliaStudioApp.debug`）。
 * 参照されるたびに現在の状態（editor・file・status 等）を反映したオブジェクトを返す。
 */
/** 初期ファイルのオープンが完了した StudioApp の集合（完了前は debug.editor を隠すことで、テスト側が起動完了を判定できるようにする）。 */
const started = new WeakSet<StudioApp>();

/** 初期化処理で最初のファイルを開き終えた時点（開くファイルが無い場合を含む）で呼び出す。 */
export function markStarted(app: StudioApp): void {
  started.add(app);
}

export function makeDebug(app: StudioApp) {
  const { store, tools } = app;
  const editor = started.has(app) ? tools.script.editor : undefined;
  return {
    /**
     * 非同期データ（プロジェクト情報・ストーリーマップ）の取得と画面反映が完了するまで待機する。
     * dispatch の戻り値も同じタイミングで解決するため、明示的に dispatch した処理はそちらを await してもよい。
     */
    settled: async () => {
      await Promise.all([settled(store.project.data), settled(store.map.data)]);
    },
    editor,
    file: store.file.peekName(),
    status: tools.script.status,
    /** キー入力ごとのローカル構文チェックを 1 回実行する（パフォーマンス計測用）。 */
    lint: () => localDiagnostics(tools.script.editor!.state),
    /** 演出持続トラック（トラックごとの区間）と、それがファイル全体の解析結果に基づくものかを返す。 */
    bands: () => {
      const state = tools.script.editor!.state;
      return {
        whole: state.field(trackField, false) !== null,
        lanes: state.field(bandsField).model.lanes.map((l) => ({ id: l.id, segments: l.segments.map((s) => [s.from, s.to, s.label]) })),
      };
    },
    /** ファイルタブバーを単体でマウントする（タブコンポーネント単体の動作検証用）。 */
    fileTabs: (actions: FileTabsActions) => tools.owned(() => standaloneFileTabs(actions)),
    /** プレビュー側が最後に描画完了を報告してきたシナリオ位置。 */
    stageShown: () => store.stage.shownAt(),
    /** プレビューが最後に描画した状態がコマンド行実行直後の静止状態（stage-still）かどうか。 */
    stageStill: () => store.stage.stillShown(),
    /** プレビュー操作パネルの設定状態と、プレイヤー側から最後に通知された一時停止・ミュート状態。 */
    stageControls: () => {
      const { paused, muted, large, follow } = store.stage.controls;
      return { paused, muted, large, follow, fullscreen: store.stage.fullscreen(), player: store.stage.controlled() };
    },
  };
}
