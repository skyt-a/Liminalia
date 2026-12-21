import { openSearchPanel } from "@codemirror/search";
import type { EditorState } from "@codemirror/state";
import type { KeyBinding } from "@codemirror/view";
import type { Diagnostic } from "@liminalia/lang";
import type { CheckResult, FileText, ProjectInfo, Sweep } from "../protocol.ts";
import { createEffect, createSignal, flush as flushSolid, type Accessor } from "solid-js";
import type { Api } from "./api.ts";
import type { ScriptContext } from "./editor/context.ts";
import { ScriptEditor } from "./editor/editor.ts";
import type { ReviewMark } from "./editor/reviews.tsx";
import type { MergeResult, Resolution } from "./model/merge3.ts";
import { S } from "./strings.ts";
import { FileSync, type SaveStatus } from "./sync.ts";
import { middleTruncated } from "./dom.ts";
import { Icon } from "./ui/icon.tsx";

/**
 * 分割エディタペイン: メインシナリオの右側にもう 1 つのシナリオファイルをコード表示で並べて編集するペイン。
 * - 開いている間のみ CodeMirror インスタンスと専用の FileSync（自動保存・外部変更マージ）を保持する。メイン側と同一ファイルは同時に開かない。
 * - ブックマーク・ブレークポイント・レビューコメントマーカーの付け外しや編集に伴う行追従に対応する。
 * - このペインにフォーカスがある間は、プレビューとコメント欄がこちらのカーソル行に追従する（host.cursor）。
 * - 行番号ガターの右クリックから、その行からのテストプレイ・コメント追加・ブレークポイント・ブックマーク操作を行える。
 */
export interface SplitHost {
  api: Api;
  /** プロジェクト情報（store の project スライス。更新時は開いているファイルの補完・検証コンテキストを再構築する）。 */
  project: Accessor<ProjectInfo>;
  context(file: string): ScriptContext;
  /** 指定ファイルが読み取り専用か判定する（インポート構成プロジェクトで編集対象外のファイルなど）。 */
  readOnly(file: string): boolean;
  fold(): boolean;
  resolve(file: string, result: MergeResult): Promise<Resolution[]>;
  /** ファイル保存完了時の通知（保存 API が全体チェック結果を含む場合は check も渡す）。 */
  saved(file: FileText, diagnostics: Diagnostic[], check?: CheckResult): void;
  /** 未保存変更のローカルバックアップを更新する（../sync.ts の SyncHost.backup と同等）。 */
  backupBeforeWrite?: boolean;
  backup?(file: string, text: string | null, baseHash: string): void;
  /** 保存エラー発生・解消時の通知（成功時は null）。 */
  failure?(error: unknown): void;
  /** メインエディタと分割ペインのファイルを入れ替える操作、および分割ペインを閉じる操作。 */
  swap(): void;
  close(): void;
  /** 開くファイルに対応するブックマーク行番号一覧を現在のテキスト内容に合わせて解決する。 */
  bookmarks(file: string, text: string): number[];
  /** ブックマークのトグルや行編集による位置移動を通知する。 */
  bookmarksChanged(file: string, state: EditorState, lines: number[]): void;
  /** 開くファイルに対応するブレークポイント行番号一覧を現在のテキスト内容に合わせて解決する。 */
  breakpoints(file: string, text: string): number[];
  /** ブレークポイントのトグルや行編集による位置移動を通知する。 */
  breakpointsChanged(file: string, state: EditorState, lines: number[]): void;
  /** ファイルオープン時にレビューコメントマーカーの再配置をホストへ要求する（ホスト側が setReviewMarks を呼ぶ）。 */
  reviewsWanted(file: string): void;
  /** コメントマーカー押下時に該当行のレビュースレッドを右ペインで開く。 */
  openReview(file: string, line: number): void;
  /** 指定行範囲に対する新規レビューコメント入力を開始する。 */
  composeReview(file: string, from: number, to: number): void;
  /** カーソル行またはフォーカス状態の変化を通知し、プレビュー表示行を更新する。 */
  cursor(file: string, line: number, focused: boolean): void;
  /** 指定行からテストプレイを開始する。 */
  playFrom(file: string, line: number): void;
  /** 行番号ガター右クリック時のコンテキストメニューを表示する。 */
  lineMenu(file: string, line: number, x: number, y: number): void;
  /** アプリ共通のキーボードショートカット定義。 */
  keys: readonly KeyBinding[];
}

