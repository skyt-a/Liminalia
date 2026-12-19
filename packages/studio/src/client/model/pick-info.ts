import type { StageState, Value } from "@liminalia/runtime";
import type { PickKind, PickNamed } from "@liminalia/editor/pick";
import { afterGame, lineSave, type StageMessage, type Sweep } from "../../protocol.ts";
import { stageOriginAt, type Lane } from "./bands.ts";

/**
 * プレビュー上で選択された要素に関する詳細情報を、Studio 側のデータ（シナリオ行と行ごとの解析状態）から解決するモデル（UI 非依存、docs/design/ai-mode.md 10.4 節）。
 * プレイヤー側から返るのは「ファイル:行＋種別」または（復元要素でソース行属性がない場合の）「種別＋名前」のみであり、
 * 表示名・台詞・ステージ状態・変数値はすべて Studio 側の信頼できる状態から引き直す（受信文字列は状態との照合にのみ使用）。
 */

/** コマンド行テキストから背景画像名（@bg / @scene-change）またはキャラクター ID（@chara）を抽出する。該当しなければ null。 */
export function elementName(kind: PickKind, lineText: string): string | null {
  const text = lineText.trim();
  if (kind === "sprite") return /^@chara\s+(?:"([^"]+)"|(\S+))/.exec(text)?.slice(1).find(Boolean) ?? null;
  if (kind === "background") {
    const m = /^@(?:bg|scene-change)\s+(?:"([^"]+)"|(\S+))/.exec(text);
    const name = m?.slice(1).find(Boolean);
    // 名前付きパラメータ（color=… など）のみの場合は背景画像名ではないため除外する
    return name && !name.includes("=") ? name : null;
  }
  return null;
}

/**
 * 種別と名前のみで通知された要素（行ジャンプ後のセーブ復元で描画され data-lim-source を持たない背景・立ち絵）を Studio の解析状態から逆引きする。
 * lanes は開いているシナリオの持続レーン情報、line はプレビュー表示中の行番号、lineText は行テキスト取得関数。
 * - 受信した名前がその行のレーン状態（立ち絵はキャスト ID、背景はアセットパス）と一致しなければ null（選択無効）
 * - 戻り値の name にはレーン状態側の正規値を使用する
 * - 戻り値の line はその要素を表示したコマンド行（@chara / @bg / @scene-change）とし、別ファイルからの継続やマクロ展開等で特定できない場合は表示中の行を返す
 */
export function namedElementAt(lanes: readonly Lane[], line: number, element: PickNamed, lineText: (line: number) => string): { line: number; name: string } | null {
  const origin = stageOriginAt(lanes, line, element.kind === "sprite" ? "ch" : "bg", element.kind === "sprite" ? element.name : "");
  if (!origin || origin.value !== element.name) return null;
  const produced = elementName(element.kind, lineText(origin.line)) === origin.value;
  return { line: produced ? origin.line : line, name: origin.value };
}

/** 指定行時点のステージ状態とゲーム変数を返す（本文・選択肢行は lines、コマンド行は after から取得。未到達行は null）。 */
export function stateAt(sweep: Sweep, line: number): { stage: StageState; game: Record<string, Value> } | null {
  const l = sweep.lines[line];
  if (l) return { stage: l.save.stage, game: lineSave(sweep, l).game };
  const a = sweep.after[line];
  const stage = a ? sweep.stages[a.stage] : undefined;
  return a && stage ? { stage, game: afterGame(sweep, a) } : null;
}

/** 指定行のスクリーンショット撮影リクエスト（POST /shot）に渡す StageMessage を構築する。 */
export function shotShowAt(sweep: Sweep, line: number): Extract<StageMessage, { type: "liminalia:stage-show" | "liminalia:stage-still" }> | null {
  const l = sweep.lines[line];
  if (l) return { type: "liminalia:stage-show", save: lineSave(sweep, l) };
  const a = sweep.after[line];
  const stage = a ? sweep.stages[a.stage] : undefined;
  return stage ? { type: "liminalia:stage-still", stage } : null;
}

