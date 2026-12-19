import type { CoSpeaker, SaveData, TextStyle, VoiceCue } from "@liminalia/runtime";
import { packSave, unpackSave, type SaveDelta } from "./rewind.ts";

/** バックログ本文の 1 トークン（ルビ・装飾付きテキスト、インライン画像、または改行）。 */
export type LogPart = { text: string; ruby?: string; bold?: true; italic?: true; color?: string; emphasis?: true; image?: string; imageHeight?: number } | { br: true };

/** バックログ 1 件（1 ページ分）の記録データ。 */
export interface LogEntry {
  speaker: string | null;
  /** シナリオ上の位置（ロード直後に同一ページが再表示された際の重複記録を防ぐために使用）。 */
  at: { file: string; line: number };
  parts: LogPart[];
  /** そのページで再生されたボイス情報（バックログからの再再生用）。 */
  voice?: VoiceCue;
  /** 多言語翻訳済みの話者表示名（表示時は `speaker` より優先）。 */
  label?: string;
  /** 同時発話した追加話者一覧（2 つ目以降のボイスの `who`。`entryName` で名前欄と同じ形式に連結する）。 */
  with?: CoSpeaker[];
  /** 選択した選択肢の記録エントリか（`parts` に選択文言が入る）。 */
  choice?: true;
  /** このページから再開するための完全セーブデータ（バックログジャンプ用）。直近 `JUMP_KEEP` 件のみ保持し、スロット保存時は差分（`rewind`）へ変換する。 */
  resume?: SaveData;
  /** スロット保存用に圧縮されたベースセーブとの差分データ（ロード時に `resume` へ復元する）。 */
  rewind?: SaveDelta;
}

/** 複数話者の同時発話ページにおける表示名の連結文字列を返す（英語表示時は `" & "`、その他は `"、"`）。 */
export function joinSpeakerNames(names: readonly string[]): string {
  const english = typeof document !== "undefined" && (document.documentElement.lang || "").toLowerCase().startsWith("en");
  return names.filter((n) => n !== "").join(english ? " & " : "、");
}

/** バックログに表示する話者名を返す（翻訳済み名と同時発話者を名前欄と同形式で連結。地の文は `null`）。 */
export function entryName(e: Pick<LogEntry, "speaker" | "label" | "with">): string | null {
  const main = e.label ?? e.speaker;
  if (!e.with?.length) return main;
  return joinSpeakerNames([main ?? "", ...e.with.map((w) => w.label ?? w.speaker)]) || null;
}

/** ボイス再生に関与した全話者識別子を抽出する（メイン話者または `voice.who` と同時再生ボイスの `who`。設定画面のキャラ別音量一覧に使用）。 */
export function voiceSpeakers(voice: VoiceCue | undefined, speaker: string | null): string[] {
  if (!voice) return [];
  const all = [voice.who ?? speaker, ...(voice.also ?? []).map((c) => c.who ?? null)];
  return [...new Set(all.filter((w): w is string => w !== null && w !== ""))];
}

/** バックログからジャンプ再開可能な最大保持ページ数（完全セーブデータを保持するため直近分に制限）。 */
export const JUMP_KEEP = 100;
/** セーブスロット内に差分形式で同梱する巻き戻し可能ページ数（ロード直後でもロールバックやバックログジャンプを可能にする）。 */
export const REWIND_IN_SAVE = 20;

/**
 * バックログ（履歴）管理クラス。ページごとに話者と本文を蓄積し、上限超過時は古いエントリから破棄する。
 * セーブ時には `SlotRecord.log` として末尾の一部が保存される（`SaveData` 本体には含めない）。
 */
export class Backlog {
  private list: LogEntry[] = [];
  /** ロード直後フラグ。直後に表示される最初のページが履歴末尾と同一位置であれば、重複追加せず末尾エントリを置き換える。 */
  private resuming = false;
  /** `true` の間は新規ページや選択肢を履歴に記録しない（`@backlog off`）。 */
  paused = false;

  constructor(readonly limit = 300) {}

  get entries(): readonly LogEntry[] {
    return this.list;
  }

  /** 現在表示中（末尾）の履歴エントリを返す。 */
  get current(): LogEntry | null {
    return this.list.at(-1) ?? null;
  }

  clear(): void {
    this.list = [];
    this.resuming = false;
  }

  /**
   * セーブスロットの履歴データを復元する。直後に同一ページが再表示された場合は末尾を上書きする。
   * `base`（スロット本体のセーブデータ）が渡された場合は差分（`rewind`）から再開用 `resume` を復元する（旧形式セーブでは復元せずジャンプ不可となる）。
   */
  restore(entries: readonly LogEntry[] | undefined, base?: SaveData): void {
    this.list = (entries ?? []).filter(isEntry).slice(-this.limit).map((e) => {
      const { rewind, resume: _, ...entry } = structuredClone(e);
      const resume = rewind && base ? unpackSave(base, rewind) : null;
      return resume ? { ...entry, resume } : entry;
    });
    this.resuming = this.list.length > 0;
  }

