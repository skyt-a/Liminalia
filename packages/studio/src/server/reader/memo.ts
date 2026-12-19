import { readFileSync, renameSync, writeFileSync } from "node:fs";

/**
 * AI テストプレイの読書メモ管理（読者がプレイ中に蓄積する手がかりや作中事実。追加・編集・削除に対応）。
 * MCP ツール（`memo-mcp.mjs`）を利用可能なセッションでは問い合わせ前にファイルへ書き出し、応答確定後に読み戻す。ツール非対応セッションでは JSON 応答フィールド
 * （`memo`・`memo_edit`・`memo_drop`）で同等の操作を受け付ける。マスターはこの `MemoBook` が保持し、失敗・中断ターンでファイルに書かれた変更は破棄する。
 */

/** 読書メモ 1 件。`id` は通し番号（削除しても再利用しない）、`page` は記録時点で読了していたページ番号。 */
export interface ReadMemo {
  id: number;
  page: number;
  text: string;
}

/** テストプレイ履歴に残す読書メモの編集イベント。`page` は操作時点の読了ページ番号、`before` は編集・削除前のテキスト。 */
export interface ReadMemoEdit {
  op: "add" | "edit" | "remove";
  id: number;
  page: number;
  text?: string;
  before?: string;
}

/** 読書メモ MCP サーバーが公開するツール名一覧（`memo-mcp.mjs`）。 */
export const MEMO_TOOLS = ["memo_list", "memo_add", "memo_edit", "memo_remove"] as const;
/** 読書メモ MCP サーバーの登録名。 */
export const MEMO_MCP = "reader_memo";

/** 保持する最大メモ件数（超過時は古いものから削除）と 1 件あたりの最大文字数。 */
const KEEP = 400;
const TEXT_MAX = 200;

const clean = (t: unknown): string => (typeof t === "string" ? t.replace(/\s+/g, " ").trim().slice(0, TEXT_MAX) : "");

export class MemoBook {
  items: ReadMemo[];
  log: ReadMemoEdit[];
  private next: number;

  constructor(items: readonly ReadMemo[] = [], log: readonly ReadMemoEdit[] = []) {
    this.items = items.map((m) => ({ ...m }));
    this.log = log.map((e) => ({ ...e }));
    this.next = Math.max(0, ...this.items.map((m) => m.id), ...this.log.map((e) => e.id)) + 1;
  }

  add(page: number, text: string): void {
    const t = clean(text);
    if (!t) return;
    const m = { id: this.next++, page, text: t };
    this.items.push(m);
    this.log.push({ op: "add", id: m.id, page, text: t });
    this.trim();
  }

  edit(page: number, id: number, text: string): void {
    const t = clean(text);
    const m = this.items.find((x) => x.id === id);
    if (!m || !t || m.text === t) return;
    this.log.push({ op: "edit", id, page, text: t, before: m.text });
    m.text = t;
  }

  remove(page: number, id: number): void {
    const i = this.items.findIndex((x) => x.id === id);
    if (i < 0) return;
    const [m] = this.items.splice(i, 1);
    this.log.push({ op: "remove", id, page, before: m!.text });
  }

  /** JSON 応答に含まれるメモ変更指示（追加 `memo`・編集 `memo_edit`・削除 `memo_drop`）を適用する。 */
  applyAnswer(page: number, raw: Record<string, unknown>): void {
    for (const t of Array.isArray(raw.memo) ? raw.memo.slice(0, 5) : []) if (typeof t === "string") this.add(page, t);
    for (const e of Array.isArray(raw.memo_edit) ? raw.memo_edit.slice(0, 10) : []) {
      const v = e as Record<string, unknown> | null;
      if (v && typeof v.id === "number" && typeof v.text === "string") this.edit(page, v.id, v.text);
    }
    for (const id of Array.isArray(raw.memo_drop) ? raw.memo_drop.slice(0, 10) : []) if (typeof id === "number") this.remove(page, id);
  }

  /** MCP サーバーが参照する一時ファイルへ現在のメモ状態を書き出す（`page` は現在の読了ページ番号）。 */
  writeFile(path: string, page: number): void {
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify({ page, next: this.next, memo: this.items, log: [] }));
    renameSync(tmp, path);
  }

  /** MCP サーバー側で更新された一時ファイルを読み戻して反映する（正常応答を受信したターンのみ呼ぶ）。 */
  readBack(path: string): void {
    let v: { next?: unknown; memo?: unknown; log?: unknown };
    try {
      v = JSON.parse(readFileSync(path, "utf8")) as typeof v;
    } catch {
      // ファイルを読み取れない場合は当該ターンの MCP 経由の変更を無視する
      return;
    }
    const items = (Array.isArray(v.memo) ? v.memo : []).flatMap((x: unknown) => {
      const m = x as Record<string, unknown> | null;
      const text = clean(m?.text);
      return m && typeof m.id === "number" && typeof m.page === "number" && text ? [{ id: m.id, page: m.page, text }] : [];
    });
    const log = (Array.isArray(v.log) ? v.log : []).flatMap((x: unknown) => {
      const e = x as Record<string, unknown> | null;
      if (!e || (e.op !== "add" && e.op !== "edit" && e.op !== "remove") || typeof e.id !== "number" || typeof e.page !== "number") return [];
      return [{ op: e.op, id: e.id, page: e.page, ...(typeof e.text === "string" ? { text: clean(e.text) } : {}), ...(typeof e.before === "string" ? { before: clean(e.before) } : {}) } as ReadMemoEdit];
    });
    this.items = items;
    this.log.push(...log);
    if (typeof v.next === "number" && v.next > this.next) this.next = v.next;
    this.trim();
  }

  /** プロンプト埋め込み用に最新のメモから文字数上限まで整形する（古いメモを省略した場合は注記を添え、0 件なら空文字を返す）。 */
  text(max: number, tools = false): string {
    const picked: string[] = [];
    let size = 0;
    for (let i = this.items.length - 1; i >= 0; i--) {
      const m = this.items[i]!;
      const line = `- #${m.id} ［${m.page}］${m.text}`;
      if (size + line.length > max && picked.length > 0) break;
      picked.unshift(line);
      size += line.length + 1;
    }
    if (picked.length === 0) return "";
    const skipped = picked.length < this.items.length ? (tools ? "（新しいものだけ。ほかは memo_list で引けます）" : "（古いものは省きました）") : "";
    return `あなたの読書メモ${skipped}:\n${picked.join("\n")}`;
  }

  private trim(): void {
    if (this.items.length > KEEP) this.items.splice(0, this.items.length - KEEP);
  }
}

/** 編集イベント列を指定ページ `page` までリプレイし、その時点の読書メモ状態を復元する（テストプレイ再開時の巻き戻し用）。 */
export function memoUpto(log: readonly ReadMemoEdit[], page: number): { memo: ReadMemo[]; log: ReadMemoEdit[] } {
  const kept = log.filter((e) => e.page <= page);
  const memo: ReadMemo[] = [];
  for (const e of kept) {
    if (e.op === "add" && e.text !== undefined) {
      memo.push({ id: e.id, page: e.page, text: e.text });
      if (memo.length > KEEP) memo.shift();
    } else if (e.op === "edit" && e.text !== undefined) {
      const m = memo.find((x) => x.id === e.id);
      if (m) m.text = e.text;
    } else if (e.op === "remove") {
      const i = memo.findIndex((x) => x.id === e.id);
      if (i >= 0) memo.splice(i, 1);
    }
  }
  return { memo, log: kept.map((e) => ({ ...e })) };
}