/** コンテキスト欄に表示する指定行時点のステージ状況サマリー。 */
export interface Situation {
  background: string | null;
  /** 現在ステージ上に表示されているキャラクター ID 一覧。 */
  sprites: string[];
  bgm: string | null;
  /** 対象行周辺のシナリオ内で参照されているゲーム変数とその時点の値（最大 3 件）。 */
  variables: { path: string; value: string }[];
}

/** 変数値の表示用フォーマット（文字列は JSON 引用符付き）。 */
export function showValue(v: Value): string {
  return typeof v === "string" ? JSON.stringify(v) : String(v);
}

const base = (path: string): string => path.split("/").pop() ?? path;

/**
 * 指定行時点のステージ状況と周辺シナリオ（nearby）で参照されている `game.*` 変数の現在値を抽出する。
 * 未設定の項目（背景なし、立ち絵なし、BGM なし）は空のまま返す。
 */
export function situationOf(state: { stage: StageState; game: Record<string, Value> }, nearby: string): Situation {
  const names = [...new Set(nearby.match(/\bgame\.[A-Za-z_][\w.]*/g) ?? [])];
  const variables = names.flatMap((path) => (path in state.game ? [{ path, value: showValue(state.game[path] as Value) }] : [])).slice(0, 3);
  const bg = state.stage.background;
  return { background: bg ? base(bg) : null, sprites: Object.keys(state.stage.sprites), bgm: state.stage.bgm ? base(state.stage.bgm.file) : null, variables };
}

export interface PickedContextInput {
  kindLabel: string;
  name: string | null;
  path: string;
  line: number;
  lineText: string;
  situation: Situation | null;
  shotPath?: string | null;
}

/** プレビューで選択した要素・ステージ状況・スクリーンショットパスを AI プロンプト添付用のコンテキスト文字列に整形する。 */
export function pickedContextNote(input: PickedContextInput): string {
  const out: string[] = ["プレビューで選択した要素:"];
  out.push(`- 要素: ${input.name ? `${input.kindLabel} ${input.name}` : input.kindLabel}`);
  out.push(`- 場所: ${input.path} ${input.line} 行目`);
  if (input.lineText.trim()) out.push(`- 対象行: ${input.lineText.trim()}`);
  if (input.situation) {
    const s = input.situation;
    const stage = [
      s.background ? `背景 ${s.background}` : "",
      s.sprites.length > 0 ? `立ち絵 ${s.sprites.join("、")}` : "",
      s.bgm ? `BGM ${s.bgm}` : "",
    ].filter(Boolean);
    if (stage.length > 0) out.push(`- 画面状態: ${stage.join("、")}`);
    if (s.variables.length > 0) out.push(`- 変数: ${s.variables.map((v) => `${v.path} = ${v.value}`).join("、")}`);
  }
  if (input.shotPath) out.push(`- スクリーンショット: ${input.shotPath}`);
  return out.join("\n");
}

/** ユーザーの指示文と自動添付コンテキスト（プレビュー選択要素、コメント、チェック問題、対象アセット等）の区切り文字列。 */
const CONTEXT_SEP = "\n\n---\n";

/** 指示文の末尾に添付コンテキストノートを結合する。 */
export function withPickedContext(prompt: string, note: string | null | undefined): string {
  const n = note?.trim() ?? "";
  if (!n) return prompt;
  return prompt.trim() ? `${prompt.trim()}${CONTEXT_SEP}${n}` : n;
}

/** 送信済みプロンプトをユーザーの指示本文と添付コンテキストに分離する（添付なしなら note は null。チャット履歴や一覧には指示本文のみ表示する）。 */
export function splitContext(prompt: string): { text: string; note: string | null } {
  const at = prompt.indexOf(CONTEXT_SEP);
  return at < 0 ? { text: prompt, note: null } : { text: prompt.slice(0, at), note: prompt.slice(at + CONTEXT_SEP.length) };
}