  page(speaker: string | null, at: { file: string; line: number }, voice?: VoiceCue, label?: string, together?: readonly CoSpeaker[]): void {
    if (this.paused) return;
    const last = this.list.at(-1);
    if (this.resuming && last && last.at.file === at.file && last.at.line === at.line) this.list.pop();
    this.resuming = false;
    this.list.push({ speaker, at: { ...at }, parts: [], ...(voice ? { voice: { ...voice } } : {}), ...(label ? { label } : {}), ...(together?.length ? { with: together.map((w) => ({ ...w })) } : {}) });
    if (this.list.length > this.limit) this.list.splice(0, this.list.length - this.limit);
  }

  text(text: string, ruby: string | null, style: TextStyle): void {
    if (this.paused) return;
    const entry = this.list.at(-1);
    if (!entry) return;
    const part: LogPart = { text };
    if (ruby !== null) part.ruby = ruby;
    if (style.bold) part.bold = true;
    if (style.italic) part.italic = true;
    if (style.color) part.color = style.color;
    if (style.emphasis) part.emphasis = true;
    if (style.image) {
      part.text = "";
      part.image = style.image;
      if (style.imageHeight) part.imageHeight = style.imageHeight;
    }
    entry.parts.push(part);
  }

  br(): void {
    if (this.paused) return;
    this.list.at(-1)?.parts.push({ br: true });
  }

  /** ページ途中で再生されたボイス情報を現在の履歴エントリへ紐づける（複数回呼ばれた場合は後勝ち）。 */
  voice(cue: VoiceCue): void {
    if (this.paused) return;
    const entry = this.list.at(-1);
    if (entry) entry.voice = { ...cue };
  }

  /** 本文表示とは独立して履歴テキストを追加する（`@backlog-add`）。`join: true` の場合は直前エントリへ追記する。 */
  add(text: string, join: boolean, at: { file: string; line: number }): void {
    const last = this.list.at(-1);
    if (join && last) last.parts.push({ text });
    else this.list.push({ speaker: null, at: { ...at }, parts: [{ text }] });
    if (this.list.length > this.limit) this.list.splice(0, this.list.length - this.limit);
  }

  /** 選択された選択肢を履歴へ追加する（`ui.backlogChoices` 用。`@backlog off` 中は記録しない）。 */
  choice(text: string, at: { file: string; line: number }): void {
    if (this.paused || text === "") return;
    this.list.push({ speaker: null, at: { ...at }, parts: [{ text }], choice: true });
    if (this.list.length > this.limit) this.list.splice(0, this.list.length - this.limit);
  }

  /** 現在ページの履歴エントリにジャンプ再開用セーブデータを付与し、`JUMP_KEEP` 件を超えた古いエントリからは削除する。 */
  attachResume(save: SaveData): void {
    const entry = this.list.at(-1);
    if (!entry || this.paused) return;
    entry.resume = save;
    const old = this.list.length - JUMP_KEEP - 1;
    if (old >= 0) delete this.list[old]!.resume;
  }

  /** 履歴配列をそのままセットし直す（バックログジャンプや「前の選択肢へ」実行時。ジャンプ先ページ自体は再実行時に改めて積まれる）。 */
  restoreKeeping(entries: readonly LogEntry[]): void {
    this.list = [...entries];
    this.resuming = false;
  }

  /** `index` より前の履歴のみを残して以降を切り捨てる（バックログジャンプ時用）。 */
  truncate(index: number): void {
    this.list = this.list.slice(0, index);
    this.resuming = false;
  }

  /**
   * セーブスロット保存用に末尾 `count` 件の履歴を切り出す。再開用セーブデータは直近 `rewind` 件のみ `base` との差分（`SaveDelta`）に変換して格納する。
   */
  tail(count: number, rewind = 0, base?: SaveData): LogEntry[] {
    const list = this.list.slice(-count);
    const from = list.length - rewind;
    return list.map(({ resume, rewind: _, ...e }, i) => {
      const entry: LogEntry = structuredClone(e);
      if (resume && base && i >= from) entry.rewind = packSave(base, resume);
      return entry;
    });
  }
}

/** ルビを除き改行を空白に置換したプレーンテキストを返す（セーブスロット見出しやオート送り待機時間の計算用）。 */
export function plainText(entry: LogEntry | null): string {
  if (!entry) return "";
  return entry.parts.map((p) => ("br" in p ? " " : p.text)).join("");
}

/**
 * TTS 読み上げ用のテキストを生成する。ルビ付き語はルビ側の読みを使用する（傍点代わりの記号のみのルビは親文字をそのまま使う）。
 */
export function spokenText(entry: LogEntry | null): string {
  if (!entry) return "";
  return entry.parts.map((p) => ("br" in p ? " " : p.ruby && !/^[\s・･.·]*$/.test(p.ruby) ? p.ruby : p.text)).join("");
}

function isEntry(e: unknown): e is LogEntry {
  if (!e || typeof e !== "object") return false;
  const o = e as Partial<LogEntry>;
  return Array.isArray(o.parts) && !!o.at && typeof o.at.file === "string" && typeof o.at.line === "number" && (o.speaker === null || typeof o.speaker === "string");
}
