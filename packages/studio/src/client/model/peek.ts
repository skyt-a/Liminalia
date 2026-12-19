import { resolveVariant, type Cast, type CommandSpec } from "@liminalia/lang";
import type { StageMarks } from "../../protocol.ts";
import { S } from "../strings.ts";
import { markAt, type Lane } from "./bands.ts";
import { namedArgs, type ParsedCommand } from "./cues.ts";

/**
 * ホバープレビュー（ツールチップ）の表示モデル。持続レーン（およびミニマップ）やコマンドチップにホバーした際、
 * 適用範囲などのテキスト情報に加え、背景画像やその行時点での立ち絵差分サムネイルを表示する（BGM・効果音はテキストのみ）。
 */

export interface Peek {
  /** プレビューの見出し（要素種別と識別名）。 */
  title: string;
  /** 適用範囲や表情差分などの補足テキスト配列。 */
  notes: string[];
  /** サムネイル表示する画像情報（アセットフォルダとパス）。画像を持たない要素（BGM・効果音）は null。 */
  image: { folder: string; path: string; cacheKey?: string } | null;
  /** 画像を解決できなかった理由（該当差分が cast.json に未定義など）。正常時は null。 */
  missing: string | null;
}

/** 立ち絵差分の画像パス（characters フォルダ相対）を解決する。キャスト・立ち絵セット・差分が未定義なら null。 */
export function spriteImage(cast: Cast, who: string, appearance: string, variant: string): { path: string; cacheKey?: string } | null {
  const entry = cast[who];
  const v = entry ? resolveVariant(entry, appearance, variant).variant : null;
  return v ? { path: v.image, ...(v.cacheKey ? { cacheKey: v.cacheKey } : {}) } : null;
}

/** 立ち絵状態の短い説明文字列を生成する（例: 「smile（default） 左」）。 */
function spriteNote(sp: { variant: string; appearance: string; at: string; flip: boolean }): string {
  return `${sp.variant}${sp.appearance ? S.paren(sp.appearance) : ""} ${S.positions[sp.at] ?? sp.at}${sp.flip ? ` ${S.cue.flip}` : ""}`;
}

function laneName(lane: Lane): string {
  if (lane.kind === "ch") return lane.key;
  if (lane.kind === "se") return S.seLane(lane.key);
  return S.lanes[lane.kind];
}

/**
 * 持続レーンの指定行に対するホバープレビュー情報を生成する。states は行番号 → ステージ状態マップ（本文・選択肢行のみ保持）。
 * 立ち絵差分は指定行時点で有効な状態（レーン内の直近の既知状態行、無ければ後続の最初の状態行）から解決する。
 * total はファイルの総行数（ファイル末尾以降への継続表示に使用）。該当行にレーン区間が無ければ null を返す。
 */
export function bandPeek(lane: Lane, line: number, states: ReadonlyMap<number, StageMarks>, cast: Cast, total: number): Peek | null {
  const m = markAt(lane, line);
  if (!m) return null;
  const s = m.segment;
  const to = s.openEnd && s.to >= total ? S.bandToEnd : S.lineCount(s.to);
  const notes = [S.bandRange(s.from, to) + (s.fadeOut ? S.bandFade : "") + (s.openStart ? S.bandFromBefore : "")];
  const title = lane.kind === "ch" ? lane.key : `${laneName(lane)} ${s.label}`;
  if (lane.kind === "bg") return { title, notes, image: { folder: "backgrounds", path: s.value }, missing: null };
  if (lane.kind !== "ch") return { title, notes, image: null, missing: null };
  const stage = stateAt(s, line, states);
  const sp = stage?.sprites[lane.key];
  if (!sp) return { title, notes, image: null, missing: S.peekNoState };
  notes.unshift(spriteNote(sp));
  const image = spriteImage(cast, lane.key, sp.appearance, sp.variant);
  return image ? { title, notes, image: { folder: "characters", ...image }, missing: null } : { title, notes, image: null, missing: S.peekNoVariant(sp.variant) };
}

function stateAt(s: { from: number; to: number }, line: number, states: ReadonlyMap<number, StageMarks>): StageMarks | null {
  for (let l = line; l >= s.from; l--) {
    const st = states.get(l);
    if (st) return st;
  }
  for (let l = line + 1; l <= s.to; l++) {
    const st = states.get(l);
    if (st) return st;
  }
  return null;
}

