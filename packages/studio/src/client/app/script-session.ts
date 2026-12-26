import { undo } from "@codemirror/commands";
import type { EditorState } from "@codemirror/state";
import type { CommandSpec } from "@liminalia/lang";
import type { FileText } from "../../protocol.ts";
import { ApiError } from "../api.ts";
import { setSweep, setTrack, sweepField, trackField, type ScriptContext } from "../editor/context.ts";
import { ScriptEditor, type EditorCallbacks } from "../editor/editor.ts";
import { widgetDom } from "../editor/widget-dom.ts";
import { errorText } from "../errors.ts";
import { S } from "../strings.ts";
import { FileSync, type SaveStatus } from "../sync.ts";
import { UnsavedBackups } from "../unsaved-backup.ts";
import type { EditorActionsHost } from "../editor-actions.ts";
import type { StudioStore } from "./store.ts";
import type { StudioTools } from "./tools.ts";
import type { Dispatch } from "./actions.ts";
import { herePlace } from "./nav-actions.ts";
import { addTab } from "../file-tabs.tsx";
import { closeSplit } from "./split-actions.ts";

/** ScriptSession が参照するツール群と dispatch インターフェース。 */
export type ScriptTools = Pick<StudioTools, "api" | "look" | "paint" | "notify" | "layout" | "views" | "mobile" | "marks" | "popovers" | "split" | "plugins" | "check" | "here" | "screens" | "env"> & { dispatch: Dispatch };

/** カーソル移動や選択変更をプロジェクトプラグイン（ctx.script.onChange）へ通知するまでのデバウンス時間（ms）。 */
const SCRIPT_NOTIFY_DELAY = 120;

/** 一度開いたファイルの EditorState と同期基準情報のキャッシュ（ファイル切り替え後も Undo 履歴を保持するため）。 */
interface Cached {
  state: EditorState;
  base: FileText;
}

/** 再開用データは here.opened がハッシュ照合後に再設定する。Undo 用の状態からは外し、
 * 使われなくなった章のスイープを専用キャッシュより長く保持しない。 */
function stateForCache(state: EditorState): EditorState {
  if (!state.field(sweepField, false) && !state.field(trackField, false)) return state;
  return state.update({ effects: [setSweep.of(null), setTrack.of(null)] }).state;
}

/**
 * シナリオ編集セッション管理クラス。CodeMirror（ScriptEditor）と自動保存（FileSync）を統合し、ファイル切り替え・未保存フラッシュ・ローカルバックアップ・離脱前確認を担う。
 * - トランザクションごとに store.file.doc を更新し、store.file.script はカーソル移動（file/cursor）および読み取り専用解除（unlock）時のみ更新する。
 * - 手続き型の境界層として必要に応じて paint で同期描画を行い、Action の usecase からは open のみを呼び出す。
 */
export class ScriptSession {
  /** CodeMirror エディタインスタンス（createEditor 実行前は undefined）。 */
  editor: ScriptEditor | undefined;
  /** 現在開いているファイルのサーバー同期・自動保存ハンドラ（未オープン時は null）。 */
  sync: FileSync | null = null;
  /** オープン履歴のあるファイルの EditorState キャッシュ（Undo 履歴を保持、LRU 管理）。 */
  readonly cache = new Map<string, Cached>();
  /** エディタ補完・解析用のプロジェクトコンテキスト。 */
  ctx!: ScriptContext;
  /** 保存失敗時や離脱時のローカルバックアップ管理（プロジェクト読み込み後に初期化）。 */
  unsaved = new UnsavedBackups("");
  /** beforeunload で離脱確認を発火させた直後フラグ（続けて pagehide に至った場合は「保存せず離脱」と判断する）。 */
  leaving = false;
  status: SaveStatus = "saved";
  /** 直近で通知バーに表示した保存エラー理由（同一エラーの連続通知を抑止するため）。 */
  private saveTrouble: string | null = null;
  /** ctx.script.onChange で登録されたプラグインリスナー集合とデバウンス用タイマー。 */
  private readonly listeners = new Set<() => void>();
  private listenTimer: ReturnType<typeof setTimeout> | null = null;
  /** 並行して呼ばれた古い open() をキャンセルするための世代カウンタ。 */
  private openSeq = 0;

