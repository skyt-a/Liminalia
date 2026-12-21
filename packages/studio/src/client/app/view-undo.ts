import { redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { UNDO_JOURNAL_PREFIX, type PartFileName } from "../../protocol.ts";
import { CAST_PART, readCastPart, writeCastPart } from "../asset-import.ts";
import { EditUndo, type UndoOp, type UndoResult, type UndoStep } from "../edit-undo.ts";
import { errorText } from "../errors.ts";
import { S } from "../strings.ts";
import type { Dispatch } from "./actions.ts";
import type { StudioStore } from "./store.ts";
import type { StudioTools } from "./tools.ts";

/**
 * ⌘Z / ⇧⌘Z で画面単位の編集を Undo / Redo できる画面一覧（タイムライン・ボイス・素材・キャラクターなど。`edit-undo.ts`）。
 * 素材画面とキャラクター画面では、追加・リネーム・ごみ箱移動したファイル操作も開発サーバー側の履歴（`server/file-undo.ts`）を通じて巻き戻せる。
 */
export const VIEW_UNDO: ReadonlySet<string> = new Set(["timeline", "voices", "assets", "cast", "map", "game", "screens", "project", "variables"]);
/** Undo / Redo 実行後に再読み込みが必要な画面（各種設定画面、およびファイル一覧を持つ素材・キャラクター画面）。 */
const REFRESH_AFTER_UNDO: ReadonlySet<string> = new Set(["game", "screens", "project", "variables", "assets", "cast"]);
/** 設定ファイル（`liminalia.json` と翻訳ファイル）を編集する画面群。Undo 実行後に画面を再読み込みする。 */
const CONFIG_UNDO: ReadonlySet<string> = new Set(["game", "screens", "project", "variables"]);

/** 設定パートファイル（`@config` または `@lang/…`）かどうかを判定する。 */
const isPartFile = (file: string): file is PartFileName => file === "@config" || file.startsWith("@lang/");

/** ファイル移動・リネーム等の操作ジャーナル（`"@files/<id>"`）かどうかを判定する。 */
const isJournal = (file: string) => file.startsWith(UNDO_JOURNAL_PREFIX);

/** Undo 通知に表示する対象ファイル名（`"@config"` は `liminalia.json`、`"@lang/<言語>"` は翻訳ファイル名、それ以外はシナリオファイル名）。 */
function undoFileName(file: string): string {
  if (file === "@config") return "liminalia.json";
  if (file === CAST_PART) return "cast.json";
  if (file.startsWith("@lang/")) return `${file.slice("@lang/".length)}.json`;
  return `${file}.lim`;
}

/** テキスト入力欄にフォーカスがあるか（入力欄内での ⌘Z はネイティブの入力取り消しに委ねる。ショートカット対象要素も判定）。 */
export function typingInField(): boolean {
  const a = document.activeElement;
  if (a instanceof HTMLInputElement) return !["checkbox", "radio", "button", "range", "color", "file"].includes(a.type);
  return a instanceof HTMLTextAreaElement || (a instanceof HTMLElement && a.isContentEditable);
}

/** 画面単位の Undo / Redo Action（`actions.ts` の `Action` のうちこの領域の定義）。 */
export type UndoAction =
  /** 現在の画面で行った編集を Undo / Redo する（⌘Z / ⇧⌘Z）。適用後に保存して画面を再読み込みする。 */
  | { type: "undo/view"; dir: "undo" | "redo" }
  /** 記録済みの特定操作を指定して元に戻す（通知トーストの「元に戻す」用）。成否が必要な箇所では `tools.undo.undoEntry` を直接呼ぶ。 */
  | { type: "undo/entry"; surface: string; op: UndoOp };

/** `ViewUndo` が利用する依存サービス（`StudioTools` の一部と `dispatch`）。 */
export type ViewUndoTools = Pick<StudioTools, "api" | "notify" | "script"> & { dispatch: Dispatch; split?: StudioTools["split"] };

/** 組み立て層（`app/assemble.ts`）から `ViewUndo` へ渡すホストコールバック。 */
export interface ViewUndoHost {
  /** 各タブ画面の未保存変更をフラッシュする（保存失敗時はその画面のエラー理由で reject する）。 */
  flushViews(): Promise<void>;
  /** プロジェクトを再読み込みする（再起動が必要な設定項目を巻き戻した際の「再起動」アクション用）。 */
  reload(): void;
}

/**
 * 各画面単位の編集 Undo / Redo 管理（`VIEW_UNDO` 対象画面およびシナリオ画面の全ファイル一括置換）。
 * 初期化時に `api.partChanged` フックを登録し、ゲーム設定・プロジェクト・変数画面での `liminalia.json` や翻訳ファイルの更新をその画面の ⌘Z 履歴に記録する。
 */
export class ViewUndo {
  private readonly lists = new Map<string, EditUndo>();
  /** 巻き戻した設定ファイルに再起動が必要な項目が含まれていたかのフラグ（`afterUndo` で通知を出す）。 */
  private needsRestart = false;

  constructor(
    private readonly store: StudioStore,
    private readonly tools: ViewUndoTools,
    private readonly host: ViewUndoHost,
  ) {
    tools.api.partChanged = (surface, changes, notice) => {
      const op = this.for(surface).record(changes);
      if (op && notice) this.tools.notify(notice, { label: S.assets.undo, run: () => void this.tools.dispatch({ type: "undo/entry", surface, op }) });
    };
  }

  private get surface(): string {
    return this.store.shell.peek().surface;
  }

  /** 指定画面用の `EditUndo` スタックを取得する（未作成なら生成）。 */
  for(surface: string): EditUndo {
    let u = this.lists.get(surface);
    if (!u) {
      const script = this.tools.script;
      u = new EditUndo({
        editor: (file) => {
          const split = this.tools.split;
          const editor = file === script.file && script.sync ? script.editor : split?.file === file ? split.activeEditor : null;
          return editor
            ? {
                file,
                readOnly: editor.state.readOnly,
                text: () => editor.text(),
                depth: () => undoDepth(editor.state),
                redoDepth: () => redoDepth(editor.state),
                undo: () => void undo(editor.view),
                redo: () => void redo(editor.view),
                replace: (text) => editor.replaceAll(text),
              }
            : null;
        },
        read: async (file) => {
          const api = this.tools.api;
          if (file === CAST_PART) return readCastPart();
          // ファイル操作ジャーナルの場合は、現在の適用状態（"applied" / "undone"）をテキスト代わりに比較する
          if (isJournal(file)) {
            const state = await api.undoState(file.slice(UNDO_JOURNAL_PREFIX.length));
            return { text: state, hash: state };
          }
          return isPartFile(file) ? api.partFile(file) : api.file(file);
        },
        write: async (file, text, baseHash) => {
          const api = this.tools.api;
          if (isJournal(file)) {
            const r = await api.undoApply(file.slice(UNDO_JOURNAL_PREFIX.length), text === "undone" ? "undone" : "applied");
            return r.ok;
          }
          // cast.json は立ち絵位置調整（Caster）と同じ API 経由で書き込み、開いているプレビューへも変更を伝播させる
          if (file === CAST_PART) {
            const ok = await writeCastPart(text, baseHash);
            if (ok) void this.tools.dispatch({ type: "project/reload" });
            return ok;
          }
          if (!isPartFile(file)) return (await api.write({ file, text, baseHash })).ok;
          const r = await api.writePartFile(file, text, baseHash);
          if (r.ok && r.restart) this.needsRestart = true;
          return r.ok;
        },
      });
      this.lists.set(surface, u);
    }
    return u;
  }

  /** 現在開いているシナリオをエディタ変更として書き換え、指定画面の ⌘Z 履歴にも記録する。 */
  recordEdit(surface: string, change: () => void): void {
    const script = this.tools.script;
    const editor = script.editor!;
    const file = script.file;
    const before = editor.text();
    change();
    if (!file) return;
    const step: UndoStep = { file, before, after: editor.text(), depth: undoDepth(editor.state) };
    this.for(surface).record([step]);
  }

  /**
   * デスクトップ版ネイティブメニューの「元に戻す」「やり直す」ハンドラ（同期で処理可否を返す）。
   * テキスト入力欄やプレビュー等の `iframe` 内にフォーカスがある場合は `false` を返してネイティブの入力取り消しに任せ、
   * それ以外は ⌘Z と同様に現在の画面の編集を戻す（シナリオ画面ではエディタ外フォーカスでもシナリオの Undo を実行）。処理した場合は `true`。
   */
  menuUndo(dir: "undo" | "redo"): boolean {
    if (typingInField() || document.activeElement instanceof HTMLIFrameElement) return false;
    const surface = this.surface;
    if (VIEW_UNDO.has(surface)) {
      void this.tools.dispatch({ type: "undo/view", dir });
      return true;
    }
    const script = this.tools.script;
    if (surface === "desk" && script.file && script.sync) {
      const view = (this.tools.split?.focused && this.tools.split.activeEditor || script.editor!).view;
      if (dir === "undo") undo(view);
      else redo(view);
      return true;
    }
    return false;
  }

  /** ファイル操作ジャーナル（素材・キャラクター名変更などシナリオ書き換えを伴うもの）を戻す前に、開いているシナリオの未保存変更を保存する。 */
  private async flushBeforeJournal(op: UndoOp | null): Promise<void> {
    if (!op?.some((step) => isJournal(step.file))) return;
    try {
      await this.tools.script.flushScript();
      await this.tools.split?.flush();
    } catch {
      // 保存に失敗しても巻き戻しは試行する（保存失敗の通知は flushScript が出し、対象シナリオに競合があれば開発サーバー側が巻き戻しを拒否する）
    }
  }

  /** 現在の画面で行った編集を Undo / Redo する（⌘Z / ⇧⌘Z、`undo/view`）。適用後に保存して画面を再読み込みする。 */
  async undoView(dir: "undo" | "redo"): Promise<void> {
    const surface = this.surface;
    const u = this.for(surface);
    // 設定画面ではデバウンス待機中の未保存変更を先にフラッシュしてから巻き戻す
    if (CONFIG_UNDO.has(surface)) await this.host.flushViews().catch(() => undefined);
    await this.flushBeforeJournal(dir === "undo" ? u.nextUndo() : u.nextRedo());
    const r = dir === "undo" ? await u.undo() : await u.redo();
    if (r.kind === "empty") {
      this.tools.notify(dir === "undo" ? S.nav.undoEmpty : S.nav.redoEmpty);
      return;
    }
    await this.afterUndo(surface, r, dir);
  }

  /** 指定した記録済み操作をピンポイントで元に戻す（通知トーストや一括置換パネルの「元に戻す」用、`undo/entry`）。成功したら `true`。 */
  async undoEntry(surface: string, op: UndoOp): Promise<boolean> {
    // 設定画面の未保存変更をフラッシュできなければ中止する（巻き戻し後に遅延書き込みが走って上書きされるのを防ぐため）
    if (CONFIG_UNDO.has(surface)) {
      const flushed = await this.host.flushViews().then(
        () => true,
        (e: unknown) => {
          this.tools.notify(errorText(e));
          return false;
        },
      );
      if (!flushed) return false;
    }
    await this.flushBeforeJournal(op);
    const r = await this.for(surface).undoEntry(op);
    if (r.kind === "empty") {
      this.tools.notify(S.nav.undoGone);
      return false;
    }
    return this.afterUndo(surface, r, "undo");
  }

  /** Undo / Redo 実行後の後処理: 失敗理由の通知、または保存と画面の再読み込みを行う。成功時は `true`。 */
  private async afterUndo(surface: string, r: UndoResult, dir: "undo" | "redo"): Promise<boolean> {
    const { notify, dispatch, script } = this.tools;
    const restart = this.needsRestart;
    this.needsRestart = false;
    if (r.kind === "empty") return false;
    if (r.kind === "partial") {
      notify(S.nav.undoPartial(r.files.map(undoFileName).join(", ")));
      return false;
    }
    if (r.kind === "stale") {
      notify(isJournal(r.file) ? S.nav.undoFilesChanged : r.file === script.file ? S.nav.undoStale : S.nav.undoChanged(undoFileName(r.file)));
      return false;
    }
    // ボイス・BGM 画面はディスク上のファイルを読んで一覧表示するため、開いているシナリオも保存してから再読み込みする
    try {
      await script.flushScript();
      await this.tools.split?.flush();
    } catch (error) {
      notify(errorText(error));
      return false;
    }
    if (surface !== "timeline") {
      await dispatch({ type: "project/reload" });
      void dispatch({ type: "check/run" });
    }
    if (surface === "map" || surface === "desk") await dispatch({ type: "map/reload" });
    // 設定画面は書き戻した liminalia.json と翻訳を、素材・キャラクター画面は巻き戻したファイルと cast.json を再読み込みする（一度でも開いた画面のみ）
    if (REFRESH_AFTER_UNDO.has(surface)) await dispatch({ type: "view/reload", id: surface });
    if (restart) notify(S.project.settingsRestart, { label: S.project.restart, run: () => this.host.reload() });
    else notify(dir === "undo" ? S.nav.undone : S.nav.redone);
    return true;
  }
}
