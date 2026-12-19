import type { MapEdge, MapNode, Script, StoryMap } from "@liminalia/lang";
import { buildProgram, findRoute, Runtime, type RuntimeOptions } from "@liminalia/runtime";
import { formatPages } from "../reader/prompt.ts";
import { ReaderHost, type ReadPage } from "../reader/reader-host.ts";

/**
 * 「キャラクターに聞く」（登場人物本人の視点・口調で応答させるロールプレイ相談）のプロンプト構築とルート収集。
 * 読み取り専用の会話として、キャラクター設定・メモ・既存の台詞・指定場面までのプレイ順ストーリーのみを渡し、回答はその人物の台詞行として受け取る。
 */

export interface CharacterBrief {
  /** キャラクター ID（cast.json 上のキー）。 */
  id: string;
  /** 表示名（キャラクター ID と異なる場合のみ）。 */
  display?: string;
  /** 話者名一覧（.lim の台詞行で使われる表記）。 */
  speakers?: readonly string[];
  /** キャラクターメモ（Studio 上の設定メモ）。 */
  memo: string;
  /** 当該キャラクターの台詞一覧（場面指定がある場合はその時点までに登場する台詞のみ）。 */
  says: readonly { file: string; line: number; text: string }[];
  /** 指定場面までのプレイ順ストーリー履歴（場面未指定時は null）。 */
  story: readonly ReadPage[] | null;
}

/** プロンプトに含める最大文字数予算（台詞例は古い順・均等間引き、ストーリー履歴は直近優先で保持する）。 */
export const CHARACTER_BUDGET = { says: 8000, story: 24_000 };

/** 台詞一覧を文字数予算内に収めて整形する（超過時は全体に偏りが出ないよう均等に間引く）。 */
function saysSection(says: CharacterBrief["says"], budget: number): string {
  const all = says.map((s) => `${s.file}:${s.line} ${s.text.replace(/\s+/g, " ")}`);
  const total = all.reduce((n, l) => n + l.length + 1, 0);
  if (total <= budget) return all.join("\n");
  const step = total / budget;
  const kept: string[] = [];
  let used = 0;
  for (let i = 0; i < all.length && used < budget; i += Math.max(1, Math.floor(step))) {
    kept.push(all[i]!);
    used += all[i]!.length + 1;
  }
  return kept.join("\n");
}

/** ストーリー履歴を文字数予算内に収まるよう直近のページから逆順に採用して整形する。 */
function storySection(pages: readonly ReadPage[], budget: number, hasMemoryTool = false): string {
  const out: ReadPage[] = [];
  let used = 0;
  for (let i = pages.length - 1; i >= 0; i--) {
    const size = pages[i]!.text.length + 20;
    if (used + size > budget && out.length > 0) break;
    out.unshift(pages[i]!);
    used += size;
  }
  const cut =
    out.length < pages.length
      ? hasMemoryTool
        ? `（ここより前の ${pages.length - out.length} ページは省いています。過去の出来事・伏線・以前の発言に触れる前には search_memory / read_memory で確認してください）\n`
        : "（ここより前は省いています）\n"
      : "";
  return cut + formatPages(out);
}

