/**
 * AI 関連画面のブラウザローカル永続化設定（選択エージェント、匿名比較設定、マスク解除済みスレッド、OS 通知設定、および設定キャッシュ）。
 * localStorage の読み書きができない環境では現在のセッション中のみメモリ上で保持する。
 */
import { createSignal } from "solid-js";
import type { AiPrefs } from "./model/ai-prefs.ts";

export const PICK_KEY = "liminalia.studio.agents.pick";
/** OS デスクトップ通知の有効フラグを保存する localStorage キー（端末単位、デスクトップ版 Studio ではプロジェクト単位）。 */
export const OS_NOTICE_KEY = "liminalia.studio.agents.osNotice";
export const BLIND_KEY = "liminalia.studio.agents.blind";
export const REVEAL_KEY = "liminalia.studio.agents.revealed";

/**
 * 選択中のエージェント ID とそのオプション構成配列（オプション ID → 設定値、未指定項目はデフォルト値）。
 * 同一エージェントを異なるモデルや思考の深さで並列比較できるよう、1 エージェントにつき複数構成を保持できる（構成数分の提案が生成される）。
 */
export type Picks = Record<string, Record<string, string>[]>;

function cleanValues(o: unknown): Record<string, string> {
  return o && typeof o === "object" ? Object.fromEntries(Object.entries(o).filter(([, x]) => typeof x === "string")) : {};
}

export function readPick(): Picks {
  try {
    const v = JSON.parse(localStorage.getItem(PICK_KEY) ?? "{}") as unknown;
    // 旧形式（エージェント ID の文字列配列）からのマイグレーション読み込み
    if (Array.isArray(v)) return Object.fromEntries(v.filter((x): x is string => typeof x === "string").map((x) => [x, [{}]]));
    if (!v || typeof v !== "object") return {};
    // 旧形式（id → モデル名文字列、または id → 単一設定オブジェクト）からのマイグレーション読み込み
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>).map(([id, o]) => [id, typeof o === "string" ? [o ? { model: o } : {}] : Array.isArray(o) ? (o.length > 0 ? o.map(cleanValues) : [{}]) : [cleanValues(o)]]),
    );
  } catch {
    // パース失敗時や未保存時は未選択状態の空オブジェクトを返す
    return {};
  }
}

export function writePick(picks: Picks): void {
  try {
    localStorage.setItem(PICK_KEY, JSON.stringify(picks));
  } catch {
    // localStorage への書き込みに失敗しても現在のセッション中はメモリ上の選択状態を維持する
  }
}

export function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    // 読み取り不可時はオフ（false）として扱う
    return false;
  }
}

export function readSet(key: string): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "[]") as unknown;
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch {
    // 読み取り不可時は空集合として扱う
    return new Set();
  }
}

export function writeStore(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // localStorage への書き込みに失敗しても現在のセッション中はメモリ上の値を維持する
  }
}

/** OS デスクトップ通知の有効状態（エージェント選択ポップアップと設定画面の「通知」セクションで同期共有する）。 */
const [osNoticeOn, setOsNoticeSignal] = createSignal(readFlag(OS_NOTICE_KEY));
export { osNoticeOn };
export function setOsNotice(on: boolean): void {
  setOsNoticeSignal(on);
  writeStore(OS_NOTICE_KEY, on ? "1" : "0");
}

/**
 * AI 設定画面で保存された初期設定キャッシュ（デフォルト選択エージェント、デフォルト承認レベル、無効化する通知種別、参照資料一覧）。
 * 設定画面と依頼入力欄・通知制御が同一の値を参照できるようモジュールスコープで保持し、起動時に Studio 用メタデータから読み込む。
 */
const [aiPrefs, setAiPrefsSignal] = createSignal<AiPrefs>({ agents: {}, notifyOff: {}, references: [] });
export { aiPrefs };
export function setAiPrefs(value: AiPrefs): void {
  setAiPrefsSignal(value);
}

/** 無効化されているイベント通知種別のマップ（設定画面の「通知」とエージェント画面の通知処理で共有。無効化した種別のみ false）。 */
export const notifyOff = (): AiPrefs["notifyOff"] => aiPrefs().notifyOff;
export function setNotifyOff(value: AiPrefs["notifyOff"]): void {
  setAiPrefsSignal({ ...aiPrefs(), notifyOff: value });
}
