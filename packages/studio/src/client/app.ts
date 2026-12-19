import type { Diagnostic } from "@liminalia/lang";
import type { CheckResult, CoverageResult, ProjectInfo, ReviewAction, ReviewList, TestPlayDiagnostic } from "../protocol.ts";
import type { Action } from "./app/actions.ts";
import { assemble, type StudioOptions } from "./app/assemble.ts";
import type { StudioApp } from "./app/context.ts";
import { makeDebug } from "./app/debug.ts";
import { cycleTheme, setZoom } from "./app/quick.ts";
import { playFrom } from "./app/run.ts";
import * as Ops from "./app/script-ops.ts";
import type { NoticeButton, StatusPopover } from "./app/tools.ts";
import type { Panel } from "./app/state.ts";
import { Api } from "./api.ts";
import type { PartsHandle } from "./parts-pane.tsx";
import type { CardTarget } from "./editor/cards.tsx";
import type { ScriptContext } from "./editor/context.ts";
import type { ScriptEditor } from "./editor/editor.ts";
import type { MobileShell } from "./mobile.tsx";
import type { OverflowDiagnostic } from "./model/overflow.ts";
import type { TocHandle } from "./panes/toc.tsx";
import type { FileSync, SaveStatus } from "./sync.ts";
import type { ViewHost } from "./views.tsx";

export type { StudioOptions } from "./app/assemble.ts";

/**
 * Studio クライアントの公開ファサードクラス（`mountStudio` が生成し `window.__liminaliaStudioApp` に公開）。
 * 画面構築は `app/assemble.ts`、状態管理と更新は `store` / `dispatch`、内部操作は `app/tools.ts` と各 usecase が担い、
 * このクラスは外部から呼び出される公開 API のみをシグネチャを変えずに 1 行委譲で提供する。
 * - 公開・デバッグ API: `debug`, `editor`, `toc`, `sync`, `project`, `playFrom`, `open`, `dispatch`
 * - ライフサイクル・デスクトップ連携: `start`, `api`, `flush`, `reimport`, `reload`, `find`, `findAll`
 * - テストおよび開発検証用アクセサ: 後半の各プロパティ・メソッド
 */
export class Studio {
  readonly api: Api;
  /** Studio 内部の状態ストア・ディスパッチャ・ツール群（`start()` でルート描画が完了した時点で設定される）。 */
  private app!: StudioApp;
  /** UI を構築して起動するクロージャ（`root` 要素をクロージャ内に保持し、インスタンスフィールドには DOM 参照を持たせない）。 */
  private readonly assemble: () => Promise<void>;

  constructor(root: HTMLElement, options: StudioOptions = {}) {
    this.api = options.api ?? new Api();
    this.assemble = () => assemble(root, this.api, options, (app) => (this.app = app));
  }

  // ---- 公開・自動検証用 API ----

  /** 自動検証・デバッグ用の検査インターフェースを返す（参照のたびに生成: `app/debug.ts`）。 */
  get debug() {
    return makeDebug(this.app);
  }
  /** シナリオエディタインスタンス（`start()` 完了前は undefined）。 */
  get editor(): ScriptEditor {
    return this.app?.tools.script.editor as ScriptEditor;
  }
  /** シーン目次（TOC）の外部操作ハンドル（テストからの `toc.openReplace` 等で使用）。 */
  get toc(): TocHandle {
    return this.app.tools.toc;
  }
  /** 現在開いているシナリオファイルの保存同期コントローラ（テストおよび開発検証用）。 */
  get sync(): FileSync | null {
    return this.app?.tools.script.sync ?? null;
  }
  /** 現在のプロジェクト情報（`store.project` の最新プレーンオブジェクト。テストや `dev/verify` からの直接書き換えにも対応）。 */
  get project(): ProjectInfo {
    return this.app.store.project.peek()!;
  }
  set project(project: ProjectInfo) {
    this.app.store.project.set(project);
  }
  /** 指定ファイルの指定行から「ここからテストプレイ」を起動する（`app/run.ts`）。 */
  playFrom(file: string, line: number): void {
    playFrom(this.app, file, line);
  }
  /**
   * 指定したシナリオファイルを開く（`line` 指定時は該当行へ移動: `app/script-session.ts` の `open`）。
   * 切り替え前に現在開いているファイルの未保存変更を保存し、`focus` が false の場合はエディタへフォーカスを移さない。
   */
  open(file: string, line?: number, focus = true, stay = false): Promise<void> {
    return this.app.tools.script.open(file, line, focus, stay);
  }
  /** アクションをディスパッチして状態を更新する（`app/actions.ts`）。関連する再読み込みとエディタ反映が落ち着くまで待機し、reject しない。 */
  dispatch(action: Action): Promise<void> {
    return this.app.dispatch(action);
  }

  // ---- 起動ライフサイクルとデスクトップ版連携 ----