/** キャラクターとして質問に応答する相談セッション用のシステム前置きを生成する。 */
export function characterInstructions(b: CharacterBrief, budget = CHARACTER_BUDGET, options?: { hasMemoryTool?: boolean }): string {
  const name = b.display ?? b.id;
  const speaker = b.speakers?.[0] ?? name;
  const lines = [
    `あなたは、ノベルゲームの登場人物「${name}」です。この作品の作者が、あなたに話を聞きに来ました。`,
    `${name}として、${name}の口調、言葉の選び方、考え方のまま答えてください。`,
    `- 基本は、${name}が話す言葉だけを書きます。地の文、ト書き、かぎかっこ、名前、{ } の書式（{click} など）は書きません。一つの台詞を一行にします。`,
    `- ただし、作者からシナリオの行を見せられて書き換え・言い換え・続きの追加などの修正案を提案するときだけは、${name}の返答のあとに \`\`\`lim の囲みを一つだけ書き、その中にそのままシナリオへ入れられる .lim 形式の案を書いてください（提案が不要な質問や感想だけのときは囲みを書きません）。`,
    `- \`\`\`lim の囲みの中は、話者名（例: \`${speaker}「…」\`）や元の行のコマンド・書式（{click} など）を保って書きます。`,
    b.story
      ? `- あなたが知っているのは、下の「これまでの話」で起きたことと、あなた自身のことだけです。この先に起きることは知りません。あなたが居合わせなかった場面のことも、人から聞いていなければ知りません。`
      : `- あなたが知っているのは、下の台詞と資料から分かることと、あなた自身のことだけです。`,
    "- 資料に無いことを聞かれたら、この人物らしく考えて答えてかまいません。ただし、資料と食い違うことは言いません。",
    "- 作者に気を遣って性格を変えたり、話を合わせたり、作者を褒めたりしません。この人物が言いそうにないことは言いません。言いたくないことは、この人物らしく濁します。",
    "- 台詞を見せられて「あなたらしいか」と聞かれたら、この人物として正直に答え、自分ならどう言うかを提案するときは、返答のあとに ```lim の囲みでそのまま使える形にして出します。",
    options?.hasMemoryTool
      ? "- 下の「これまでの話」は直近の抜粋です。それより前の出来事・伏線・他の人物との過去のやり取りや約束に触れるとき、または記憶が曖昧なときは、答える前に必ず search_memory / read_memory で自分の記憶を確認してから答えてください。ただし道具を使ったことやページ番号には触れず、自然に思い出したこととして話してください。作品の外のこと（あなたが AI であること、これがゲームであること）には触れず、ファイルを読んだりコマンドを動かしたりしません。"
      : "- 作品の外のこと（あなたが AI であること、これがゲームであること）には触れません。ファイルを読んだり、コマンドを動かしたりしません。",
    "",
    `## ${name}について`,
    `キャラクター ID: ${b.id}${b.display && b.display !== b.id ? `（表示名: ${b.display}）` : ""}${b.speakers && b.speakers.length > 0 ? `（話者名: ${b.speakers.join("、")}）` : ""}`,
  ];
  if (b.memo.trim()) lines.push(`メモ（作者の覚え書き）:\n${b.memo.trim()}`);
  lines.push("", `## ${name}の台詞（シナリオから。口調の手がかり）`, b.says.length > 0 ? saysSection(b.says, budget.says) : "（まだ台詞がありません）");
  if (b.story) lines.push("", "## これまでの話（遊ぶ順。［数字］はページの番号、〔 〕は画面で起きたこと）", b.story.length > 0 ? storySection(b.story, budget.story, options?.hasMemoryTool) : "（まだ何も起きていません）");
  return lines.join("\n");
}

/** キャラクターの視点・口調・指定時点までの記憶を保ったまま作業コピーを編集するタスク依頼用のシステム前置きを生成する。 */
export function characterTaskInstructions(b: CharacterBrief, budget = CHARACTER_BUDGET): string {
  const name = b.display ?? b.id;
  const speaker = b.speakers?.[0] ?? name;
  const lines = [
    `## キャラクター視点での編集依頼（${name}）`,
    `この依頼では、登場人物「${name}」の視点・口調・記憶を保ったまま、作者の依頼に従って作業コピーのシナリオや関連ファイルを編集してください。`,
    "守ること:",
    `- ${name}の台詞を書く・直すときは、下の台詞やメモに沿った口調・語彙・性格を保ち、話者名（例: \`${speaker}「…」\`）や元の行のコマンド・書式を崩さないでください。`,
    b.story
      ? `- ${name}がこの時点で知っているのは、下の「これまでの話」で起きたことと自分自身のことだけです。話の範囲より先に起きる出来事や、居合わせなかった場面の情報を先取りして台詞に混ぜないでください。`
      : `- ${name}の人物像や知識は、下の台詞とメモから分かる範囲を基準にしてください。`,
    "- 資料と食い違う設定や、この人物らしくない都合の良い発言は書かないでください。",
    "",
    `### ${name}について`,
    `キャラクター ID: ${b.id}${b.display && b.display !== b.id ? `（表示名: ${b.display}）` : ""}${b.speakers && b.speakers.length > 0 ? `（話者名: ${b.speakers.join("、")}）` : ""}`,
  ];
  if (b.memo.trim()) lines.push(`メモ（作者の覚え書き）:\n${b.memo.trim()}`);
  lines.push("", `### ${name}の台詞（シナリオから。口調の手がかり）`, b.says.length > 0 ? saysSection(b.says, budget.says) : "（まだ台詞がありません）");
  if (b.story) lines.push("", "### これまでの話（遊ぶ順。［数字］はページの番号、〔 〕は画面で起きたこと）", b.story.length > 0 ? storySection(b.story, budget.story, false) : "（まだ何も起きていません）");
  return lines.join("\n");
}

