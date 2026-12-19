import { createMemo, type Accessor } from "solid-js";
import type { CardTarget } from "../editor/cards.tsx";
import type { InspectorBody } from "../panes/inspector.tsx";
import { cell } from "./cell.ts";

/**
 * 右ペインのコマンド編集フォーム状態 slice。対象コマンド（target）とシナリオ編集カウンタ（edited）からフォームモデルを memo 算出する。
 * 閉じている間も直前の表示内容を保持してヘッダー崩れを防ぎ、モデル更新ごとに DOM 入力値を持つフォームを再構築する。
 */
export interface InspectorSlice {
  /** 現在編集対象としているコマンド位置（閉鎖中は null）。 */
  target: Accessor<CardTarget | null>;
  peekTarget(): CardTarget | null;
  setTarget(target: CardTarget | null): void;
  /** フォームが開いているか（target が非 null か）。 */
  open: Accessor<boolean>;
  /** シナリオ編集を通知して開いているフォームを再構築させる。 */
  edited(): void;
  /** 現在のフォーム表示データ（コマンド編集モデル、または対象コマンド消滅の通知。未表示時は null）。 */
  body: Accessor<InspectorBody | null>;
}

/** InspectorSlice がアプリ本体から受け取るフォーム構築インターフェース。 */
export interface InspectorStoreHost {
  /** 指定ターゲットの最新フォームモデルを生成する（ファイル未オープン時は null となり直前の表示を維持）。 */
  inspectorForm(target: CardTarget): InspectorBody | null;
}

export function inspectorSlice(host: InspectorStoreHost): InspectorSlice {
  const [target, setTarget, peekTarget] = cell<CardTarget | null>(null);
  const [edits, setEdits, peekEdits] = cell(0);
  const open = createMemo(() => target() !== null);
  const body = createMemo<InspectorBody | null>((prev) => {
    const t = target();
    edits();
    if (!t) return prev ?? null;
    return host.inspectorForm(t) ?? prev ?? null;
  });
  return { target, peekTarget, setTarget, open, edited: () => setEdits(peekEdits() + 1), body };
}