  /** Studio の UI を構築して起動する（`app/assemble.ts`）。 */
  start(): Promise<void> {
    return this.assemble();
  }
  /** 未保存の変更を即座にすべて保存する（シナリオ → 分割エディタ → 各設定タブ → プラグインの順。競合解決が完了していない場合はエラー文字列で reject）。 */
  flush(): Promise<void> {
    return this.app.tools.script.flush();
  }
  /** インポート元（TyranoScript の `.ks` 等）からプロジェクトを再インポートする（`app/events.ts` の `project/reimport`）。 */
  reimport(): Promise<void> {
    return this.dispatch({ type: "project/reimport" });
  }
  /** 外部で変更されたプロジェクトファイルを再読み込みする（`app/events.ts` の `studio/reload`）。 */
  reload(stay = false): Promise<void> {
    return this.dispatch({ type: "studio/reload", ...(stay ? { stay } : {}) });
  }
  /** ファイル内検索（⌘F、`app/script-ops.ts`）を開く。処理した場合は true を返す。 */
  find(): boolean {
    return Ops.find(this.app);
  }
  /** プロジェクト全体検索（⌘⇧F、`app/script-ops.ts`）を開く。`query` 指定時はその文字列で検索を開始する。 */
  findAll(query?: string): void {
    Ops.findAll(this.app, query);
  }

  // ---- テストおよび開発検証スクリプトが名前で参照する内部アクセサ（シグネチャ維持） ----

  get ctx(): ScriptContext {
    return this.app.tools.script.ctx;
  }
  setSurface(surface: string): void {
    this.app.tools.layout.setSurface(surface);
  }
  notify(text: string, action?: NoticeButton): void {
    this.app.tools.notify(text, action);
  }
  togglePanel(id: Panel): void {
    this.app.tools.layout.togglePanel(id);
  }
  diagnosticsChanged(count: number, list: Diagnostic[]): void {
    void this.dispatch({ type: "file/diagnostics", count, list });
  }
  setZoom(zoom: number): void {
    setZoom(this.app, zoom);
  }
  setStatus(status: SaveStatus): void {
    this.app.tools.script.setStatus(status);
  }
  setFold(fold: boolean): void {
    void this.dispatch({ type: "shell/fold", on: fold });
  }
  saveFailed(e: unknown): void {
    this.app.tools.script.saveFailed(e);
  }
  reviewAct(action: ReviewAction): Promise<boolean> {
    return this.app.tools.reviews.act(action);
  }
  openInspector(target: CardTarget): void {
    void this.dispatch({ type: "inspector/open", target });
  }
  unlock(): void {
    this.app.tools.script.unlock();
  }
  navigate(dir: -1 | 1): Promise<void> {
    return this.dispatch({ type: "nav/go", dir });
  }
  cycleTheme(): void {
    cycleTheme(this.app);
  }
  clearUndoNotices(): void {
    void this.dispatch({ type: "notice/clear-undo" });
  }
  editMarksOf(file: string, label: string | null): Promise<void> {
    return this.dispatch({ type: "marks/scene-edit", file, label });
  }
  loadPreviewLanguages(): Promise<void> {
    return this.dispatch({ type: "preview/load" });
  }
  openOverflow(d: OverflowDiagnostic): Promise<void> {
    return this.dispatch({ type: "check/open-overflow", diagnostic: d });
  }
  /** 構文チェック結果（`store.check` の値。`dev/snap-shell.ts` がバッジや診断表示のスナップショット検証を行う際にも使用）。 */
  get checkResult(): CheckResult | null {
    return this.app.store.check.peek();
  }
  set checkResult(result: CheckResult | null) {
    // スナップショット検証テスト等は diagnostics のみを渡す場合があるため、チェック画面が参照する at / counts を補完して格納する
    if (result) this.app.store.check.set({ ...result, at: result.at ?? new Date(0).toISOString(), counts: result.counts ?? {} });
  }
  get coverageResult(): CoverageResult | null {
    return this.app.store.coverage.peek();
  }
  set coverageResult(result: CoverageResult | null) {
    void this.dispatch({ type: "coverage/set", result });
  }
  get overflowFound(): readonly OverflowDiagnostic[] | null {
    return this.app.store.overflow.peek();
  }
  set overflowFound(found: readonly OverflowDiagnostic[] | null) {
    this.app.store.overflow.setFound(found);
  }
  get testPlayProblems(): readonly TestPlayDiagnostic[] {
    return this.app.store.testPlay.peek();
  }
  set testPlayProblems(list: readonly TestPlayDiagnostic[]) {
    this.app.store.testPlay.set(list);
  }
  get charsPopover(): StatusPopover {
    return this.app.tools.popovers.chars;
  }
  get parts(): PartsHandle {
    return this.app.tools.parts;
  }
  get mobile(): MobileShell | null {
    return this.app.tools.mobile;
  }
  get stage() {
    return this.app.store.stage;
  }
  get views(): ViewHost {
    return this.app.tools.views;
  }
  get reviewTexts(): ReadonlyMap<string, { hash: string; text: string }> {
    return this.app.tools.reviews.texts;
  }
  get reviewList(): ReviewList | null {
    return this.app.store.reviews.peekList();
  }
  set reviewList(list: ReviewList) {
    this.app.store.reviews.setList(list);
  }
}