/** エージェントの応答テキストから純粋な台詞行リストを抽出する（空行・話者名接頭辞・括弧・箇条書き記号を除去）。names は対象キャラの表示名と話者名。 */
export function answerLines(answer: string, names: readonly string[]): string[] {
  const sorted = [...new Set(names)].filter(Boolean).sort((a, b) => b.length - a.length);
  return answer
    .split("\n")
    .map((l) => l.trim().replace(/^[-*]\s+/, ""))
    .filter((l) => l !== "")
    .map((l) => {
      const name = sorted.find((n) => l.startsWith(n));
      const named = name ? l.slice(name.length).replace(/^[：:]\s*/, "") : l;
      const m = /^「([\s\S]*)」$/.exec(named);
      return (m ? m[1]! : named).trim();
    })
    .filter((l) => l !== "");
}

/** 継続質問時に添付する過去の質疑ターン（新規セッション再作成時の履歴引き継ぎ用）。 */
export interface CharacterTurn {
  question: string;
  answer: readonly string[];
  lim?: string;
}

/**
 * 1 回分の質問プロンプトを組み立てる。対象行（shown）がある場合は、物語範囲外の行であってもユーザーが提示したテキストとして引用添付する。
 * セッション再作成時や他モデルからの引き継ぎ時は過去のやり取り（history）を先頭に添え、既存セッション継続中で引用もなければ質問文のみを返す。
 */
export function characterQuestion(o: { question: string; name: string; shown?: { file: string; from: number; to: number; text: string }; history?: readonly CharacterTurn[] }): string {
  const parts: string[] = [];
  if (o.history && o.history.length > 0) {
    const clip = (t: string, n: number) => (t.length <= n ? t : `${t.slice(0, n)}…`);
    const lines = o.history.flatMap((h) => {
      const reply = [h.answer.map((l) => `「${l}」`).join(""), h.lim ? `\`\`\`lim\n${h.lim}\n\`\`\`` : ""].filter(Boolean).join("\n");
      return [`作者: ${clip(h.question, 800)}`, `${o.name}: ${clip(reply, 1500)}`];
    });
    parts.push(`## これまでのやり取り\n${lines.join("\n").slice(-6000)}`);
  }
  if (o.shown) {
    const at = o.shown.to > o.shown.from ? `${o.shown.file}.lim ${o.shown.from}〜${o.shown.to} 行` : `${o.shown.file}.lim ${o.shown.from} 行`;
    parts.push(`## 作者が見せている行（${at}）\n${o.shown.text}`);
  }
  if (parts.length === 0) return o.question;
  parts.push(`## 作者の問い\n${o.question}`);
  return parts.join("\n\n");
}

/** ストーリー収集の停止位置（storyStop で算出）。該当行のインストラクションを実行する直前（初回到達時点）で停止する。 */
export interface StoryStop {
  file: string;
  line: number;
}

/**
 * スクリプト内でランタイムのインストラクションが生成される行番号一覧を昇順で返す（buildProgram と同一基準。分岐脱出用の内部 goto は枝先頭行が付いていても枝実行後に走るため除外）。
 */
function instructionLines(script: Script): number[] {
  const program = buildProgram(script);
  const lines = new Set<number>();
  for (const unit of [program.main, ...program.defines.values()]) for (const ins of unit.instructions) if (ins.op !== "goto") lines.add(ins.line);
  return [...lines].sort((a, b) => a - b);
}

/**
 * 指定されたシナリオ行をランタイム実行上の停止位置に変換する。その行自身、または同一ファイル内でそれ以降最初に現れるインストラクションの直前で止める
 * （空行・コメント・選択肢ラベル・`@else`・`@end` は直後のインストラクションへ進める）。後続にインストラクションが一切ない場合は null（到達不可）。
 */
