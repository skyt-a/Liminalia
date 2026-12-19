import { classifyLines } from "@liminalia/editor/lines";
import { loadContext } from "../context.ts";
import { findReach, readProjectScripts, reachPlace, type ReachResult } from "./reach.ts";

/**
 * lim context [プロジェクト] <ファイル:行|ファイル#ラベル> [--before 40] [--after 40] [--json]
 *
 * AI にシナリオの特定箇所を修正させる際に渡すコンテキスト情報を抽出する。プロジェクト内の事実（シナリオ本文と lim reach の到達ルート）のみを集め、推測は含めない。
 * - scene: 対象行を含むシーン（直前のラベルから次のラベルまで。長い場合は before / after の行数で切り詰める）
 * - route: 対象行へ到達する代表的なルート（選択した選択肢の履歴）と到達時点の変数状態（lim reach と同等。未到達の場合はその理由）
 * - speakers: そのシーンの発話キャラクターおよび @chara で登場するキャラクター（cast.json の定義情報）
 * 各キャラクターがその時点で何を知っているかといった作中知識の境界は静的・動的解析だけでは決定できないため出力しない（必要に応じて設定資料を作者が渡す）。
 */
export interface SceneContext {
  file: string;
  line: number;
  label: string | null;
  scene: { from: number; to: number; text: string };
  route: Pick<ReachResult, "found" | "reason" | "choices" | "variables"> | null;
  speakers: string[];
  appearing: string[];
}

const REACH_BUDGET_MS = 15_000;

export async function sceneContext(dir: string, place: string, o: { before?: number; after?: number } = {}): Promise<SceneContext> {
  const ctx = await loadContext(dir);
  const p = readProjectScripts(ctx);
  const at = reachPlace(place, p);
  if ("problem" in at) throw new Error(at.problem === "missing" ? `${place} が見つかりません` : at.problem === "outside" ? `${at.file}.lim は ${at.lines} 行までです` : `${at.file}.lim の ${at.line} 行目より後に文がありません`);
  const { file, line } = at;
  const text = p.texts.get(file) ?? "";
  const lines = text.split("\n");
  const table = classifyLines(lines, ctx.cast.speakers);
  let from = 1;
  let label: string | null = null;
  for (let l = Math.min(line, table.length); l >= 1; l--) {
    const info = table[l - 1]!;
    if (info.kind === "label" && info.name && !info.inDefine) {
      from = l;
      label = info.name;
      break;
    }
  }
  let to = lines.length;
  for (let l = line + 1; l <= table.length; l++) {
    const info = table[l - 1]!;
    if (info.kind === "label" && info.name && !info.inDefine) {
      to = l - 1;
      break;
    }
  }
  from = Math.max(from, line - (o.before ?? 40));
  to = Math.min(to, line + (o.after ?? 40));
  const speakers = new Set<string>();
  const appearing = new Set<string>();
  for (let l = from; l <= to; l++) {
    const info = table[l - 1];
    if (info?.kind === "say" && info.name) speakers.add(info.name);
    const m = /^\s*@chara\s+(\S+)/.exec(lines[l - 1] ?? "");
    if (m) appearing.add(m[1]!);
  }
  // ルート探索に失敗した場合（タイムアウトなど）でもシーン情報は返す
  const r = await findReach(ctx, p, `${file}:${line}`, REACH_BUDGET_MS).catch(() => null);
  return {
    file,
    line,
    label,
    scene: { from, to, text: lines.slice(from - 1, to).join("\n") },
    route: r ? { found: r.found, ...(r.reason ? { reason: r.reason } : {}), choices: r.choices, variables: r.variables } : null,
    speakers: [...speakers],
    appearing: [...appearing],
  };
}

/** 人間および AI が読みやすい Markdown 形式に整形する。 */
export function contextMarkdown(c: SceneContext): string {
  const out = [`# ${c.file}.lim:${c.line}${c.label ? `（#${c.label}）` : ""}`, ""];
  out.push(`## シーン（${c.scene.from}〜${c.scene.to} 行）`, "", "```lim", c.scene.text, "```", "");
  if (c.speakers.length > 0 || c.appearing.length > 0) out.push(`話す人: ${c.speakers.join("、") || "なし"}`, `登場する人: ${c.appearing.join("、") || "なし"}`, "");
  out.push("## 届く道筋", "");
  if (!c.route) out.push("探せませんでした。");
  else if (!c.route.found) out.push(c.route.reason === "unreachable" ? "どの道筋からも届きません。" : "時間内に道筋が見つかりませんでした。");
  else {
    if (c.route.choices.length === 0) out.push("選択肢を選ばずに届きます。");
    for (const ch of c.route.choices) out.push(`- ${ch.file}.lim:${ch.line} で「${ch.text}」を選ぶ（${ch.picked + 1}/${ch.count}）`);
    if (c.route.variables.length > 0) {
      out.push("", "届いた時点の変数:");
      for (const v of c.route.variables) out.push(`- ${v.path} = ${JSON.stringify(v.value)}${v.file ? `（${v.file}.lim:${v.line} で決まる）` : ""}`);
    }
  }
  return out.join("\n");
}

export async function runContext(dir: string, place: string | undefined, o: { json: boolean; before?: number; after?: number }): Promise<boolean> {
  if (!place) throw new Error("場所（ファイル:行 か ファイル#ラベル）を指定してください");
  const c = await sceneContext(dir, place, o);
  console.log(o.json ? JSON.stringify(c, null, 2) : contextMarkdown(c));
  return true;
}