/*
 * SplitPaneSection コンポーネント（分割表示ペインの外枠 section.split-pane）:
 *   open / name / status Accessor とヘッダー操作（swap / close）、CodeMirror マウント先 editorRef、ガター右クリック gutterMenu を受け取る。
 *   ScriptEditor と FileSync のライフサイクルは SplitPane クラスが管理し、ワークスペース（app/desk.tsx）が SplitPaneSection を配置する。
 */

/** SplitPaneSection コンポーネントへ渡すバインディングプロパティ群。 */
export interface SplitPaneParts {
  open: Accessor<boolean>;
  name: Accessor<string>;
  status: Accessor<SaveStatus | null>;
  swap(): void;
  close(): void;
  editorRef(el: HTMLElement): void;
  gutterMenu(e: MouseEvent): void;
}

/**
 * 分割表示ペインのコントローラ（ScriptEditor と FileSync のライフサイクルを管理する）。
 * ペインの DOM シェルはワークスペース側が SplitPaneSection で描画する。
 */
export class SplitPane {
  /** ワークスペース側の SplitPaneSection コンポーネントに渡すプロパティ群。 */
  readonly section: SplitPaneParts;
  /** ペインヘッダーに表示するファイル名と保存ステータス（未オープン時は空）。 */
  private readonly head = createSignal<{ name: string; status: SaveStatus | null }>({ name: "", status: null }, { ownedWrite: true });
  /** ペインが開いているか（非表示制御用 Signal。同期参照用に opened フラグも併用する）。 */
  private readonly shown = createSignal(false, { ownedWrite: true });
  private opened = false;
  private editorHost!: HTMLElement;
  private editorInstance: ScriptEditor | null = null;
  private sync: FileSync | null = null;

  constructor(private readonly host: SplitHost) {
    const [head] = this.head;
    const [shown] = this.shown;
    this.section = {
      open: shown,
      name: () => head().name,
      status: () => head().status,
      swap: () => host.swap(),
      close: () => host.close(),
      editorRef: (el) => (this.editorHost = el),
      gutterMenu: (e) => this.gutterMenu(e),
    };
    // プロジェクト情報（話者・コマンド・アセット一覧）が更新されたら、開いているファイルの言語コンテキストを再設定する。
    // コンテキスト更新のみの dispatch では onEdit / onCursor コールバックを発火させない
    createEffect(
      () => host.project(),
      () => {
        if (this.sync) this.editor.setContext(host.context(this.sync.file));
      },
      { defer: true },
    );
  }

  /** 行番号ガターの右クリックから該当行のコンテキストメニューを開く。 */
  private gutterMenu(e: MouseEvent): void {
    const file = this.file;
    const view = this.editorInstance?.view;
    if (!file || !view || !(e.target as HTMLElement | null)?.closest?.(".cm-gutters")) return;
    const pos = view.posAtCoords({ x: view.contentDOM.getBoundingClientRect().left + 1, y: e.clientY });
    if (pos === null) return;
    e.preventDefault();
    this.host.lineMenu(file, view.state.doc.lineAt(pos).number, e.clientX, e.clientY);
  }

  /** ScriptEditor インスタンスを遅延生成する（ペインを閉じている間は 2 つ目のエディタを生成しない）。 */
  private get editor(): ScriptEditor {
    this.editorInstance ??= new ScriptEditor(this.editorHost, {
      onEdit: () => this.sync?.edited(),
      onCursor: (line) => {
        const file = this.sync?.file;
        if (file && this.opened) this.host.cursor(file, line, this.focused);
      },
      onDiagnostics: () => {},
      onCard: () => {},
      onBreakpoints: (lines) => {
        const file = this.sync?.file;
        if (file) this.host.breakpointsChanged(file, this.editor.state, lines);
      },
      onBookmarks: (lines) => {
        const file = this.sync?.file;
        if (file) this.host.bookmarksChanged(file, this.editor.state, lines);
      },
      onReview: (line) => {
        const file = this.sync?.file;
        if (file) this.host.openReview(file, line);
      },
      keys: [
        ...this.host.keys,
        {
          key: "Mod-Alt-m",
          run: () => {
            const file = this.sync?.file;
            if (!file) return false;
            const { from, to } = this.selectedLines();
            this.host.composeReview(file, from, to);
            return true;
          },
        },
      ],
    });
    return this.editorInstance;
  }