export function storyStop(script: Script, line: number): StoryStop | null {
  const next = instructionLines(script).find((l) => l >= line);
  return next === undefined ? null : { file: script.file, line: next };
}

/** 現在の実行ステップ位置が指定した停止ポイントに一致するか判定する。 */
export const stopsAt = (stop: StoryStop, at: { file: string; line: number }): boolean => at.file === stop.file && at.line === stop.line;

/** StoryMap 上で指定ファイル・行を含むシーンノード（開始行が line 以下で最も後ろのラベル）を返す。 */
function mapNodeAt(map: StoryMap, file: string, line: number): MapNode | undefined {
  let hit: MapNode | undefined;
  for (const n of map.nodes) {
    if (n.file === file && n.line <= line && (!hit || n.line > hit.line)) hit = n;
  }
  return hit;
}

/** StoryMap の遷移エッジを逆方向に辿り、各ノードから目標シーンまでの最短ホップ数を算出する（選択肢探索の優先順位付け用）。 */
function distancesTo(map: StoryMap, goalId: string): Map<string, number> {
  const into = new Map<string, string[]>();
  for (const e of map.edges) {
    if (e.missing) continue;
    let list = into.get(e.to);
    if (!list) {
      list = [];
      into.set(e.to, list);
    }
    list.push(e.from);
  }
  const dist = new Map<string, number>([[goalId, 0]]);
  const queue = [goalId];
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]!;
    const d = dist.get(id)! + 1;
    for (const from of into.get(id) ?? []) {
      if (dist.has(from)) continue;
      dist.set(from, d);
      queue.push(from);
    }
  }
  return dist;
}

/**
 * 分岐マップ（StoryMap）から、開始ファイルから対象ファイルへ至る最短のファイル列（時系列順、対象ファイル自身を含む）を返す。
 * 開始ファイルから到達経路が見つからない場合は、対象ファイルへの流入エッジを逆向きに最大 6 ファイルまで遡る。
 */
export function ancestorFiles(map: StoryMap, start: string, targetFile: string): string[] {
  const startFile = start.split("#")[0] || start;
  const nodeFile = new Map(map.nodes.map((n) => [n.id, n.file]));
  const out = new Map<string, Set<string>>();
  const into = new Map<string, Set<string>>();
  for (const e of map.edges) {
    if (e.missing) continue;
    const from = nodeFile.get(e.from) ?? e.from.split("#")[0]!;
    const to = nodeFile.get(e.to) ?? e.to.split("#")[0]!;
    if (!from || !to || from === to) continue;
    if (!out.has(from)) out.set(from, new Set());
    out.get(from)!.add(to);
    if (!into.has(to)) into.set(to, new Set());
    into.get(to)!.add(from);
  }
  if (startFile === targetFile) return [targetFile];
  // startFile から targetFile への最短ファイル経路を BFS で探索する
  const prev = new Map<string, string | null>([[startFile, null]]);
  const queue = [startFile];
  for (let i = 0; i < queue.length; i++) {
    const cur = queue[i]!;
    if (cur === targetFile) {
      const path: string[] = [];
      for (let f: string | null | undefined = targetFile; f; f = prev.get(f)) path.push(f);
      return path.reverse();
    }
    for (const next of out.get(cur) ?? []) {
      if (prev.has(next)) continue;
      prev.set(next, cur);
      queue.push(next);
    }
  }
  // 順方向で見つからない場合は対象ファイルから流入元を逆向きに遡る
  const back: string[] = [targetFile];
  const seen = new Set([targetFile]);
  let cur = targetFile;
  for (let step = 0; step < 6; step++) {
    const parent = [...(into.get(cur) ?? [])].find((f) => !seen.has(f));
    if (!parent) break;
    seen.add(parent);
    back.push(parent);
    cur = parent;
  }
  return back.reverse();
}

/**
 * エントリポイントから停止位置（stop）へ到達する選択肢ルートを探索する（到達不能なら null）。
 * 通常のルート探索はページ表示・選択肢の直前でしか到達判定を行わないため、ステップ実行フック（step）で到達を記録して打ち切ることで後続に本文ページがない行への到達も検出する。
 * map を渡すとゴールに近い選択肢から優先的に探索する。
 */
