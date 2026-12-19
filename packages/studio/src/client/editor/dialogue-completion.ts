import { insertNewline } from "@codemirror/commands";
import { completionStatus, pickedCompletion, startCompletion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { EditorSelection, StateEffect, StateField } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { SPEECH_CLOSE, splitLineId } from "@liminalia/lang";
import { textContent, type LineInfo } from "../model/lines.ts";
import { walkScene } from "../model/speaker-ranking.ts";
import { S } from "../strings.ts";
import { analysisField, ctxOf } from "./context.ts";

/** 同一シーンの連続区間（`walkScene`）内で、直前の発話者とその1つ前に発話した別キャラクターの最大2名を返す。 */
export function recentDialogueSpeakers(table: readonly LineInfo[], line: number): string[] {
  if (line < 2 || table[line - 2]?.kind !== "say") return [];
  const out: string[] = [];
  walkScene(table, line, -1, 30, (index) => {
    const info = table[index]!;
    if (info.kind === "say" && info.name && !out.includes(info.name)) out.push(info.name);
    return out.length === 2;
  });
  return out;
}

const hint = StateEffect.define<{ previousClose?: string } | null>();
const closing = StateEffect.define<{ at: number; char: string } | null>();
interface DialogueState { hint: { previousClose?: string } | null; closing: { at: number; char: string } | null }

/** 話者補完で自動挿入された閉じ括弧を追跡し、台詞入力後の Enter で閉じ括弧が次行へ分断されないようにする `StateField`。 */
export const dialogueCompletionState = StateField.define<DialogueState>({
  create: () => ({ hint: null, closing: null }),
  update(value, tr) {
    let active = !tr.docChanged && !tr.selection ? value.hint : null;
    let end = value.closing ? { ...value.closing, at: tr.changes.mapPos(value.closing.at, 1) } : null;
    for (const effect of tr.effects) {
      if (effect.is(hint)) active = effect.value;
      else if (effect.is(closing)) end = effect.value;
    }
    if (end && (end.at >= tr.state.doc.length || tr.state.sliceDoc(end.at, end.at + end.char.length) !== end.char || tr.state.selection.main.head > end.at || tr.state.doc.lineAt(tr.state.selection.main.head).number !== tr.state.doc.lineAt(end.at).number)) end = null;
    return { hint: active, closing: end };
  },
});

/** 自動表示された2名候補を Esc で閉じた際、続く明示的な補完操作では全話者リストを表示するようヒント状態を解除する。 */
export function clearDialogueHint(view: EditorView): boolean {
  if (view.state.field(dialogueCompletionState, false)?.hint) view.dispatch({ effects: hint.of(null) });
  return false;
}

/** 補完ポップアップが Esc や外側クリック等で閉じられた場合も自動候補モードのフラグをクリアする。 */
export const dialogueCompletionLifecycle = EditorView.updateListener.of((update) => {
  if (!update.state.field(dialogueCompletionState, false)?.hint || completionStatus(update.startState) !== "active" || completionStatus(update.state) !== null) return;
  queueMicrotask(() => {
    if (update.view.state.field(dialogueCompletionState, false)?.hint && completionStatus(update.view.state) === null) update.view.dispatch({ effects: hint.of(null) });
  });
});

/** 台詞直後の改行で自動トリガーされた場合のみ、直近の会話登場者（最大2名）を発話が新しい順に候補表示する。 */
export function recentDialogueCompletion(context: CompletionContext): CompletionResult | null {
  const { state, pos } = context;
  if (!state.field(dialogueCompletionState, false)?.hint) return null;
  const line = state.doc.lineAt(pos);
  if (line.text.slice(0, pos - line.from).trim() !== "") return null;
  const names = recentDialogueSpeakers(state.field(analysisField).table, line.number);
  if (names.length === 0) return null;
  const english = /^en(?:-|$)/i.test(ctxOf(state).language ?? "");
  const open = english ? ' "' : "「";
  const close = english ? '"' : "」";
  return {
    from: pos,
    filter: false,
    options: names.map((name) => ({
      label: name,
      type: "text",
      detail: S.completion.speaker,
      apply: (view, option, from, to) => {
        const prefix = `${name}${open}`;
        const row = view.state.doc.lineAt(to);
        const suffix = row.text.slice(to - row.from);
        const suffixBody = splitLineId(suffix).body;
        const trailing = /[ \t]*$/.exec(suffixBody)![0].length;
        const body = suffixBody.slice(0, suffixBody.length - trailing);
        const hasClose = body.endsWith(close);
        const oldClose = to + body.length - (hasClose ? close.length : 0);
        const previousClose = view.state.field(dialogueCompletionState).hint?.previousClose;
        const previous = previousClose && row.number > 1 ? view.state.doc.line(row.number - 1) : null;
        const preceding = previous && previousClose ? [{ from: previous.to, to: previous.to, insert: previousClose }] : [];
        const shift = previousClose && previous ? previousClose.length : 0;
        const at = from + shift + prefix.length;
        const closeAt = body ? oldClose + prefix.length - (to - from) + shift : at;
        const changes = [...preceding, ...(body
          ? [{ from, to, insert: prefix }, ...(!hasClose ? [{ from: oldClose, to: oldClose, insert: close }] : [])]
          : [{ from, to, insert: `${prefix}${close}` }])];
        view.dispatch({ changes, selection: EditorSelection.cursor(at), effects: closing.of({ at: closeAt, char: close }), annotations: pickedCompletion.of(option), userEvent: "input.complete", scrollIntoView: true });
      },
    })),
  };
}

/** カーソルが台詞の閉じ括弧の内側にある場合、改行前に前行末へ補うべき閉じ括弧文字を返す。 */
export function openDialogueAt(line: string, info: LineInfo, offset: number): string | null {
  if (info.kind !== "say") return null;
  const start = textContent(line, info).offset;
  const open = line[start];
  const close = open ? SPEECH_CLOSE[open] : undefined;
  if (!open || !close || offset <= start) return null;
  let depth = 1;
  let braces = 0;
  for (let i = start + 1; i < offset; i++) {
    const ch = line[i]!;
    if (ch === "\\") { i++; continue; }
    if (ch === "{") { braces++; continue; }
    if (ch === "}" && braces > 0) { braces--; continue; }
    if (braces > 0) continue;
    if (open !== close && ch === open) depth++;
    else if (ch === close && --depth === 0) return null;
  }
  return braces === 0 ? close : null;
}

/** 通常の改行処理を行いつつ、台詞行直後の空行に入った場合のみ直近話者の自動補完を開く。 */
export function newlineWithDialogue(view: EditorView, touch: boolean): boolean {
  if (view.composing) return false;
  const selected = view.state.selection.main;
  const pair = view.state.field(dialogueCompletionState, false)?.closing;
  if (selected.empty && pair && selected.head === pair.at) {
    const row = view.state.doc.lineAt(pair.at);
    const after = row.text.slice(pair.at - row.from + pair.char.length);
    if (after.trim() === "" || /^[ \t]+#line:[A-Za-z0-9_-]+[ \t]*$/.test(after)) {
      view.dispatch({ selection: EditorSelection.cursor(after.trim() ? row.to : pair.at + pair.char.length) });
    }
  }
  const before = view.state.selection.main;
  const previous = view.state.doc.lineAt(before.head);
  const previousInfo = view.state.field(analysisField).table[previous.number - 1];
  const wasDialogue = before.empty && previousInfo?.kind === "say";
  const afterQuote = /[」』）)"”]\s*$/.test(view.state.sliceDoc(previous.from, before.head));
  const previousClose = wasDialogue ? openDialogueAt(previous.text, previousInfo!, before.head - previous.from) : null;
  if (!insertNewline(view)) return false;
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  const info = view.state.field(analysisField).table[line.number - 1];
  // すでに話者名がある行や、コマンド行・ラベル行などを分割する改行では自動補完を開かない
  const suitable = line.text.trim() === "" || ((afterQuote || previousClose !== null) && info?.kind === "prose");
  if (!touch && wasDialogue && suitable && recentDialogueSpeakers(view.state.field(analysisField).table, line.number).length > 0) {
    view.dispatch({ effects: hint.of(previousClose ? { previousClose } : {}) });
    startCompletion(view);
  }
  return true;
}
