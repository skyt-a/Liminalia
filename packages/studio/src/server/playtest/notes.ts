import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { PlaytestChoice, PlaytestHandoff, PlaytestReaction, PlaytestRun } from "@liminalia/editor/playtest-types";
import { writeAtomic } from "../versions.ts";

/**
 * AI テストプレイの蓄積型読書ノート（`.liminalia/playtest-notes/<id>.md`）。
 *
 * セッション引き継ぎのたびにプロンプト上の要約だけを再帰的に圧縮し続けると、長編では伝言ゲームのように序盤の記憶が抜け落ちていく。
 * 引き継ぎ区間ごとのあらすじ・選んだ選択肢・主な反応・未解決の予想を Markdown ファイルへ時系列で追記蓄積することで:
 * 1) セッション引き継ぎ時に序盤〜終盤の一貫した文脈を維持しやすくし、
 * 2) テストプレイ完了後の AI 読者チャットや多観点シナリオ評価へ正確なプレイ記憶を渡せるようにする。
 */

export const PLAYTEST_NOTES_DIR = join(".liminalia", "playtest-notes");

const REACTION_JA: Record<string, string> = {
  moved: "感動",
  funny: "笑い",
  surprised: "驚き",
  bored: "退屈",
  confused: "分かりにくい",
  odd: "違和感",
  guess: "予想",
  guessed: "答え合わせ",
};

/** 読書ノートファイルの保存パスを返す（ID は安全なファイル名文字にサニタイズ）。 */
export function playtestNotePath(root: string, id: string): string {
  const safe = id.replace(/[^\w-]/g, "_");
  return join(root, PLAYTEST_NOTES_DIR, `${safe}.md`);
}

/** 読者の反応 1 件を Markdown の 1 行に整形する。 */
function formatReaction(r: PlaytestReaction): string {
  const label = REACTION_JA[r.kind] ?? r.kind;
  const hit = r.kind === "guessed" && r.hit !== undefined ? (r.hit ? "・当たり" : "・外れ") : "";
  return `- [p.${r.page} ${label}${hit}] ${r.text}`;
}

/** 選択結果 1 件を Markdown の 1 行に整形する。 */
function formatChoice(c: PlaytestChoice): string {
  const picked = c.options[c.picked] ?? `#${c.picked + 1}`;
  const reason = c.reason ? `（理由: ${c.reason}）` : "";
  return `- [p.${c.after} 選択] 「${picked}」${reason}`;
}

/**
 * `PlaytestRun` レコードから区間ごとに整理された読書ノート（Markdown）を生成する。
 * セッション引き継ぎが発生しなかった短編や、ノートファイル導入以前の既存レコードからも生成可能。
 */