  constructor(
    private readonly store: StudioStore,
    private readonly tools: ScriptTools,
  ) {}

  /** 現在開いているファイルパス（未オープン時は null）。 */
  get file(): string | null {
    return this.store.file.peekName();
  }

  private get editorNow(): ScriptEditor {
    return this.editor!;
  }

  /** プロジェクト読み込み完了時にバックアップ領域と初期エディタコンテキストを準備する。 */
  begin(projectId: string): void {
    this.unsaved = new UnsavedBackups(projectId, undefined, this.tools.env.mobile?.draftScope);
    this.ctx = this.makeContext("");
  }

  /** 指定コンテナ要素に CodeMirror エディタを生成し、トランザクションごとに store.file.doc を更新するよう配線する。 */
  createEditor(parent: HTMLElement, callbacks: Omit<EditorCallbacks, "onUpdate">): ScriptEditor {
    const file = this.store.file;
    this.editor = new ScriptEditor(parent, { ...callbacks, onUpdate: (state) => file.setDoc(state) });
    return this.editor;
  }

  makeContext(file: string): ScriptContext {
    const project = this.store.project.peek()!;
    const specs = new Map<string, CommandSpec>(project.commands.map((s) => [s.name, s]));
    return {
      file,
      speakers: [...project.speakers].sort((a, b) => b.length - a.length),
      ...(project.language ? { language: project.language } : {}),
      specs,
      ...(project.macros ? { macros: project.macros } : {}),
      cast: project.cast,
      files: project.files,
      assets: project.assets,
      assetUrl: this.tools.look.assetUrl,
      ...(project.allowScript ? { allowScript: true } : {}),
      // 補完候補先頭の顔アイコン DOM を生成する（CodeMirror が Solid Owner 外で呼ぶため widgetDom でラップする）
      face: (who, appearance, variant) => widgetDom(() => this.tools.look.face(who, "face-20 cm-face", appearance, variant)),
      ...(project.punctuation !== undefined ? { punctuation: project.punctuation } : {}),
      ...(project.severity !== undefined ? { severity: project.severity } : {}),
      ...(project.languages?.[0] ? { sourceLanguage: project.languages[0] } : {}),
      // 現在の文脈に合う素材候補をプラグインの suggestAssets フックへ問い合わせる
      suggestAssets: (request) => this.tools.plugins.suggestAssets(request),
    };
  }

  /** プロジェクト情報更新時にエディタコンテキストを再構築して反映する。 */
  contextChanged(): void {
    this.ctx = this.makeContext(this.file ?? "");
    this.editorNow.setContext(this.ctx);
  }

  /** 全ファイル置換・シーンリネーム用の EditorActionsHost を構築する（コメント再読み込みと Undo 記録フックは呼び出し元から受け取る）。 */
  actions(more: Pick<EditorActionsHost, "loadReviews" | "recordUndo" | "undoOp">): EditorActionsHost {
    const tools = this.tools;
    return {
      api: tools.api,
      project: () => this.store.project.peek()!,
      file: () => this.file,
      sync: () => this.sync,
      editor: () => this.editorNow,
      splitEditor: (file) => tools.split?.file === file ? tools.split.activeEditor : null,
      locked: (file) => this.locked(file),
      flush: () => this.flush(),
      open: (file, line) => void this.open(file, line),
      openFile: (file, line) => this.open(file, line),
      notify: (text, action) => tools.notify(text, action),
      guarded: (run) => this.guarded(run),
      dispatch: (action) => tools.dispatch(action),
      ...more,
    };
  }

  /** ファイル操作を実行し、例外発生時は通知バーにエラーメッセージを表示するラッパー。 */
  async guarded(run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (e) {
      this.tools.notify(S.files.failed(errorText(e)));
    }
  }

  /** 指定ファイルが読み取り専用か判定する（インポート管理下のプロジェクトでロック解除されていないファイルは true）。 */
  locked(file: string): boolean {
    return this.store.project.peek()!.importManaged && !this.store.project.isUnlocked(file);
  }

