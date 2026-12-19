import { countChars, type Diagnostic } from "@liminalia/lang";
import type { CheckResult, FileText } from "../../protocol.ts";
import { analysisField } from "../editor/context.ts";
import { closeTab } from "../file-tabs.tsx";
import { classifyLines } from "../model/lines.ts";
import { rangeChars, sceneAround } from "../model/scene-chars.ts";
import { lineSpeakerCounts } from "../model/speaker-ranking.ts";
import type { StatusPopoverHandle } from "../status-popover.tsx";
import { S } from "../strings.ts";
import type { Dispatch } from "./actions.ts";
import type { CharsView } from "./file-store.ts";
import { storeLocal } from "./local-store.ts";
import type { StudioStore } from "./store.ts";
import type { StatusPopover, StatusPopovers, StudioTools } from "./tools.ts";

/** ヘッダーの文字数表示を再計算するまでのデバウンス時間（ms。連続タイピング中は再計算を見送る）。 */
const CHARS_DELAY = 200;

/** 開いているファイルに関する状態更新アクション（actions.ts の Action の一部。現在地スイープは app/here-actions.ts）。 */
export type FileAction =
  /**
   * 指定ファイルを開く（line 指定時は該当行へ移動し、既に開いているファイルなら行移動のみ行う）。
   * 他の Action と異なり、読み込み失敗時は呼び出し元でエラー処理できるよう Promise を reject する。
   */
  | { type: "file/open"; file: string; line?: number }
  /**
   * エディタのカーソル位置が移動した際の同期アクション（typing は打鍵に伴う移動を示す）。
   * コマンド編集フォーム、メタデータ、コメント欄、ヘッダー、シーン一覧、文字数、プラグイン通知、現在地プレビューを更新する。シーン一覧は同期描画を伴うため Solid の effect 内からは呼ばない。
   */
  | { type: "file/cursor"; line: number; typing?: boolean }
  /** 開いているファイルのリアルタイム診断結果とヘッダーの問題件数を更新する。 */
  | { type: "file/diagnostics"; count: number; list: readonly Diagnostic[] }
  /** ファイルタブの並び順を更新して永続化する（削除されたファイルは除外する）。 */
  | { type: "file/tabs"; tabs: readonly string[] }
  /**
   * 指定ファイルのタブを閉じる。現在開いているタブを閉じた場合は右隣（なければ左隣）のタブを開く。
   * file/open と同様、切り替え先ファイルの読み込みに失敗した場合は reject する。
   */
  | { type: "file/tab-close"; file: string }
  /** 指定ファイル以外のタブをすべて閉じる（現在ファイルと異なる場合は指定ファイルを開く）。 */
  | { type: "file/tab-others"; file: string }
  /** デバウンス後にヘッダーの「このシーン N 字」（範囲選択中は「選択 N 字」）を再集計する。 */
  | { type: "file/chars" }
  /**
   * シナリオの保存またはインポート完了時の後処理（エディタ波線はセッション側で反映済み。保存 API が返した全体チェック結果 check があれば再チェックを省く）。
   * コメント位置の再紐付け、現在地スイープと持続トラックの再取得、store.project 内の該当ファイルハッシュと話者集計の更新、および構文チェックとマップの遅延更新を行う。
   */
  | { type: "file/saved"; file: FileText; check?: CheckResult };

/** ファイル操作 usecase が参照するツール群。 */
type Tools = Pick<StudioTools, "script" | "state" | "reviews" | "here">;