export function buildPlaytestNotes(run: Pick<PlaytestRun, "id" | "start" | "entry" | "persona" | "status" | "pages" | "reactions" | "choices" | "handoffs" | "retries" | "ending" | "final" | "memo">): string {
  const lines: string[] = [];
  const totalPages = run.pages.at(-1)?.n ?? run.pages.length;
  lines.push(`# AI テストプレイ読書ノート (${run.id})`);
  lines.push("");
  lines.push(`- 読者像: ${run.persona}`);
  lines.push(`- 開始位置: ${run.entry ? "はじめから" : run.start}`);
  lines.push(`- 読んだページ数: ${totalPages} ページ`);
  if (run.ending) lines.push(`- 結末: ${run.ending.title ? `${run.ending.title} (${run.ending.kind})` : run.ending.kind}`);
  lines.push("");

  const handoffs = run.handoffs ?? [];
  if (handoffs.length > 0) {
    lines.push("## 区間ごとの記録");
    lines.push("");
    let prevPage = 0;
    for (let i = 0; i < handoffs.length; i++) {
      const h = handoffs[i]!;
      lines.push(`### 第 ${i + 1} 区間（${prevPage + 1}〜${h.after} ページ）`);
      if (h.summary) lines.push(`あらすじ: ${h.summary}`);
      if (h.feeling) lines.push(`この時点の気持ち: ${h.feeling}`);
      const segChoices = run.choices.filter((c) => c.after > prevPage && c.after <= h.after);
      if (segChoices.length > 0) {
        lines.push("選んだ選択肢:");
        for (const c of segChoices.slice(-8)) lines.push(formatChoice(c));
      }
      const segReactions = run.reactions.filter((r) => r.page > prevPage && r.page <= h.after);
      if (segReactions.length > 0) {
        lines.push(`主な反応（全 ${segReactions.length} 件から抜粋）:`);
        // 指摘・感動・驚き・予想を優先して区間内から最大 8 件の代表反応を抜粋する
        const picked = pickRepresentativeReactions(segReactions, 8);
        for (const r of picked) lines.push(formatReaction(r));
      }
      if (h.best) lines.push(`良かった所候補: [p.${h.best.page}] ${h.best.why}`);
      if (h.worst) lines.push(`気になった所候補: [p.${h.worst.page}] ${h.worst.why}`);
      lines.push("");
      prevPage = h.after;
    }
    // 最後のセッション引き継ぎ以降に記録された選択肢と反応を追記する
    const tailChoices = run.choices.filter((c) => c.after > prevPage);
    const tailReactions = run.reactions.filter((r) => r.page > prevPage);
    if (tailChoices.length > 0 || tailReactions.length > 0) {
      lines.push(`### 終盤区間（${prevPage + 1}〜${totalPages} ページ）`);
      if (tailChoices.length > 0) {
        lines.push("選んだ選択肢:");
        for (const c of tailChoices.slice(-10)) lines.push(formatChoice(c));
      }
      if (tailReactions.length > 0) {
        lines.push(`主な反応（全 ${tailReactions.length} 件から抜粋）:`);
        for (const r of pickRepresentativeReactions(tailReactions, 12)) lines.push(formatReaction(r));
      }
      lines.push("");
    }
    const lastGuesses = handoffs.at(-1)?.guesses ?? [];
    if (lastGuesses.length > 0) {
      lines.push("## 未解決の予想");
      for (const g of lastGuesses) lines.push(`- ${g}`);
      lines.push("");
    }
  } else {
    // セッション引き継ぎが発生しなかった短編・中編向けの出力
    if (run.choices.length > 0) {
      lines.push("## 選んだ選択肢");
      for (const c of run.choices) lines.push(formatChoice(c));
      lines.push("");
    }
    if (run.reactions.length > 0) {
      lines.push(`## 読みながらの反応（全 ${run.reactions.length} 件）`);
      for (const r of pickRepresentativeReactions(run.reactions, 40)) lines.push(formatReaction(r));
      lines.push("");
    }
  }

  // AI 読者が記録した読書メモ（手がかりや作中事実）
  if (run.memo && run.memo.length > 0) {
    lines.push(`## 読書メモ（全 ${run.memo.length} 件）`);
    for (const m of run.memo) lines.push(`- #${m.id} [p.${m.page}] ${m.text}`);
    lines.push("");
  }

  // 反応種別ごとの件数集計
  if (run.reactions.length > 0) {
    const counts = new Map<string, number>();
    for (const r of run.reactions) counts.set(r.kind, (counts.get(r.kind) ?? 0) + 1);
    lines.push("## 反応の集計");
    lines.push([...counts.entries()].map(([k, n]) => `${REACTION_JA[k] ?? k}: ${n}件`).join(" / "));
    lines.push("");
  }

  if (run.final) {
    lines.push("## 読み終えた感想");
    if (run.final.overall) lines.push(run.final.overall);
    if (run.final.best) lines.push(`- いちばん良かった所: [p.${run.final.best.page}] ${run.final.best.why}`);
    if (run.final.worst) lines.push(`- いちばん気になった所: [p.${run.final.worst.page}] ${run.final.worst.why}`);
    if (run.final.recommend !== null) lines.push(`- おすすめ度: ${run.final.recommend} / 4`);
    lines.push("");
  }

  return lines.join("\n").trimEnd() + "\n";
}

