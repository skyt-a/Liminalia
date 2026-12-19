import type { AgentEvent, ApprovalOption, ChangedFile } from "@liminalia/editor/agent-types";
import { phoneAdoptable, phoneOptions, type PhoneApprovalContext } from "../../phone-agents.ts";
import type { AgentTaskView } from "../../protocol.ts";
import { S } from "../strings.ts";
import type { AgentAlert } from "./agent-alerts.ts";

/**
 * スマートフォン向けエージェント画面（client/phone-agents.tsx、docs/design/ai-mode.md 第 21 章）のヘッドレスモデル。
 * 応答可能な承認リクエストや適用可能な変更ファイルの判定は、サーバー側 API（server/phone-agents.ts）と共通のルール（src/phone-agents.ts）を使用する
 * （UI 側でのボタン無効化だけでなくサーバー API 側でも同一基準で拒否する）。
 */

/** 承認カードに表示する選択肢モデル。 */
export interface ApprovalChoices {
  /** スマートフォンからは応答不可の承認（コマンド実行や種別不明の承認）。ボタンを無効化しデスクトップ側での応答を案内する。 */
  macOnly: boolean;
  /** 1 回限りの許可オプション。 */
  allow: ApprovalOption | null;
  /** 拒否オプション。 */
  reject: ApprovalOption | null;
  /** 詳細テキストの行配列（空行は除外）。 */
  lines: string[];
}

/**
 * 承認リクエストに対する選択肢を構築する。セッション継続許可はモバイル画面には出さず、対象ファイルが特定でき作業コピー内に収まる承認
 * （編集はシナリオの .lim のみ、src/phone-agents.ts の phoneCanAnswer）のみ応答可能とする（サーバー側でも同一ルールで検証）。
 */
export function approvalChoices(ask: Pick<Extract<AgentEvent, { type: "approval" }>, "kind" | "paths" | "options" | "detail">, ctx: PhoneApprovalContext | null): ApprovalChoices {
  const options = phoneOptions(ask, ctx);
  const allow = options.find((o) => o.kind === "allow_once") ?? null;
  const reject = options.find((o) => o.kind === "reject_once") ?? options.find((o) => o.kind === "reject_always") ?? null;
  return { macOnly: !allow && !reject, allow, reject, lines: (ask.detail ?? "").split("\n").map((l) => l.trim()).filter(Boolean) };
}

/** コードファイルの拡張子パターン（ユーザー自身が内容を確認して手動反映する対象のため、デスクトップでも一括自動反映しない）。 */
const CODE_FILE = /\.(m?[jt]sx?|cjs)$/i;

/** レビュー一覧に表示する変更ファイル 1 件分の表示モデル。 */
export interface ReviewRow {
  path: string;
  kind: ChangedFile["kind"];
  added: number;
  removed: number;
  /** スマートフォンから直接反映可能な変更か（シナリオの追加・変更のみ）。 */
  phone: boolean;
  /** コードファイルか（デスクトップ版でも自動反映対象外）。 */
  code: boolean;
}

/** 変更ファイル一覧をモバイル反映可能なものとデスクトップ確認が必要なものに分類して返す。 */
export function reviewRows(changes: readonly ChangedFile[], scenario: string): ReviewRow[] {
  const phone = new Set(phoneAdoptable(changes, scenario).paths);
  return changes.map((c) => ({ path: c.path, kind: c.kind, added: c.added, removed: c.removed, phone: phone.has(c.path), code: CODE_FILE.test(c.path) }));
}

/** タスクイベント末尾の空でないアシスタント応答テキストを返す（前後の空白は除去、該当なしは空文字）。 */
export function lastMessage(task: Pick<AgentTaskView, "events">): string {
  for (let i = task.events.length - 1; i >= 0; i--) {
    const e = task.events[i]!;
    if (e.type === "message" && e.text.trim()) return e.text.trim();
  }
  return "";
}

/**
 * 受信したタスクレコードが保持中の同一タスクより古いか判定する（updated はサーバー側で更新のたびに採番される）。
 * 操作 API のレスポンスが WebSocket の進行通知より遅れて到着した場合に、古い状態で巻き戻さないために使用する。
 */
const older = (incoming: AgentTaskView, held: AgentTaskView): boolean => incoming.updated < held.updated;

/** 受信したタスクで同一 ID のエントリを更新する（未存在なら先頭に追加、保持中より古い場合は無視し、既存順序を維持する）。 */
export function upsertTask(tasks: readonly AgentTaskView[], task: AgentTaskView): AgentTaskView[] {
  const at = tasks.findIndex((t) => t.id === task.id);
  if (at < 0) return [task, ...tasks];
  return older(task, tasks[at]!) ? [...tasks] : tasks.map((t, i) => (i === at ? task : t));
}

/**
 * タスク一覧取得レスポンスと取得中に届いたリアルタイム更新をマージする。同一 ID は新しい方を採用し、
 * 取得中に新規追加されたタスク（fetched に未含有）は先頭に残しつつ fetched の並び順を維持する。
 */
export function mergeTasks(held: readonly AgentTaskView[], fetched: readonly AgentTaskView[]): AgentTaskView[] {
  const mine = new Map(held.map((t) => [t.id, t]));
  const ids = new Set(fetched.map((t) => t.id));
  const merged = fetched.map((t) => {
    const m = mine.get(t.id);
    return m && older(t, m) ? m : t;
  });
  return [...held.filter((t) => !ids.has(t.id)), ...merged];
}

// ---- 承認待ち・完了通知バナー表示ヘルパー ----

/** 通知に表示する依頼プロンプトの要約（1 行目の先頭 40 文字まで）。 */
export function shortPrompt(text: string): string {
  const line = text.trim().split("\n")[0] ?? "";
  return line.length > 40 ? `${line.slice(0, 40)}…` : line;
}

/** 承認リクエスト通知の本文テキストを生成する（タイトル＋詳細 1 行目の抜粋）。 */
export function approvalText(a: Extract<AgentAlert, { kind: "approval" }>): string {
  const e = a.task.events.find((x) => x.type === "approval" && x.id === a.approval);
  const detail = (e && e.type === "approval" ? (e.detail ?? "") : "").trim().split("\n")[0] ?? "";
  const text = detail ? `${a.title} ${detail}` : a.title;
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
}

/** 通知バナーの見出しを生成する。エージェント表示名は who 関数を通す（ブラインド比較グループでは匿名ラベル関数を渡す）。 */
export function alertHead(a: AgentAlert, who: (t: AgentTaskView) => string): string {
  if (a.kind === "approval") return S.agents.alerts.approval(who(a.task));
  const failed = a.tasks.filter((t) => t.status === "failed").length;
  if (a.tasks.length > 1) return failed > 0 ? S.agents.alerts.groupFailed(a.tasks.length, failed) : S.agents.alerts.group(a.tasks.length);
  const t = a.tasks[0]!;
  return t.status === "failed" ? S.agents.alerts.failed(who(t)) : t.changes.length > 0 ? S.agents.alerts.ready(who(t)) : S.agents.alerts.answered(who(t));
}

/**
 * 下部タブバー「その他」に表示するバッジ文字列。承認待ちタスク数と未確認完了タスク数の合計を返し、
 * エージェント画面を表示中または合計 0 件の場合は空文字（非表示）を返す。
 */
export function phoneBadgeText(waiting: number, unseen: number, onScreen: boolean): string {
  const n = waiting + unseen;
  return onScreen || n === 0 ? "" : String(n);
}
