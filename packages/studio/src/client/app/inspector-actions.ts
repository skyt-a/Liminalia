import type { CardTarget } from "../editor/cards.tsx";
import { specFor } from "../editor/complete.tsx";
import { parseCommandLine } from "../model/cues.ts";
import { findInlineCommands, rewriteCommand, rewriteCommandLine, type ArgEdits } from "../model/rewrite.ts";
import { inspectedSource } from "./inspector-form.ts";
import type { StudioStore } from "./store.ts";
import type { StudioTools } from "./tools.ts";

/** コマンド編集フォームの状態更新アクション（actions.ts の Action の一部）。 */
export type InspectorAction =
  /** カーソル移動に合わせて該当行のコマンドへフォーム対象を追従させる（モバイルではペインの自動切り替えを行わない）。 */
  | { type: "inspector/follow"; line: number }
  /**
   * コマンドチップ（カード）をクリックしてフォームを明示的に開く。
   * 同期描画後にモバイル版では右ペインを前面表示する境界処理のため、Solid の effect 内からは呼ばない。
   */
  | { type: "inspector/open"; target: CardTarget }
  /** フォームを閉じる（モバイル版でエディタから開いていた場合はエディタ画面へ戻る。ファイル切り替え時にも呼ぶ）。 */
  | { type: "inspector/close" }
  /** フォームでの編集内容を対象コマンド行へ反映する（CodeMirror の変更トランザクションとして適用し、自動保存に乗せる）。 */
  | { type: "inspector/apply"; edits: ArgEdits };

/** コマンド編集フォーム usecase が参照するツール群。 */
type Tools = Pick<StudioTools, "script" | "mobile" | "layout">;

/**
 * コマンド編集フォームの usecase を生成する。選択対象は store.inspector で管理し、チップ押下時のカーソル行とモバイルでの遷移元フラグをクロージャに保持する。
 * フォーム本体の構造データは store.inspector.body が inspectorForm で算出する。
 */
export function inspectorUsecases(store: StudioStore, tools: Tools): (action: InspectorAction) => void {
  const inspector = store.inspector;
  const editor = () => tools.script.editor!;
  /** チップ押下でフォームを開いた時点のカーソル行（カーソルがこの行に留まっている間は別行コマンドのフォームを閉じない）。 */
  let cardCursor: number | null = null;
  /** モバイル版でエディタ上の操作からフォームを開いたか（クローズ時にエディタへ戻す判定用）。 */
  let fromScript = false;

  function follow(line: number): void {
    if (!store.file.peekName() || line < 1 || line > editor().state.doc.lines) return;
    if (tools.mobile?.current === "script") fromScript = false;
    const inspecting = inspector.peekTarget();
    // 別行のコマンドチップから開いたフォームは、カーソルが他の行へ移動するまで維持する（フォーム編集によるドキュメント更新で
    // 本文行に留まったカーソルへ再追従してしまい、1 項目編集しただけでフォームが閉じるのを防ぐ）
    if (cardCursor === line && inspecting && inspecting.line !== line) return;
    cardCursor = null;
    // 本文行内のインラインコマンドをチップから開いた場合は、同一行にカーソルがある間その選択を維持する
    if (inspecting?.line === line && inspecting.inline) return;
    const command = parseCommandLine(editor().state.doc.line(line).text);
    if (!command) {
      if (inspecting) inspector.setTarget(null);
      return;
    }
    if (inspecting?.line === line && !inspecting.inline) return;
    inspector.setTarget({ line, inline: null });
  }

  function open(target: CardTarget): void {
    inspector.setTarget(target);
    cardCursor = editor().cursorLine();
    // チップやブロックから明示的に詳細編集を開いた場合のみ詳細タブへ切り替える（単なるカーソル移動では切り替えない）。
    // デスクトップの編集画面では AI が左ドックに分離されているため、詳細を開いても AI ドックは閉じない
    if (inspector.peekTarget() && store.shell.peek().mobile && store.shell.peek().rightTab === "ai") tools.layout.setRightTab("detail");
    const mobile = tools.mobile;
    if (inspector.peekTarget() && mobile?.current === "script") {
      fromScript = true;
      // モバイル版では右ペインを前面表示して同期描画を完了させる
      mobile.show("right");
    }
  }

  function close(): void {
    inspector.setTarget(null);
    cardCursor = null;
    if (fromScript) {
      fromScript = false;
      tools.mobile?.show("script");
    }
  }

  function apply(edits: ArgEdits): void {
    const t = inspector.peekTarget();
    const ed = editor();
    const source = inspectedSource(ed.state, t);
    if (!t || source === null) {
      // 対象行からコマンドが削除された場合はフォーム表示を「削除済み」状態へ更新する
      inspector.edited();
      return;
    }
    if (ed.state.readOnly) return;
    const name = /^([a-z][a-z0-9-]*)/.exec(source)?.[1] ?? "";
    const spec = specFor(ed.state, name);
    if (!spec) return;
    const line = ed.state.doc.line(t.line);
    if (t.inline) {
      const found = findInlineCommands(line.text).find((c) => c.from === t.inline!.from)!;
      const next = `{@${rewriteCommand(found.source, spec, edits)}}`;
      ed.replaceInLine(t.line, found.from, found.to, next);
      inspector.setTarget({ line: t.line, inline: { from: found.from, to: found.from + next.length } });
    } else {
      const next = rewriteCommandLine(line.text, spec, edits);
      if (next !== line.text) ed.replaceInLine(t.line, 0, line.text.length, next);
    }
    // 編集後の行内容でフォームを再構築する（描画サイクル中の変更であれば進行中の描画で反映される）
    inspector.edited();
  }

  return (action) => {
    switch (action.type) {
      case "inspector/follow":
        return follow(action.line);
      case "inspector/open":
        return open(action.target);
      case "inspector/close":
        return close();
      case "inspector/apply":
        return apply(action.edits);
    }
  };
}