export async function routeTo(o: {
  loadSource(file: string): Promise<string>;
  runtime: RuntimeOptions;
  start: string;
  stop: StoryStop;
  map?: StoryMap;
  signal?: AbortSignal;
}): Promise<{ picks: number[] } | null> {
  const goalNode = o.map ? mapNodeAt(o.map, o.stop.file, o.stop.line) : undefined;
  const dist = o.map && goalNode ? distancesTo(o.map, goalNode.id) : null;
  const choiceEdges = new Map<string, MapEdge[]>();
  if (o.map && dist) {
    for (const e of o.map.edges) {
      if (e.kind !== "choice" || e.missing) continue;
      let list = choiceEdges.get(e.from);
      if (!list) {
        list = [];
        choiceEdges.set(e.from, list);
      }
      list.push(e);
    }
  }
  let hit: number[] | null = null;
  await findRoute({
    loadSource: o.loadSource,
    runtime: o.runtime,
    start: o.start,
    ...(o.signal ? { signal: o.signal } : {}),
    ...(o.map && dist
      ? {
          order: (at, options, _w, targets) => {
            const from = mapNodeAt(o.map!, at.file, at.line)?.id;
            const edges = from ? (choiceEdges.get(from) ?? []) : [];
            const sameFile = at.file === o.stop.file;
            return options
              .map((text, i) => {
                const to = targets?.[i] ?? edges.find((x) => x.label === text)?.to;
                return { i, d: to ? (dist.get(to) ?? Infinity) : Infinity };
              })
              .sort((a, b) => {
                // ゴールへ到達不能な枝（Infinity）は常に後回しとし、同一ファイル内では記述順を維持、ファイル間遷移ではゴールへの最短距離を優先する
                const aReach = a.d < Infinity ? 0 : 1;
                const bReach = b.d < Infinity ? 0 : 1;
                if (aReach !== bReach) return aReach - bReach;
                return sameFile ? a.i - b.i : a.d - b.d || a.i - b.i;
              })
              .map((x) => x.i);
          },
        }
      : {}),
    step: (at, w) => {
      if (hit || !stopsAt(o.stop, at)) return;
      hit = w.choices.map((c) => c.picked);
      w.runtime.stop();
    },
    // 到達を記録したら次回の最初のページ判定で探索を完了させる
    reached: () => hit !== null,
  });
  return hit ? { picks: hit } : null;
}

/** エントリからの厳密なルート探索にかける時間上限（ミリ秒）。超過時は先祖ファイル列＋対象ファイルからの直接抽出へフォールバックする。 */
export const ROUTE_BUDGET_MS = 3_000;

/** シナリオ文字列からコメント・コマンド・ラベルを除いた本文行を ReadPage 配列として簡易抽出する。 */
function extractTextPages(file: string, raw: string, maxLine?: number): ReadPage[] {
  const pages: ReadPage[] = [];
  const lines = raw.split("\n");
  const end = maxLine === undefined ? lines.length : Math.min(lines.length, Math.max(0, maxLine));
  for (let i = 0; i < end; i++) {
    const trimmed = lines[i]!.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("@") || trimmed.startsWith("*") || trimmed.startsWith(">")) continue;
    pages.push({ n: pages.length + 1, file, line: i + 1, speaker: null, text: trimmed });
  }
  return pages;
}