  /** 現在開いているファイル名（閉じている場合は null）。 */
  get file(): string | null {
    return this.opened ? (this.sync?.file ?? null) : null;
  }

  /** 未保存・保存中・保存失敗・競合中の変更が存在するか。 */
  get unsaved(): boolean {
    return this.sync?.unsaved ?? false;
  }

  /** 分割ペイン側エディタの検索パネル（⌘F）を開く。ファイルを開いていなければ false を返す。 */
  openSearch(): boolean {
    const view = this.file ? this.editorInstance?.view : null;
    if (!view) return false;
    view.focus();
    return openSearchPanel(view);
  }

  /** 分割ペインのエディタがフォーカスを持っているか。 */
  get focused(): boolean {
    return !!this.editorInstance?.view.hasFocus;
  }

  /** 一括編集の取り消しでもこのペインの履歴を使う。 */
  get activeEditor(): ScriptEditor | null {
    return this.file ? this.editorInstance : null;
  }

  get state(): EditorState | null {
    return this.file && this.editorInstance ? this.editorInstance.state : null;
  }

  /** ディスク上で保存済みとみなしているベーステキスト（到達状態の行番号解決の基準となる）。 */
  get base(): FileText | null {
    return this.file ? (this.sync?.base ?? null) : null;
  }

  /** 現在のカーソル行番号を返す（左右ペイン入れ替え時の位置引き継ぎ用）。 */
  cursorLine(): number {
    return this.editor.cursorLine();
  }

  /** 現在の選択行範囲を返す（未選択時はカーソル行。選択末尾が行頭にある場合はその行を含めない）。 */
  selectedLines(): { from: number; to: number } {
    const state = this.editor.state;
    const sel = state.selection.main;
    const from = state.doc.lineAt(sel.from).number;
    if (sel.empty) return { from, to: from };
    const end = state.doc.lineAt(sel.to);
    return { from, to: Math.max(from, sel.to === end.from && end.number > from ? end.number - 1 : end.number) };
  }

  /** プロジェクト全体チェックの診断結果を波線表示へ反映する（未保存の変更がある間はスキップし、次回保存時に反映する）。 */
  applyCheck(diagnostics: readonly Diagnostic[]): void {
    const sync = this.sync;
    if (!this.file || !sync || this.editor.text() !== sync.base.text) return;
    const file = this.file;
    this.editor.setSavedDiagnostics(diagnostics.filter((d) => d.file === file));
  }

  /** 指定ファイルを分割ペインで開く（既に開いているファイルの未保存分を先にフラッシュし、失敗時は中断する）。 */
  async open(file: string, line?: number): Promise<void> {
    await this.flush();
    this.dispose();
    const disk = await this.host.api.file(file);
    const ctx = this.host.context(file);
    this.editor.setState(this.editor.createState(disk.text, ctx, this.host.fold()));
    const sync: FileSync = new FileSync(this.host.api, disk, {
      text: () => this.editor.text(),
      apply: (text) => this.editor.applyExternal(text),
      lock: (locked) => this.editor.setReadOnly(locked || this.host.readOnly(file)),
      status: (s) => this.setStatus(s),
      saved: (f, diagnostics, check) => {
        this.editor.setSavedDiagnostics(diagnostics);
        this.host.saved(f, diagnostics, check);
      },
      resolve: (result) => this.host.resolve(file, result),
      busy: () => this.editor.busy,
      backupBeforeWrite: !!this.host.backupBeforeWrite,
      backup: (text, baseHash) => this.host.backup?.(file, text, baseHash),
      failure: (e) => this.host.failure?.(e),
    });
    this.sync = sync;
    const locked = this.host.readOnly(file);
    this.editor.setReadOnly(locked);
    this.head[1]({ name: `${file}.lim`, status: locked ? "readonly" : "saved" });
    this.opened = true;
    this.shown[1](true);
    // ペインの表示状態を DOM へフラッシュしてから CodeMirror にレイアウト再計測を要求する
    flushSolid();
    this.editor.view.requestMeasure();
    this.editor.setBreakpoints(this.host.breakpoints(file, disk.text));
    this.editor.setBookmarks(this.host.bookmarks(file, disk.text));
    this.host.reviewsWanted(file);
    if (line !== undefined) this.editor.gotoLine(line, false);
  }