const str = (v: { kind: string; value?: unknown } | undefined): string | null => (v && v.kind === "string" && typeof v.value === "string" ? v.value : null);

/**
 * コマンドチップ（背景・立ち絵コマンド）のホバープレビュー情報を生成する。text はチップの表示ラベル。
 * 立ち絵はコマンドに明示された差分・立ち絵セットから解決し、省略時は after（その行実行直後のステージ状態）から補完する。対象外コマンドは null。
 */
export function cuePeek(cmd: ParsedCommand, spec: CommandSpec | undefined, text: string, cast: Cast, after: StageMarks | null): Peek | null {
  const a = namedArgs(cmd, spec);
  if (cmd.name === "bg" || cmd.name === "scene-change") {
    const image = str(a.get("image"));
    return { title: text, notes: [], image: image ? { folder: "backgrounds", path: image } : null, missing: image ? null : S.peekNoAsset };
  }
  if (cmd.name !== "chara") return null;
  const who = str(a.get("who"));
  if (!who) return { title: text, notes: [], image: null, missing: S.peekNoAsset };
  const shown = after?.sprites[who];
  const variant = str(a.get("variant")) ?? shown?.variant ?? null;
  const appearance = str(a.get("appearance")) ?? shown?.appearance ?? "";
  if (!variant) return { title: text, notes: [], image: null, missing: S.peekNoAsset };
  const image = spriteImage(cast, who, appearance, variant);
  return image ? { title: text, notes: [], image: { folder: "characters", ...image }, missing: null } : { title: text, notes: [], image: null, missing: S.peekNoVariant(variant) };
}

// ---- ホバープレビューの寸法と表示位置計算 ----

/** サムネイル基準サイズ。背景は 16:9 の幅 480px（縦長プロジェクトは画面比率に合わせて幅 270px）、立ち絵は 3:4 枠の高さ 420px。 */
export const PEEK_IMAGE = { backgrounds: { width: 480, height: 270 }, characters: { width: 315, height: 420 } } as const;
/** ビューポート端から確保する最小マージン（px）。 */
export const PEEK_MARGIN = 8;
/** ポップアップ内の画像以外の UI 領域（見出し・補足文・パディング）の見積もりサイズ（px）。 */
export const PEEK_CHROME = { width: 24, height: 112 } as const;

/**
 * ホバープレビュー内の画像枠サイズを算出する。基準サイズがビューポートに収まらない場合はアスペクト比を保って縮小する。
 * 画像読み込み完了前から確定サイズの枠を確保することで、表示中のポップアップのサイズ跳ねを防ぐ。
 */
export function peekImageSize(folder: string, viewport: { width: number; height: number }, screen?: { width: number; height: number }): { width: number; height: number } {
  const target = folder !== "backgrounds" ? PEEK_IMAGE.characters : screen && screen.height > screen.width ? { width: PEEK_IMAGE.backgrounds.height, height: Math.round((PEEK_IMAGE.backgrounds.height * screen.height) / screen.width) } : PEEK_IMAGE.backgrounds;
  const maxW = Math.max(0, viewport.width - PEEK_MARGIN * 2 - PEEK_CHROME.width);
  const maxH = Math.max(0, viewport.height - PEEK_MARGIN * 2 - PEEK_CHROME.height);
  const scale = Math.min(1, maxW / target.width, maxH / target.height);
  return { width: Math.floor(target.width * scale), height: Math.floor(target.height * scale) };
}

/**
 * ホバープレビューの左上座標を決定する。ポインタ（x, y）の右下を第一候補とし、はみ出す軸は左／上側へ反転する。
 * どちらにも収まらない場合は余白の広い側へ寄せ、ビューポート端から PEEK_MARGIN 内側にクランプする。
 */
export function placePeek(
  box: { width: number; height: number },
  pointer: { x: number; y: number },
  viewport: { width: number; height: number },
): { left: number; top: number } {
  const axis = (at: number, size: number, room: number, gap: number) => {
    const after = at + gap;
    const before = at - gap - size;
    let pos: number;
    if (after + size <= room - PEEK_MARGIN) pos = after;
    else if (before >= PEEK_MARGIN) pos = before;
    else pos = room - at > at ? after : before;
    return Math.max(PEEK_MARGIN, Math.min(pos, room - PEEK_MARGIN - size));
  };
  return { left: axis(pointer.x, box.width, viewport.width, 16), top: axis(pointer.y, box.height, viewport.height, 12) };
}