  /**
   * 指定ファイルを開く（line 指定時は該当行へ移動）。開いているファイルの未保存変更を先にフラッシュし、保存失敗時は切り替えを中止する。
   * focus が false の場合（プレビュー追従時など）はエディタへフォーカスを移さず、stay が true の場合（全体リロード時）は現在の表示サーフェスを維持する。
   * ファイルの読み込みに失敗した場合は Promise を reject する。
   */
  async open(file: string, line?: number, focus = true, stay = false): Promise<void> {
    const seq = ++this.openSeq;
    const editor = this.editorNow;
    // ナビゲーション履歴には切り替え前の位置を 1 件だけ記録する（フォーカス移動を伴わない追従や全体リロード時は記録しない）
    const tools = this.tools;
    const from = herePlace(this.store, { script: this, views: tools.views });
    // stay 指定なしの場合は履歴記録を抑止しつつ編集画面へ切り替える
    if (!stay) this.store.nav.hold(() => tools.layout.setSurface("desk"));
    if (focus && !stay) tools.mobile?.opened();
    // タッチ端末ではファイルを開いただけでエディタへフォーカスしない（キーボードが開いて下部バーやプレビューが隠れるのを防ぐ）
    const typeHere = focus && !tools.env.touch;
    if (file === this.file) {
      if (from.surface !== "desk" && focus) void tools.dispatch({ type: "nav/remember", place: from });
      if (line !== undefined) editor.gotoLine(line, typeHere, from.surface !== "desk" || !focus);
      return;
    }
    // 対象ファイルが分割エディタ側で開かれている場合は、二重オープンを防ぐため先に分割エディタを閉じる
    // （分割エディタ側の未保存変更がフラッシュできず閉じられなかった場合はオープンを中止する）
    if (tools.split?.file === file && !(await closeSplit(this.store, { split: tools.split, notify: tools.notify, script: this }, tools.dispatch))) return;
    if (seq !== this.openSeq) return;
    if (this.sync) {
      const prevSync = this.sync;
      if (prevSync.blocked) return;
      try {
        await prevSync.flush();
      } catch {
        // 現在ファイルの未保存変更が書き込めなかった場合は切り替えを中止して元のファイルに留まる
        if (prevSync.unsaved) return;
      }
      if (seq !== this.openSeq) return;
    }
    const disk = await this.tools.api.file(file);
    if (seq !== this.openSeq) return;
    if (this.sync) {
      const prevSync = this.sync;
      if (prevSync.blocked) return;
      if (prevSync.unsaved) {
        try {
          await prevSync.flush();
        } catch {
          // 非同期取得待機中に追加編集が発生しフラッシュに失敗した場合も切り替えを中止する
          if (prevSync.unsaved) return;
        }
        if (seq !== this.openSeq) return;
      }
      if (this.sync === prevSync) {
        // キャッシュ件数を上限（20 ファイル）以内に保ちメモリ肥大化を防ぐ
        this.cache.delete(prevSync.file);
        this.cache.set(prevSync.file, { state: stateForCache(editor.state), base: prevSync.base });
        while (this.cache.size > 20) this.cache.delete(this.cache.keys().next().value!);
        prevSync.dispose();
        this.sync = null;
      }
    }
    // 別ファイルへ切り替わるためコマンド編集フォームを閉じる
    void tools.dispatch({ type: "inspector/close" });
    this.ctx = this.makeContext(file);
    const cached = this.cache.get(file);
    const prev = this.file;
    const f = this.store.file;
    f.setName(file);
    f.setDiagnostics(0, []);
    f.setChars({ text: "", details: [] });
    // ヘッダーのステータスポップオーバーを閉じてファイルタブを更新する
    tools.popovers.problems.close();
    tools.popovers.chars.close();
    void tools.dispatch({ type: "file/tabs", tabs: addTab(f.peekTabs(), file, prev) });
    // ファイルタブ反映後・エディタ状態セット前に同期描画し、シーン一覧の対象ファイルを先に切り替える（初期部分描画の最適化を維持するため）
    // タブ反映とエディタ状態切り替えの境界で同期 flush する
    this.tools.paint();
    const fold = this.store.shell.peek().fold;
    if (cached) {
      editor.setState(cached.state);
      editor.setContext(this.ctx);
      if (cached.base.hash !== disk.hash) editor.applyExternal(disk.text);
      // キャッシュ復帰時も、離れている間に目次操作や外部変更で更新された可能性のあるブックマーク位置を最新テキストに再適用する
      editor.setBookmarks(tools.marks.bookmarkLinesFor(file, editor.text()));
    } else {
      editor.setState(editor.createState(disk.text, this.ctx, fold));
      // 新規オープン時は保存済みブレークポイントとブックマークを現在のテキストへ配置する
      editor.setBreakpoints(tools.marks.placeFileBreakpoints(file, disk.text));
      editor.setBookmarks(tools.marks.bookmarkLinesFor(file, disk.text));
    }
    editor.setFold(fold);
    this.sync = this.makeSync(disk);
    const locked = this.locked(file);
    editor.setReadOnly(locked);
    this.setStatus(locked ? "readonly" : "saved");
    if (!locked) this.restoreUnsaved(file, disk);
    // オープン完了後、最新の構文チェック結果から波線と問題件数をエディタへ適用する
    tools.check.applyToEditors();
    // 現在地スイープ、演出持続トラック、到達ルート、フィルムストリップを初期化する（app/here-actions.ts）
    tools.here.opened(file, disk);
    if (line !== undefined) editor.gotoLine(line, typeHere, true);
    else if (typeHere) editor.view.focus();
    if (focus && (from.surface !== "desk" || from.file)) void tools.dispatch({ type: "nav/remember", place: from });
    void tools.dispatch({ type: "reviews/apply", reanchor: false });
    // AI テストプレイ反応マーカー表示中であれば、このファイルに対応するマーカーを再配置する
    tools.screens?.playtestMarks?.place();
    f.here.placed = null;
    void tools.dispatch({ type: "file/cursor", line: editor.cursorLine() });
  }