/** 対象ファイル（および StoryMap 上の先祖ファイル群）から停止位置手前までの履歴を直接収集するフォールバック処理。 */
async function storyFromFile(o: {
  loadSource(file: string): Promise<string>;
  runtime: RuntimeOptions;
  start: string;
  stop: StoryStop;
  map?: StoryMap;
  signal?: AbortSignal;
}): Promise<ReadPage[]> {
  let targetPages: ReadPage[] = [];
  const fileBudget = AbortSignal.timeout(1_500);
  const fileSignal = o.signal ? AbortSignal.any([o.signal, fileBudget]) : fileBudget;
  const localRoute = await routeTo({ loadSource: o.loadSource, runtime: o.runtime, start: o.stop.file, stop: o.stop, ...(o.map ? { map: o.map } : {}), signal: fileSignal }).catch(() => {
    // 対象ファイル単体でのルート探索が失敗・中断された場合はテキスト直接抽出へフォールバックする
    return null;
  });
  if (o.signal?.aborted) return [];
  if (localRoute) {
    const picks = [...localRoute.picks];
    let arrived = false;
    const host = new ReaderHost({ loadSource: o.loadSource, maxPages: 50_000 }, { read: async () => undefined, choose: async () => picks.shift() ?? 0 }, { chunk: Number.POSITIVE_INFINITY });
    const runtime = new Runtime(host, {
      ...o.runtime,
      onError: "continue",
      onStep: (at) => {
        o.runtime.onStep?.(at);
        if (arrived || !stopsAt(o.stop, at)) return;
        arrived = true;
        runtime.stop();
      },
    });
    host.onLimit = () => runtime.stop();
    host.where = () => runtime.at;
    await runtime.start(o.stop.file);
    if (arrived) targetPages = host.readPages;
  }
  if (targetPages.length === 0) {
    const raw = await o.loadSource(o.stop.file).catch(() => {
      // 対象ファイルが読み取れない場合は空文字列として続行する
      return "";
    });
    if (raw) targetPages = extractTextPages(o.stop.file, raw, o.stop.line - 1);
  }
  if (!o.map) return targetPages;

  // 先祖ファイル列の本文を時系列順に収集する（プロンプトに直接載せるのは末尾 24,000 字のみで、それ以前は過去記憶 MCP から検索可能）
  const prior = ancestorFiles(o.map, o.start, o.stop.file).slice(0, -1);
  const prefix: ReadPage[][] = [];
  for (const file of prior) {
    if (o.signal?.aborted) break;
    const raw = await o.loadSource(file).catch(() => {
      // 先祖ファイルが読み取れない場合はスキップして残りのファイルを収集する
      return "";
    });
    if (!raw) continue;
    const pages = extractTextPages(file, raw);
    if (pages.length > 0) prefix.push(pages);
  }
  const merged = [...prefix.flat(), ...targetPages];
  return merged.map((p, idx) => ({ ...p, n: idx + 1 }));
}

/**
 * エントリポイントから停止位置手前までのストーリーをプレイ順に収集する（`routeTo` で見つけた選択肢列に従って再生）。
 * 長編後半などでルート探索が時間上限（routeBudgetMs）を超えた場合はエラーにせず、先祖ファイル群と対象ファイルから直接収集して返す。
 * 時間内に全探索が完了したうえで到達経路が存在しなかった場合のみ null を返す。
 */
export async function storyUntil(o: {
  loadSource(file: string): Promise<string>;
  runtime: RuntimeOptions;
  start: string;
  stop: StoryStop;
  map?: StoryMap;
  signal?: AbortSignal;
  routeBudgetMs?: number;
}): Promise<ReadPage[] | null> {
  const budget = o.routeBudgetMs ?? ROUTE_BUDGET_MS;
  const routeBudget = AbortSignal.timeout(Math.max(1, budget));
  const routeSignal = o.signal ? AbortSignal.any([o.signal, routeBudget]) : routeBudget;
  const route = await routeTo({ loadSource: o.loadSource, runtime: o.runtime, start: o.start, stop: o.stop, ...(o.map ? { map: o.map } : {}), signal: routeSignal });
  if (o.signal?.aborted) return null;
  if (!route) {
    if (routeBudget.aborted) return storyFromFile(o);
    return null;
  }
  const picks = [...route.picks];
  let arrived = false;
  // 収集段階ではページ数を絞らず全件集める（プロンプト構築時に直近側から文字数予算分を切り出す。上限は無限ループ防止用）
  const host = new ReaderHost({ loadSource: o.loadSource, maxPages: 200_000 }, { read: async () => undefined, choose: async () => picks.shift() ?? 0 }, { chunk: Number.POSITIVE_INFINITY });
  const runtime = new Runtime(host, {
    ...o.runtime,
    onError: "continue",
    onStep: (at) => {
      o.runtime.onStep?.(at);
      if (arrived || !stopsAt(o.stop, at)) return;
      arrived = true;
      runtime.stop();
    },
  });
  host.onLimit = () => runtime.stop();
  host.where = () => runtime.at;
  await runtime.start(o.start);
  return arrived ? host.readPages : null;
}
