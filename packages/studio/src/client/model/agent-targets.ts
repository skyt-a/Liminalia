import { isPlaceTarget, targetsOf, type TaskTargetItem } from "@liminalia/editor/agent-targets";
import type { AgentTaskView, AiThingAsk } from "../../protocol.ts";

/**
 * 依頼レコードの対象リスト（`TaskRecord.targets`: `docs/design/ai-mode.md` 第7章）から画面表示用のターゲットチップ配列を構築する（UI 非依存）。
 * 会話ヘッダー・プロンプト下部のチップ列・依頼一覧の対象表示で共通利用し、`targets` を持たない旧形式レコードは `target` とローカル紐付け情報から補完する。
 */

/** ファイル内の行範囲またはシーンを表す位置ターゲット（フォローアップ入力欄へのピン留め引き継ぎ形式）。 */
export interface PlaceTarget {
  file: string;
  line?: number;
  to?: number;
  label?: string;
}

/** タスクの対象リストからシナリオ位置ターゲット（行範囲・シーン）のみを抽出する（本文抜粋は含めない）。 */
export function placesOf(task: Pick<AgentTaskView, "target" | "targets">): PlaceTarget[] {
  return targetsOf(task)
    .filter(isPlaceTarget)
    .map((t) => (t.kind === "lines" ? { file: t.file, line: t.line, ...(t.to ? { to: t.to } : {}), ...(t.label ? { label: t.label } : {}) } : { file: t.file, ...(t.label ? { label: t.label } : {}) }));
}

/** 画面に表示するターゲットチップの判別共用体型。 */
export type TargetChip =
  /** シナリオの行範囲またはシーンのチップ。 */
  | { kind: "place"; key: string; target: PlaceTarget }
  /** 素材・キャラクター・画面パーツのチップ（サムネイルや顔アイコン付き）。 */
  | { kind: "thing"; key: string; thing: AiThingAsk }
  /** レビューコメント群を1つにまとめた件数チップ。 */
  | { kind: "comments"; key: string; count: number }
  /** チェック診断問題のチップ（種別と発生箇所、位置なしの場合はメッセージ本文）。 */
  | { kind: "problem"; key: string; type: string; look?: "error" | "warning"; file?: string; line?: number; message: string }
  /** プレビュー上で選択された DOM 要素のチップ（要素種別と名前）。 */
  | { kind: "element"; key: string; element: string; name?: string };

const IMAGE = /\.(png|jpe?g|webp|gif|avif|svg)$/i;

/** タスク記録内の素材・キャラクター・画面パーツ対象を表示用 `AiThingAsk` 形式に変換する。 */
function thingOf(t: Extract<TaskTargetItem, { kind: "asset" | "character" | "part" }>): AiThingAsk {
  if (t.kind === "asset") return { kind: "asset", label: t.path.slice(t.path.lastIndexOf("/") + 1), ...(IMAGE.test(t.path) ? { image: t.path } : {}) };
  if (t.kind === "character") return { kind: "character", label: t.name ?? t.id, face: t.id };
  return { kind: "part", label: t.name ?? t.screen };
}

/**
 * タスク記録の対象群を表示用 `TargetChip` 配列に変換する（`old` は旧形式レコード向けのローカル紐付け対象）。
 * 複数のコメント対象は1枚の件数チップに集約し、プレビュー選択要素チップは対応する行範囲チップの直後に並べる。
 */
export function targetChips(task: Pick<AgentTaskView, "target" | "targets">, old: AiThingAsk | null = null): TargetChip[] {
  const items = targetsOf(task);
  if (!task.targets?.length && old) return [{ kind: "thing", key: `old:${old.kind}:${old.label}`, thing: old }];
  const out: TargetChip[] = [];
  const comments = items.filter((t) => t.kind === "comment").length;
  let commented = false;
  items.forEach((t, i) => {
    if (t.kind === "lines" || t.kind === "scene") out.push({ kind: "place", key: `p${i}`, target: t.kind === "lines" ? { file: t.file, line: t.line, ...(t.to ? { to: t.to } : {}), ...(t.label ? { label: t.label } : {}) } : { file: t.file, ...(t.label ? { label: t.label } : {}) } });
    else if (t.kind === "asset" || t.kind === "character" || t.kind === "part") out.push({ kind: "thing", key: `t${i}`, thing: thingOf(t) });
    else if (t.kind === "comment") {
      if (!commented) out.push({ kind: "comments", key: "comments", count: comments });
      commented = true;
    } else if (t.kind === "problem") out.push({ kind: "problem", key: `x${i}`, type: t.type ?? "", ...(t.look ? { look: t.look } : {}), ...(t.file ? { file: t.file } : {}), ...(t.line ? { line: t.line } : {}), message: t.message });
    else out.push({ kind: "element", key: `e${i}`, element: t.element, ...(t.name ? { name: t.name } : {}) });
  });
  return out;
}

/** タスクが対象としているすべてのシナリオファイル名リストを返す（依頼一覧の「この場所」フィルタおよび検索用）。 */
export function targetFiles(task: Pick<AgentTaskView, "target" | "targets">): string[] {
  const files = new Set<string>();
  for (const t of targetsOf(task)) if ("file" in t && t.file) files.add(t.file);
  return [...files];
}

/** 依頼検索の照合対象とするターゲット関連キーワード群（ファイル名・シーン名・キャラクター名・素材パス・診断文など）を抽出する。 */
export function targetWords(task: Pick<AgentTaskView, "target" | "targets">): string[] {
  return targetsOf(task).flatMap((t) => {
    if (t.kind === "lines" || t.kind === "scene") return [`${t.file}.lim`, ...(t.label ? [`#${t.label}`] : [])];
    if (t.kind === "character") return [t.id, ...(t.name ? [t.name] : [])];
    if (t.kind === "asset") return [t.path];
    if (t.kind === "part") return [t.screen, ...(t.name ? [t.name] : [])];
    if (t.kind === "problem") return [t.message, ...(t.file ? [`${t.file}.lim`] : [])];
    return [`${t.file}.lim`];
  });
}