  private makeSync(disk: FileText): FileSync {
    const editor = this.editorNow;
    const sync: FileSync = new FileSync(this.tools.api, disk, {
      text: () => (this.sync === sync ? editor.text() : sync.base.text),
      apply: (text) => {
        if (this.sync !== sync) return;
        // Studio 自身の一括置換や改名はファイル変更イベントを経由しないため、ここでも古い原稿の再生位置を破棄する
        this.store.stage.driven = null;
        this.store.stage.sourceChanged();
        editor.applyExternal(text);
      },
      lock: (locked) => {
        if (this.sync === sync) editor.setReadOnly(locked || this.locked(sync.file));
      },
      status: (s) => {
        if (this.sync === sync) this.setStatus(s);
      },
      saved: (file, diagnostics, check) => {
        if (this.sync !== sync) return;
        editor.setSavedDiagnostics(diagnostics);
        void this.tools.dispatch({ type: "file/saved", file, ...(check ? { check } : {}) });
      },
      resolve: (result) => (this.sync === sync ? this.store.overlays.merge.resolve(`${sync.file}.lim`, result) : Promise.resolve([])),
      busy: () => this.sync === sync && editor.busy,
      backupBeforeWrite: !!this.tools.env.mobile?.draftScope,
      backup: (text, baseHash) => this.backup(sync.file, text, baseHash),
      failure: (e) => {
        if (this.sync === sync) this.saveFailed(e);
      },
    });
    return sync;
  }

  /** 未保存テキストをローカルバックアップに保存する（null 指定時は削除。分割エディタとも共用し、beforeunload 後は離脱フラグも付与）。 */
  backup(file: string, text: string | null, baseHash: string): void {
    if (text === null) this.unsaved.clear(file);
    else this.unsaved.save(file, text, baseHash, this.leaving);
  }