/** ファイル操作アクションの usecase を生成する。文字数集計タイマーと直近のシーン文字数キャッシュをクロージャ内に保持する。 */
export function fileUsecases(store: StudioStore, tools: Tools, dispatch: Dispatch): (action: FileAction) => Promise<void> {
  const f = store.file;
  const editor = () => tools.script.editor!;
  let charsTimer: ReturnType<typeof setTimeout> | null = null;
  /** 直近に計測したシーン文字数のキャッシュ（ドキュメントと行範囲が変わっていなければ再計算を省く）。 */
  let charsCache: { doc: unknown; from: number; to: number; n: number } | null = null;

  /** ヘッダー用の文字数と内訳を生成する（lim stats と同一基準の model/scene-chars.ts を使用。範囲選択中は「選択 N 字」）。 */
  function sceneChars(): CharsView {
    if (!f.peekName()) return { text: "", details: [] };
    const state = editor().state;
    const { lines, table } = state.field(analysisField);
    const sel = state.selection.main;
    if (!sel.empty) {
      const a = state.doc.lineAt(sel.from);
      const b = state.doc.lineAt(sel.to);
      return {
        text: S.chars.selection(a.number === b.number ? countChars(state.sliceDoc(sel.from, sel.to)) : rangeChars(lines, table, a.number, b.number)),
        details: [a.number === b.number ? S.chars.selectionText(a.number) : S.chars.selectionLines(a.number, b.number)],
      };
    }
    const scene = sceneAround(table, state.doc.lineAt(sel.head).number);
    const hit = charsCache;
    const n = hit && hit.doc === state.doc && hit.from === scene.from && hit.to === scene.to ? hit.n : rangeChars(lines, table, scene.from, scene.to);
    charsCache = { doc: state.doc, from: scene.from, to: scene.to, n };
    const description = scene.label ? (scene.to === table.length ? S.chars.sceneEnd(scene.label) : S.chars.sceneLabel(scene.label)) : (scene.to === table.length ? S.chars.sceneWhole : S.chars.sceneHead);
    return { text: S.chars.scene(n), details: [S.chars.sceneRange(description, scene.from, scene.to), S.chars.sceneHelp] };
  }

  function countSoon(): void {
    if (charsTimer) clearTimeout(charsTimer);
    charsTimer = setTimeout(() => {
      charsTimer = null;
      f.setChars(sceneChars());
    }, CHARS_DELAY);
  }

  function cursorMoved(line: number, typing: boolean): void {
    void dispatch({ type: "inspector/follow", line });
    tools.state.rememberSoon();
    const ed = editor();
    // エディタ状態 slice（ドキュメントと選択範囲）を更新する（AI 入力欄の選択範囲参照などが購読する）
    f.setScript(ed.state);
    tools.reviews.here();
    f.setCursor(line);
    const total = ed.state.doc.lines;
    const { table } = ed.state.field(analysisField);
    // タイピング中も現在シーン名だけは即時更新し、シーン一覧ハイライトやマーカー更新は入力停止後にまとめて行う（tools.here.moved）
    let here: string | null = null;
    for (let i = Math.min(line, table.length) - 1; i >= 0; i--) {
      if (table[i]!.kind === "label" && table[i]!.name) {
        here = table[i]!.name!;
        break;
      }
    }
    f.here.scene = here;
    const file = f.peekName();
    const name = here ? `#${here}` : (file ?? "");
    store.shell.write((s) => {
      s.scene = { name, title: name };
      s.where = file ? { text: S.lineAt(`${file}.lim`, line), title: `${file}.lim${S.gap}${S.lineOf(line, total)}` } : { text: "", title: "" };
    });
    countSoon();
    if (!typing) tools.script.changedSoon();
    // シーン一覧の現在地を更新し（モバイルでの打鍵中は遅延）、入力停止後にプレビュー・状態パネル・演出フロー・到達ルートを再描画する
    tools.here.moved(line, typing);
  }

  /** タブの並び順を実在ファイルのみに絞って store と localStorage へ保存する（モバイルタッチ版ではタブバー非表示）。 */
  function saveTabs(tabs: readonly string[]): void {
    const project = store.project.peek()!;
    const known = new Set(project.files.map((x) => x.file));
    const next = tabs.filter((x) => known.has(x));
    storeLocal(`tabs.${project.id}`, JSON.stringify(next));
    f.setTabs(next);
  }

  return async (action) => {
    switch (action.type) {
      case "file/open":
        // シナリオ本文は CodeMirror セッションが管理するため、既存変更のフラッシュとファイル切り替えを script.open に委譲する
        return tools.script.open(action.file, action.line);
      case "file/cursor":
        return cursorMoved(action.line, action.typing === true);
      case "file/diagnostics":
        // ヘッダー・シーン一覧・ファイルタブの問題件数バッジをコードエディタの波線と同じ診断結果で更新する
        f.setDiagnostics(action.count, action.list);
        return;
      case "file/tabs":
        return saveTabs(action.tabs);
      case "file/tab-close": {
        const current = f.peekName();
        const r = closeTab(f.peekTabs(), action.file, current);
        if (r.open) {
          await tools.script.open(r.open);
          if (f.peekName() !== r.open) return;
        }
        const now = f.peekName();
        return saveTabs(r.tabs.length === 0 && now ? [now] : r.tabs);
      }
      case "file/tab-others":
        saveTabs([action.file]);
        if (f.peekName() !== action.file) void tools.script.open(action.file);
        return;
      case "file/chars":
        return countSoon();
      case "file/saved":
        void dispatch({ type: "reviews/apply", reanchor: true });
        void dispatch({ type: "here/sweep" });
        void dispatch({ type: "here/track" });
        savedFileInfo(store, action.file, f.peekName() === action.file.file ? editor().state.field(analysisField).table : undefined);
        void dispatch({ type: "check/run", ...(action.check ? { given: action.check } : {}) });
        void dispatch({ type: "map/reload", later: true });
        return;
    }
  };
}

/**
 * 保存したファイルの store.project 上のハッシュ値と話者別行数を最新内容に同期する（メインエディタおよび分割エディタでの保存時）。
 * 他ファイルの目次ラベルやジャンプ先候補は /project の取得結果から参照する。
 */
export function savedFileInfo(store: StudioStore, file: FileText, table?: readonly import("../model/lines.ts").LineInfo[]): void {
  const project = store.project.peek()!;
  const info = project.files.find((f) => f.file === file.file);
  if (!info) return;
  info.hash = file.hash;
  info.speakerCounts = lineSpeakerCounts(table ?? classifyLines(file.text.split("\n"), project.speakers));
}

/** シナリオヘッダーの問題一覧・文字数内訳ポップオーバーの制御オブジェクトを生成する（マウント時に登録された handle を呼び出す）。 */
export function statusPopovers(): StatusPopovers {
  const popover = (): StatusPopover => {
    let handle: StatusPopoverHandle | null = null;
    return {
      set: (h) => {
        handle = h;
      },
      showFrom: (anchor) => handle?.showFrom(anchor),
      close: () => void handle?.close(),
    };
  };
  return { problems: popover(), chars: popover() };
}