/** 反応リストから種別と時系列（序盤・中盤・終盤）が偏らないよう均等サンプリングして代表項目を抽出する。 */
function pickRepresentativeReactions(list: readonly PlaytestReaction[], max: number): PlaytestReaction[] {
  if (list.length <= max) return [...list];
  const out: PlaytestReaction[] = [];
  for (let i = 0; i < max; i++) {
    const idx = Math.round((i * (list.length - 1)) / (max - 1));
    const item = list[idx]!;
    if (!out.includes(item)) out.push(item);
  }
  return out;
}

/** 読書ノートを `.liminalia/playtest-notes/<id>.md` に書き出す。 */
export function writePlaytestNotes(root: string, run: PlaytestRun): string {
  const path = playtestNotePath(root, run.id);
  mkdirSync(join(root, PLAYTEST_NOTES_DIR), { recursive: true });
  const content = buildPlaytestNotes(run);
  writeAtomic(path, content);
  return content;
}

/** 保存済みの読書ノートを読み取る（ファイルが存在しない場合は `run` から動的生成して後方互換を保つ）。 */
export function readOrBuildPlaytestNotes(root: string, run: PlaytestRun, maxChars = 28_000): string {
  const path = playtestNotePath(root, run.id);
  let text: string;
  if (existsSync(path)) {
    try {
      text = readFileSync(path, "utf8");
    } catch {
      // ファイル読み取りに失敗した場合はレコードから再生成する
      text = buildPlaytestNotes(run);
    }
  } else {
    text = buildPlaytestNotes(run);
  }
  if (text.length <= maxChars) return text;
  // 文字数上限を超える場合は先頭（基本情報・序盤）と末尾（終盤・集計・総評）を優先して残す
  const head = Math.floor(maxChars * 0.35);
  const tail = maxChars - head - 40;
  return `${text.slice(0, head)}\n\n...（中略）...\n\n${text.slice(-tail)}`;
}

/** テストプレイ記録の削除時に紐づく読書ノートファイルも削除する。 */
export function removePlaytestNotes(root: string, id: string): void {
  const path = playtestNotePath(root, id);
  try {
    rmSync(path, { force: true });
  } catch {
    // ファイルが存在しない場合は無視する
  }
}

/**
 * 蓄積された引き継ぎ履歴配列から、新規セッション冒頭に渡す引き継ぎテキストを組み立てる。
 * 過去の全区間を時系列で維持しつつ直近の感情・未解決の予想・ベスト/ワースト箇所を添えることで、多数回の引き継ぎ後も序盤の文脈劣化を抑える。
 */
export function buildAccumulatedHandoff(handoffs: readonly PlaytestHandoff[], after: number, maxChars = 10_000): string {
  if (handoffs.length === 0) return "";
  const latest = handoffs.at(-1)!;
  const lines: string[] = [
    `これまでの続きです。あなたはこのゲームを${after > 0 ? ` ${after} ページまで` : ""}読み、ここまでの読書ノートに以下を蓄積しています。`,
  ];
  if (handoffs.length === 1) {
    if (latest.summary) lines.push(`あらすじ: ${latest.summary}`);
  } else {
    lines.push("ここまでの時系列あらすじ:");
    let prev = 0;
    const entries = handoffs.map((h, i) => {
      const range = `${prev + 1}〜${h.after}ページ`;
      prev = h.after;
      return `${i + 1}. [${range}] ${h.summary}`;
    });
    // 文字数上限に収まらない場合は古い区間の要約から順に短縮する
    let total = entries.reduce((n, s) => n + s.length, 0);
    if (total <= maxChars) {
      lines.push(...entries);
    } else {
      const budget = Math.max(120, Math.floor(maxChars / entries.length));
      for (const e of entries) lines.push(e.length > budget ? `${e.slice(0, budget)}…` : e);
    }
  }
  if (latest.feeling) lines.push(`現在の気持ち: ${latest.feeling}`);
  if (latest.guesses.length > 0) lines.push("まだ答えの出ていない予想:", ...latest.guesses.map((g) => `- ${g}`));
  if (latest.best) lines.push(`ここまでで良かったページ: ［${latest.best.page}］${latest.best.why}`);
  if (latest.worst) lines.push(`ここまでで良くなかったページ: ［${latest.worst.page}］${latest.worst.why}`);
  return lines.join("\n");
}