  /** エディタ変更イベントのプラグイン用リスナーを登録する（戻り値は購読解除関数）。 */
  listen(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** カーソル・選択範囲・対象ファイルの変更通知をデバウンスしてプラグインリスナーへ配信する。 */
  changedSoon(): void {
    if (this.listeners.size === 0) return;
    if (this.listenTimer) clearTimeout(this.listenTimer);
    this.listenTimer = setTimeout(() => {
      this.listenTimer = null;
      for (const l of this.listeners) {
        try {
          l();
        } catch (e) {
          this.tools.notify(e instanceof Error ? e.message : String(e));
        }
      }
    }, SCRIPT_NOTIFY_DELAY);
  }

  /** ドキュメント編集を通知して自動保存をスケジュールする。 */
  edited(): void {
    this.sync?.edited();
  }

  /** インポート管理下の現在ファイルの読み取り専用を解除して編集可能にする。 */
  unlock(): void {
    const file = this.file;
    if (!file) return;
    const editor = this.editorNow;
    void this.tools.dispatch({ type: "project/unlock", file });
    editor.setReadOnly(false);
    // 読み取り専用状態の変化を購読側へ伝えるため store.file.script を更新する
    this.store.file.setScript(editor.state);
    this.setStatus("saved");
  }

  setStatus(status: SaveStatus): void {
    this.status = status;
    this.store.file.setSave(status);
  }

  /**
   * 保存結果に応じてエラー表示を更新する（e が null なら保存成功）。
   * 開発サーバーへの接続断では上部警告バナーに対処方法を表示し、4xx / 5xx エラーでは通知バーに理由を一度だけ表示する（未保存内容は unsaved-backup.ts に保持される）。
   */
  saveFailed(e: unknown): void {
    const banner = (on: boolean) =>
      this.store.shell.write((s) => {
        s.saveBanner = on;
      });
    if (e === null) {
      this.saveTrouble = null;
      banner(false);
      return;
    }
    if (!(e instanceof ApiError)) {
      banner(true);
      return;
    }
    banner(false);
    const text = errorText(e);
    if (text === this.saveTrouble) return;
    this.saveTrouble = text;
    this.tools.notify(S.saveTrouble.refused(text));
  }

  /**
   * 前回保存できなかったローカルバックアップが存在すれば復元する。
   * ディスク上の内容が当時と同一なら自動復元して Undo ボタンを添え、外部で更新されていた場合は通知バーのボタンから選択復元できるようにする。
   */
  private restoreUnsaved(file: string, disk: FileText): void {
    const kept = this.unsaved.load(file);
    if (!kept) return;
    if (kept.text === disk.text) {
      this.unsaved.clear(file);
      return;
    }
    const editor = this.editorNow;
    // フォルダ版は再度の保存失敗や画面終了に備え、保存が確定するまで入口にも控えを残す。
    const keep = !!this.tools.env.mobile?.draftScope;
    // 離脱確認ダイアログの後のバックアップは自動復元しない。
    if (kept.left) {
      if (!keep) this.unsaved.clear(file);
      this.tools.notify(S.saveTrouble.restoreLeft(file), {
        label: S.saveTrouble.restoreRun,
        run: () => {
          if (this.file === file && !editor.state.readOnly) editor.replaceLines(kept.text, editor.cursorLine());
        },
      });
      return;
    }
    const apply = () => {
      if (this.file !== file || editor.state.readOnly) return;
      editor.replaceLines(kept.text, editor.cursorLine());
      // 復元したテキストは未保存状態としてエディタに入るため既存のバックアップはクリアする（Undo された場合に次回再復元されないようにする）
      if (!keep) this.unsaved.clear(file);
    };
    if (kept.baseHash === disk.hash) {
      apply();
      this.tools.notify(S.saveTrouble.restored(file), { label: S.mobile.undo, run: () => void undo(editor.view) });
    } else this.tools.notify(S.saveTrouble.restoreChanged(file), { label: S.saveTrouble.restoreRun, run: apply });
  }

  /** メインエディタの未保存変更を即時保存する（競合マージ未解決時は S.flushRejected、保存失敗時は通知を出して S.save.error で reject する）。 */
  flushScript(): Promise<void> {
    const sync = this.sync;
    if (!sync) return Promise.resolve();
    if (sync.blocked) return Promise.reject(S.flushRejected);
    return sync.flush().catch((e: unknown) => {
      if (sync.blocked || (e instanceof Error && e.message === "conflict")) throw S.flushRejected;
      this.tools.notify(S.save.error);
      throw S.save.error;
    });
  }

  /** 全領域の未保存変更を順番に即時保存する（メインエディタ → 分割エディタ → 組み込み画面 → プラグイン画面 → プラグインペイン。失敗時は理由文字列で reject）。 */
  async flush(): Promise<void> {
    await this.flushScript();
    const tools = this.tools;
    // 分割エディタの未保存変更をフラッシュする
    await tools.split?.flush();
    // 各機能タブ画面およびプラグイン画面・ペインの未保存変更をフラッシュする
    await tools.views.flush();
    await tools.plugins.views.flush();
    await tools.plugins.panes.flush();
    await tools.env.mobile?.flushFolder?.();
    // 保存中にも入力できる。先に保存したペインへの追記があれば、旧稿で検証・配布しない。
    if (this.sync?.unsaved || tools.split?.unsaved) {
      tools.notify(S.save.error);
      throw S.save.error;
    }
  }

  /**
   * ⌘S・テストプレイ・全ルートテスト・参照検索・エクスポート前に未保存変更をフラッシュする。
   * 失敗時はエラー理由を通知し、呼び出し側で後続処理を中止する（メインエディタの保存エラーは flushScript 側で通知済みのため重複表示しない）。
   */
  async flushOrTell(): Promise<boolean> {
    try {
      await this.flush();
      return true;
    } catch (why) {
      if (why !== S.save.error) this.tools.notify(errorText(why));
      return false;
    }
  }

  /** 保存を行わずに現在ファイルの同期セッションを閉じる（リネームや削除の前に保存完了したうえで呼ぶ）。 */
  closeFile(): void {
    if (this.sync) {
      this.sync.dispose();
      this.sync = null;
    }
    if (this.file) this.cache.delete(this.file);
    this.store.file.setName(null);
  }

  /** 指定ファイルのエディタキャッシュと未保存バックアップを破棄する（リネーム・ごみ箱移動時）。 */
  forget(file: string): void {
    this.cache.delete(file);
  }

  /** プロジェクト全体リロード前の準備として、現在ファイルのみ Undo 履歴をキャッシュに残して閉じ、他ファイルのキャッシュは破棄する。 */
  release(): void {
    const file = this.file;
    for (const k of [...this.cache.keys()]) if (k !== file) this.cache.delete(k);
    if (this.sync && file) {
      this.cache.set(file, { state: stateForCache(this.editorNow.state), base: this.sync.base });
      this.sync.dispose();
      this.sync = null;
    }
    this.store.file.setName(null);
  }

  /**
   * beforeunload 時の同期判定。未保存変更が無ければ（またはデスクトップシェルへの遷移要求中 asking なら）false を返す。
   * 未保存変更がある場合は離脱フラグを立ててローカルバックアップへ退避し、true を返して呼び出し元に離脱抑止と保存開始を行わせる。
   */
  beforeUnload(asking: boolean, otherUnsaved: boolean): boolean {
    this.leaving = false;
    if (asking || (!this.sync?.unsaved && !otherUnsaved)) return false;
    // 以後のバックアップには「離脱確認ダイアログ表示後」のフラグ（left）を付与する。
    // そのまま再起動・再訪した場合はユーザーが「保存せず離れる」を選択したとみなし、意図しない自動上書き復元を防ぐ。
    // ダイアログでキャンセルして編集を続けた場合は次のキー・ポインタ入力時にフラグを解除する
    this.leaving = true;
    // クラッシュや強制終了でも次回起動時に復元できるよう現在の未保存内容をバックアップへ書き込む
    if (this.sync?.dirty) this.unsaved.save(this.sync.file, this.editorNow.text(), this.sync.base.hash, true);
    return true;
  }

  /** 離脱確認後に実際にページがアンロードされた（pagehide）場合、ユーザーが破棄を選択したとみなしてバックアップも削除する。 */
  pageHidden(persisted: boolean, other: string | null | undefined): void {
    // フォルダ版の未保存分は、入口から手で回収できるように残す。
    if (persisted || !this.leaving || this.tools.env.mobile?.keepDraftOnLeave) return;
    for (const file of [this.sync?.file, other]) if (file) this.unsaved.clear(file);
  }
}
