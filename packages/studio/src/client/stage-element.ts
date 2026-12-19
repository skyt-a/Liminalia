import type { PickNamed } from "@liminalia/editor/pick";
import type { StudioApp } from "./app/context.ts";
import { bandsField } from "./editor/bands.tsx";
import type { Picked } from "./model/pick.ts";
import { namedElementAt } from "./model/pick-info.ts";

/**
 * 行ジャンプ後の状態再構築で描画された背景・立ち絵（DOM 上に出現元行番号を持たない要素）について、Studio 側の状態から定義元行を特定する。
 * プレイヤー側からは要素種別と名前のみ受け取り、開いているシナリオの継続トラック（右ペイン「詳細」と同じトラック）から該当行と表示名を引く。
 * プレビュー表示行に該当要素が存在しない場合や、現在開いているシナリオ以外のファイル行を表示中の場合は null を返す。
 */
export function namedStageElement(app: StudioApp, element: PickNamed): Picked | null {
  const { store, tools } = app;
  const ed = tools.script.editor;
  const file = store.file.peekName();
  if (!ed || !file) return null;
  const shown = store.stage.shownAt();
  if (shown && shown.file !== file) return null;
  const line = shown?.line ?? ed.cursorLine();
  const doc = ed.state.doc;
  const found = namedElementAt(ed.state.field(bandsField, false)?.model.lanes ?? [], line, element, (n) => (n >= 1 && n <= doc.lines ? doc.line(n).text : ""));
  return found ? { file, line: found.line, kind: element.kind, name: found.name } : null;
}