  /** 指定行のブックマークをトグルする。 */
  toggleBookmark(line: number): void {
    if (this.file) this.editor.toggleBookmark(line);
  }

  /** 指定行のブレークポイントをトグルする。 */
  toggleBreakpoint(line: number): void {
    if (this.file) this.editor.toggleBreakpoint(line);
  }

  /** 開いているファイルのブレークポイント行一覧を再設定する。 */
  setBreakpoints(lines: readonly number[]): void {
    if (this.file) this.editor.setBreakpoints(lines);
  }

  /** 開いているファイルのレビューコメントマーカーを再設定する。 */
  setReviewMarks(marks: readonly ReviewMark[]): void {
    if (this.file) this.editor.setReviewMarks(marks);
  }

  /** 到達状態（Sweep）をエディタへ反映する（行番号は savedText 基準）。 */
  setSweep(sweep: Sweep | null, savedText: string, window?: { from: number; to: number }): void {
    if (this.file) this.editor.setSweep(sweep, savedText, window);
  }

  /** 指定行へカーソルを移動する。 */
  gotoLine(line: number, focus = true): void {
    if (this.file) this.editor.gotoLine(line, focus);
  }

  /** ペイン幅変更時に CodeMirror のレイアウトを再計測する。 */
  measure(): void {
    this.editorInstance?.view.requestMeasure();
  }

  /** 保留中の未保存変更を即座に書き込む。 */
  async flush(): Promise<void> {
    const sync = this.sync;
    if (!sync) return;
    if (sync.blocked) throw S.flushRejected;
    await sync.flush();
  }

  /** 未保存変更をフラッシュしてからペインを閉じる（保存失敗時は閉じずに reject する）。 */
  async close(): Promise<void> {
    await this.flush();
    this.dispose();
    this.opened = false;
    this.shown[1](false);
    // CodeMirror の DOM 要素をコンテナから破棄する
    this.editorInstance?.view.destroy();
    this.editorInstance = null;
  }

  /** 開発サーバーから外部ファイル変更通知を受け取った際に同期処理を実行する。 */
  async externalChange(file: string, hash: string): Promise<void> {
    if (this.sync && this.file === file) await this.sync.externalChange(hash);
  }

  private dispose(): void {
    this.sync?.dispose();
    this.sync = null;
  }

  /** FileSync からの保存ステータス更新を反映する（CodeMirror 更新トランザクション内からも呼ばれるため同期フラッシュは行わない）。 */
  private setStatus(status: SaveStatus): void {
    this.head[1]((h) => ({ ...h, status }));
  }
}

/** 分割表示ペインの外枠セクション（閉じている間は hidden にする）。 */
export function SplitPaneSection(props: {
  open: Accessor<boolean>;
  name: Accessor<string>;
  status: Accessor<SaveStatus | null>;
  swap(): void;
  close(): void;
  editorRef(el: HTMLElement): void;
  gutterMenu(e: MouseEvent): void;
}) {
  return (
    <section class="split-pane" hidden={!props.open()} aria-label={S.split.title}>
      <SplitPaneView name={props.name()} status={props.status()} swap={() => props.swap()} close={() => props.close()} editorRef={(el) => props.editorRef(el)} gutterMenu={(e) => props.gutterMenu(e)} />
    </section>
  );
}

/** 分割表示ペインの内部レイアウト（ヘッダーバーと CodeMirror マウント用コンテナ）。 */
export function SplitPaneView(props: { name: string; status: SaveStatus | null; swap(): void; close(): void; editorRef(el: HTMLElement): void; gutterMenu(e: MouseEvent): void }) {
  return (
    <>
      <div class="split-head">
        <span class="split-name mono" title={props.name || undefined}>
          {middleTruncated(props.name)}
        </span>
        <span class="split-status" data-status={props.status ?? undefined}>
          {props.status ? S.save[props.status] : ""}
        </span>
        <span class="spacer" />
        <button type="button" class="ghost icon-btn" title={S.split.swap} aria-label={S.split.swap} onClick={() => props.swap()}>
          <Icon name="split" />
        </button>
        <button type="button" class="ghost icon-btn" title={S.split.close} aria-label={S.split.close} onClick={() => props.close()}>
          <Icon name="close" />
        </button>
      </div>
      <div class="split-editor" ref={(el) => props.editorRef(el)} onContextMenu={(e) => props.gutterMenu(e)} />
    </>
  );
}
