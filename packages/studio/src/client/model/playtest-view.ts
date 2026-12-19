import { PLAYTEST_FINDING_KINDS, reactionTone, type PlaytestChoice, type PlaytestEnding, type PlaytestHandoff, type PlaytestPage, type PlaytestPending, type PlaytestReaction, type PlaytestReactionKind, type PlaytestRetry, type PlaytestRun, type PlaytestStatus, type PlaytestSummary } from "@liminalia/editor/playtest-types";
import { dayDiff } from "./routine-view.ts";

/**
 * 「AI でテストプレイ」画面（agent-playtest-view.tsx）およびエディタ上の反応マーカー表示用のビューモデル（UI 非依存、文言は S から生成）。
 * 時系列ログ項目、指摘一覧、シーン別反応サマリー、履歴リストのステータス表示を構築する。
 */

/** 時系列ログの 1 項目（key はポーリング再取得時も安定した一意キーで、単一の <For> リスト描画に使用）。 */
export type RecordItem =
  | { key: string; kind: "turn"; from: number; to: number }
  | { key: string; kind: "page"; page: PlaytestPage; quiet: boolean }
  | { key: string; kind: "reaction"; reaction: PlaytestReaction }
  | { key: string; kind: "choice"; choice: PlaytestChoice }
  | { key: string; kind: "handoff"; handoff: PlaytestHandoff }
  /** バッドエンド到達後に直前の選択肢へ巻き戻して再試行した記録（choice は戻り先の選択肢、該当なしは null）。 */
  | { key: string; kind: "retry"; retry: PlaytestRetry; choice: PlaytestChoice | null }
  | { key: string; kind: "pending"; pending: PlaytestPending };

type RecordSource = Pick<PlaytestRun, "pages" | "reactions" | "choices" | "turns"> & { handoffs?: PlaytestHandoff[] | undefined; retries?: PlaytestRetry[] | undefined; pending?: PlaytestPending | undefined };

/**
 * 時系列のプレイ記録リスト（ターン区切り見出し、ページと反応、選択肢、会話コンテキスト引き継ぎ、バッドエンドからの再試行）を構築する。
 * AI 応答が到着済みのターンのページのみを並べ、応答待機中のターンは末尾に pending 項目として 1 行表示する（反応なしのページは quiet=true で薄く表示し、ページを含まないターンは見出しを省略）。
 * 会話引き継ぎと選択肢への巻き戻しは該当時点の読了ページ・選択済み選択肢の直後に挿入し、同一位置では巻き戻しを先に並べる。
 */
export function recordItems(run: RecordSource): RecordItem[] {
  const byPage = new Map<number, PlaytestReaction[]>();
  for (const r of run.reactions) {
    let list = byPage.get(r.page);
    if (!list) byPage.set(r.page, (list = []));
    list.push(r);
  }
  const after = new Map<number, PlaytestChoice[]>();
  for (const c of run.choices) {
    let list = after.get(c.after);
    if (!list) after.set(c.after, (list = []));
    list.push(c);
  }
  const pages = new Map(run.pages.map((p) => [p.n, p] as const));
  const out: RecordItem[] = [];
  const used = new Set<string>();
  /** 重複しない一意の描画キーを採番する（同一ページに同種の反応が複数ある場合などに対応）。 */
  const key = (base: string): string => {
    let k = base;
    for (let i = 2; used.has(k); i++) k = `${base}~${i}`;
    used.add(k);
    return k;
  };
  /** 各選択肢オブジェクトから通しインデックスを引くマップ（引き継ぎや巻き戻しの挿入位置比較用）。 */
  const order = new Map(run.choices.map((c, i) => [c, i] as const));
  /** 会話引き継ぎと選択肢巻き戻しのイベント列（読了ページ数・選択肢数順にソートし、同一位置では巻き戻し rank=0 を優先）。 */
  const breaks: { after: number; choices: number; rank: number; item: () => RecordItem }[] = [
    ...(run.handoffs ?? []).map((h) => ({ after: h.after, choices: h.choices, rank: 1, item: (): RecordItem => ({ key: key(`h:${h.after}:${h.choices}`), kind: "handoff", handoff: h }) })),
    ...(run.retries ?? []).map((x) => ({ after: x.after, choices: x.choices, rank: 0, item: (): RecordItem => ({ key: key(`b:${x.after}:${x.choices}`), kind: "retry", retry: x, choice: run.choices[x.back] ?? null }) })),
  ].sort((a, b) => a.after - b.after || a.choices - b.choices || a.rank - b.rank);
  /** 出力済みの breaks インデックス。 */
  let shown = 0;
  /** n ページ目以前かつ選択肢インデックス upto 以前に発生した引き継ぎ・巻き戻し項目を出力する。 */
  const breaksAt = (n: number, upto: number) => {
    while (shown < breaks.length && breaks[shown]!.after <= n && breaks[shown]!.choices <= upto) out.push(breaks[shown++]!.item());
  };
  const choicesAt = (n: number) => {
    for (const c of after.get(n) ?? []) {
      breaksAt(n, order.get(c) ?? 0);
      out.push({ key: key(`c:${c.after}:${c.file}:${c.line}`), kind: "choice", choice: c });
    }
    breaksAt(n, run.choices.length);
  };
  // 最初のページより前に選択肢から開始した場合の先頭選択肢を出力
  choicesAt(0);
  for (const t of run.turns) {
    if (t.from > t.to) continue;
    out.push({ key: key(`t:${t.from}`), kind: "turn", from: t.from, to: t.to });
    for (let n = t.from; n <= t.to; n++) {
      const p = pages.get(n);
      if (!p) continue;
      const rs = byPage.get(n) ?? [];
      out.push({ key: key(`p:${n}`), kind: "page", page: p, quiet: rs.length === 0 });
      for (const r of rs) out.push({ key: key(`r:${r.id}`), kind: "reaction", reaction: r });
      choicesAt(n);
    }
  }
  // 未出力のまま残った引き継ぎ・巻き戻しイベントを応答待機中（pending）項目の直前にフラッシュする
  breaksAt(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
  if (run.pending) out.push({ key: key(`w:${run.pending.from}:${run.pending.final ? "final" : run.pending.handoff ? "handoff" : run.pending.choice ? "choice" : "read"}`), kind: "pending", pending: run.pending });
  return out;
}

/** 2 つの JSON 互換データ（プリミティブ、配列、プレーンオブジェクト）が深い意味で等しいか判定する。 */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameJson(a[i], b[i])) return false;
    return true;
  }
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  if (keys.length !== Object.keys(y).length) return false;
  for (const k of keys) if (!Object.hasOwn(y, k) || !sameJson(x[k], y[k])) return false;
  return true;
}

/** 2 つの RecordItem が同一内容か判定する（同一参照なら再帰比較を省略して即座に true）。 */
function sameItem(a: RecordItem, b: RecordItem): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind || a.key !== b.key) return false;
  switch (a.kind) {
    case "turn":
      return b.kind === "turn" && a.from === b.from && a.to === b.to;
    case "page":
      return b.kind === "page" && a.quiet === b.quiet && (a.page === b.page || sameJson(a.page, b.page));
    case "reaction":
      return b.kind === "reaction" && (a.reaction === b.reaction || sameJson(a.reaction, b.reaction));
    case "choice":
      return b.kind === "choice" && (a.choice === b.choice || sameJson(a.choice, b.choice));
    case "handoff":
      return b.kind === "handoff" && (a.handoff === b.handoff || sameJson(a.handoff, b.handoff));
    case "retry":
      return b.kind === "retry" && ((a.retry === b.retry && a.choice === b.choice) || sameJson(a, b));
    case "pending":
      return b.kind === "pending" && sameJson(a.pending, b.pending);
  }
}

/**
 * 再取得した記録配列のうち、前回と key も内容も変わらない項目は前回のオブジェクト参照を再利用する。
 * Solid の <For> は参照が変わった要素のみ再描画するため、実行中ポーリングや保存後の再読み込み時に
 * 数万行全体が再構築されるのを防ぎ、新規追加分と変更行のみを更新させる。
 */
export function reuseItems(prev: readonly RecordItem[], next: readonly RecordItem[]): RecordItem[] {
  if (prev.length === 0) return [...next];
  const old = new Map(prev.map((i) => [i.key, i] as const));
  return next.map((item) => {
    const before = old.get(item.key);
    return before && sameItem(before, item) ? before : item;
  });
}

/**
 * 記録配列を partSize 件ずつのチャンク配列に分割し、チャンク内の全要素参照が前回と同一であればチャンク配列自体の参照も再利用する
 * （末尾への追記時に既存の数百チャンクの再評価を防ぐ）。
 */
export function reuseParts(prev: readonly (readonly RecordItem[])[], items: readonly RecordItem[], partSize: number): RecordItem[][] {
  const count = Math.ceil(items.length / partSize);
  const out: RecordItem[][] = new Array(count);
  for (let i = 0; i < count; i++) {
    const start = i * partSize;
    const end = Math.min(start + partSize, items.length);
    const old = prev[i];
    if (old && old.length === end - start) {
      let same = true;
      for (let j = 0; j < old.length; j++) {
        if (old[j] !== items[start + j]) {
          same = false;
          break;
        }
      }
      if (same) {
        out[i] = old as RecordItem[];
        continue;
      }
    }
    out[i] = items.slice(start, end);
  }
  return out;
}

/** 指摘（Finding）1 件の表示モデル（line は行移動補正後の現在行番号、stale は対象行の本文が変更済みかどうか）。 */
export interface FindingView {
  reaction: PlaytestReaction;
  line: number;
  stale: boolean;
}

/** 指摘として扱う反応種別か判定する（違和感、退屈、分かりにくい）。 */
export const isFinding = (kind: PlaytestReactionKind): boolean => PLAYTEST_FINDING_KINDS.includes(kind);

/**
 * プレイ記録から指摘一覧を読了順に抽出する（shown は未無視、hidden は無視済み）。
 * 行番号は編集による行移動補正（moved）を反映し、本文が書き換えられた行（stale）は自動修正対象外とする（UI では「AI に相談」と「無視」のみ表示）。
 */
export function findingsOf(run: Pick<PlaytestRun, "reactions"> & { moved?: Record<string, number>; stale?: readonly string[] }, ignored: ReadonlySet<string>): { shown: FindingView[]; hidden: FindingView[] } {
  const stale = new Set(run.stale ?? []);
  const once = new Set<string>();
  const all = run.reactions
    .map((r, i) => ({ r, i }))
    // 同一ページ・同一 ID の重複反応は 1 件に集約する
    .filter(({ r }) => isFinding(r.kind) && !once.has(r.id) && once.add(r.id))
    .sort((a, b) => a.r.page - b.r.page || a.i - b.i)
    .map(({ r }) => ({ reaction: r, line: run.moved?.[r.id] ?? r.line, stale: stale.has(r.id) }));
  return { shown: all.filter((f) => !ignored.has(f.reaction.id)), hidden: all.filter((f) => ignored.has(f.reaction.id)) };
}

/** 反応種別ごとの集計件数（初出順。miss は予想と異なった展開の件数）。 */
export interface ReactionCount {
  kind: PlaytestReactionKind;
  n: number;
  miss: number;
}

export function reactionCounts(reactions: readonly PlaytestReaction[]): ReactionCount[] {
  const out = new Map<PlaytestReactionKind, ReactionCount>();
  for (const r of reactions) {
    const c = out.get(r.kind) ?? { kind: r.kind, n: 0, miss: 0 };
    c.n++;
    if (r.kind === "guessed" && r.hit === false) c.miss++;
    out.set(r.kind, c);
  }
  return [...out.values()];
}

/** 反応チップの配色トーン（good → "ok"、warn → "warn"、guess → "ac"）。 */
export function reactionPill(kind: PlaytestReactionKind): "ok" | "warn" | "ac" {
  const tone = reactionTone(kind);
  return tone === "good" ? "ok" : tone === "warn" ? "warn" : "ac";
}

/** マーカー配色の優先順位（指摘 warn → 予想・答え合わせ guess → 好反応 good）。 */
const TONE_ORDER: Record<ReturnType<typeof reactionTone>, number> = { warn: 0, guess: 1, good: 2 };

/** 反応リストをマーカー配色の優先順に安定ソートする。 */
function byTone<T extends { kind: PlaytestReactionKind }>(list: readonly T[]): T[] {
  return list
    .map((x, i) => ({ x, i }))
    .sort((a, b) => TONE_ORDER[reactionTone(a.x.kind)] - TONE_ORDER[reactionTone(b.x.kind)] || a.i - b.i)
    .map(({ x }) => x);
}

/** シナリオ 1 行に集約された反応マーカー情報（エディタガター／行内表示用）。 */
export interface LineReactions {
  file: string;
  /** 現在のシナリオ上の行番号（行追加・削除による移動を補正済み）。 */
  line: number;
  /** その行に対する反応一覧（読了順）。 */
  reactions: PlaytestReaction[];
  /** 反応種別ごとの件数（指摘 → 予想・答え合わせ → 好反応の順、同トーン内は初出順）。 */
  counts: ReactionCount[];
  /** 行マーカーの代表色（指摘があれば "warn"、次に予想・答え合わせがあれば "ac"、それ以外は "ok"）。 */
  tone: "warn" | "ac" | "ok";
}

/**
 * エディタ上に表示する行単位の反応マーカー一覧を構築する（ファイル順 → 行番号順）。
 * 無視済みの反応および対象行の本文が変更されて位置特定できない反応（stale）は除外し、同一 ID の重複は 1 件にまとめる。
 */
export function lineReactions(run: Pick<PlaytestRun, "reactions"> & { moved?: Record<string, number>; stale?: readonly string[] }, ignored: ReadonlySet<string>): LineReactions[] {
  const stale = new Set(run.stale ?? []);
  const once = new Set<string>();
  const at = new Map<string, LineReactions>();
  for (const r of run.reactions) {
    if (once.has(r.id) || ignored.has(r.id) || stale.has(r.id)) continue;
    once.add(r.id);
    const line = run.moved?.[r.id] ?? r.line;
    const key = `${r.file}\u0001${line}`;
    const m = at.get(key) ?? at.set(key, { file: r.file, line, reactions: [], counts: [], tone: "ok" }).get(key)!;
    m.reactions.push(r);
  }
  const out = [...at.values()];
  for (const m of out) {
    m.reactions.sort((a, b) => a.page - b.page);
    m.counts = byTone(reactionCounts(m.reactions));
    const tone = reactionTone(m.counts[0]!.kind);
    m.tone = tone === "warn" ? "warn" : tone === "guess" ? "ac" : "ok";
  }
  return out.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1));
}

/** シーン別反応サマリー表の 1 行（name が null の行はファイル先頭から最初のラベルまでの区間）。 */
export interface SceneRow {
  key: string;
  file: string;
  name: string | null;
  /** このシーン内のページまたは選択肢に到達したか。 */
  reached: boolean;
  counts: ReactionCount[];
  /** このシーン内で選択された選択肢ラベル一覧。 */
  picked: string[];
  /** このシーン内で読まれた最初と最後のページ番号（ページが無い場合は null）。 */
  pages: { from: number; to: number } | null;
}

/**
 * シーン別の反応サマリー表を構築する（通過ファイル順、同一ファイル内はラベル定義順）。
 * 未到達シーンの表示は完走した記録（status === "done"）のみに限定する（ループ中断・キャンセル・失敗時は未到達と途中終了を区別できないため）。
 */
export function sceneRows(run: Pick<PlaytestRun, "pages" | "reactions" | "choices" | "retries" | "status">, labelsOf: (file: string) => readonly { name: string; line: number }[]): SceneRow[] {
  const kept = keptChoices(run);
  const files: string[] = [];
  const fileSet = new Set<string>();
  const seen = (file: string) => {
    if (!fileSet.has(file)) {
      fileSet.add(file);
      files.push(file);
    }
  };
  // ページと選択肢をファイル単位にバケット分けしてから各ラベル区間へ O(pages + scenes) で振り分ける
  const pagesByFile = new Map<string, PlaytestPage[]>();
  for (const p of run.pages) {
    seen(p.file);
    let list = pagesByFile.get(p.file);
    if (!list) pagesByFile.set(p.file, (list = []));
    list.push(p);
  }
  const choicesByFile = new Map<string, PlaytestChoice[]>();
  for (const c of run.choices) {
    seen(c.file);
    let list = choicesByFile.get(c.file);
    if (!list) choicesByFile.set(c.file, (list = []));
    list.push(c);
  }
  const reactionsByFile = new Map<string, PlaytestReaction[]>();
  for (const r of run.reactions) {
    let list = reactionsByFile.get(r.file);
    if (!list) reactionsByFile.set(r.file, (list = []));
    list.push(r);
  }
  const keptByFile = new Map<string, PlaytestChoice[]>();
  for (const c of kept) {
    let list = keptByFile.get(c.file);
    if (!list) keptByFile.set(c.file, (list = []));
    list.push(c);
  }
  const out: SceneRow[] = [];
  for (const file of files) {
    const labels = [...labelsOf(file)].sort((a, b) => a.line - b.line);
    const ranges: { name: string | null; from: number; to: number }[] = [];
    const first = labels[0]?.line ?? Number.POSITIVE_INFINITY;
    if (first > 1) ranges.push({ name: null, from: 1, to: first - 1 });
    labels.forEach((l, i) => ranges.push({ name: l.name, from: l.line, to: (labels[i + 1]?.line ?? Number.POSITIVE_INFINITY) - 1 }));
    if (ranges.length === 0) continue;
    const rangeIndex = (line: number): number => {
      let lo = 0;
      let hi = ranges.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const r = ranges[mid]!;
        if (line < r.from) hi = mid - 1;
        else if (line > r.to) lo = mid + 1;
        else return mid;
      }
      return -1;
    };
    const bucketPages: (PlaytestPage[] | undefined)[] = new Array(ranges.length);
    for (const p of pagesByFile.get(file) ?? []) {
      const idx = rangeIndex(p.line);
      if (idx >= 0) (bucketPages[idx] ??= []).push(p);
    }
    const bucketChoices: number[] = new Array(ranges.length).fill(0);
    for (const c of choicesByFile.get(file) ?? []) {
      const idx = rangeIndex(c.line);
      if (idx >= 0) bucketChoices[idx]!++;
    }
    const bucketReactions: (PlaytestReaction[] | undefined)[] = new Array(ranges.length);
    for (const r of reactionsByFile.get(file) ?? []) {
      const idx = rangeIndex(r.line);
      if (idx >= 0) (bucketReactions[idx] ??= []).push(r);
    }
    const bucketKept: (string[] | undefined)[] = new Array(ranges.length);
    for (const c of keptByFile.get(file) ?? []) {
      const idx = rangeIndex(c.line);
      if (idx >= 0) (bucketKept[idx] ??= []).push(c.options[c.picked] ?? "");
    }
    for (let i = 0; i < ranges.length; i++) {
      const range = ranges[i]!;
      const pages = bucketPages[i] ?? [];
      const reached = pages.length > 0 || bucketChoices[i]! > 0;
      // 最初のラベルより前の区間にページも選択肢も無ければ行自体を省略する
      if (range.name === null && !reached) continue;
      if (!reached && run.status !== "done") continue;
      out.push({
        key: `${file}#${range.name ?? ""}`,
        file,
        name: range.name,
        reached,
        counts: reactionCounts(bucketReactions[i] ?? []),
        picked: bucketKept[i] ?? [],
        pages: pages.length > 0 ? { from: pages[0]!.n, to: pages.at(-1)!.n } : null,
      });
    }
  }
  return out;
}

/** 開始位置の表示名を返す（エントリ開始なら null、ラベル指定があれば `#ラベル`、ファイルのみならファイル名）。 */
export function startName(run: Pick<PlaytestRun, "start" | "entry">): string | null {
  if (run.entry) return null;
  const hash = run.start.indexOf("#");
  return hash < 0 ? run.start : run.start.slice(hash + 1);
}

/** 最終到達ルートのパンくず文字列配列（開始位置ラベル＋確定した各選択肢テキスト）を返す。 */
export function routeNames(run: Pick<PlaytestRun, "choices" | "retries">, start: string): string[] {
  return [start, ...keptChoices(run).map((c) => c.options[c.picked] ?? "")];
}

/** 選択された選択肢のうち最終ルートに残ったものだけを返す（バッドエンドからの巻き戻しで破棄された分岐区間の選択を除外）。 */
export function keptChoices(run: Pick<PlaytestRun, "choices" | "retries">): PlaytestChoice[] {
  const dropped = new Set<number>();
  for (const x of run.retries ?? []) for (let i = x.back; i < x.choices; i++) dropped.add(i);
  return run.choices.filter((_, i) => !dropped.has(i));
}

/**
 * 実行履歴一覧のステータスドット色を返す（実行中: "ready"、通常エンド完走: "ok"、バッドエンド／エンド未通過終了／ループ中断／上限停止: "wait"、
 * エラー失敗: "fail"、キャンセル／未実行: "off"）。
 */
export function playtestDot(status: PlaytestStatus | "new", ending?: Pick<PlaytestEnding, "bad"> | null): "ready" | "ok" | "wait" | "fail" | "off" {
  switch (status) {
    case "running":
      return "ready";
    case "paused":
      return "wait";
    case "done":
      return !ending || ending.bad ? "wait" : "ok";
    case "loop":
    case "limit":
      return "wait";
    case "failed":
      return "fail";
    default:
      return "off";
  }
}

/** 一覧右端の実行日時表示モデル（当日は時刻、前日は「昨日」、それ以前は月日）。 */
export type ListTime = { kind: "today"; time: string } | { kind: "yesterday" } | { kind: "date"; month: number; day: number };

export function listTimeOf(at: number, now: number): ListTime {
  const diff = dayDiff(at, now);
  const d = new Date(at);
  if (diff === 0) return { kind: "today", time: `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}` };
  if (diff === -1) return { kind: "yesterday" };
  return { kind: "date", month: d.getMonth() + 1, day: d.getDate() };
}

/** 一覧 2 行目のメタ情報モデル（実行状態と到達ページ数・指摘件数など）。 */
export type ListMeta =
  | { kind: "running" | "paused"; pages: number }
  | { kind: "done" | "bad" | "open"; pages: number; findings: number }
  | { kind: "loopScene" | "limitScene"; scene: string }
  | { kind: "loop" | "limit" | "failed" | "cancelled"; pages: number };

export function listMetaOf(run: Pick<PlaytestSummary, "status" | "pages" | "findings" | "upto" | "ending">): ListMeta {
  switch (run.status) {
    case "running":
    case "paused":
      return { kind: run.status, pages: run.pages };
    case "done":
      // "open" はエンディング指定コマンドを通過せずに終了したケース（末尾到達や @stop 停止）
      return { kind: !run.ending ? "open" : run.ending.bad ? "bad" : "done", pages: run.pages, findings: run.findings };
    case "loop":
      return run.upto?.scene ? { kind: "loopScene", scene: run.upto.scene } : { kind: "loop", pages: run.pages };
    case "limit":
      return run.upto?.scene ? { kind: "limitScene", scene: run.upto.scene } : { kind: "limit", pages: run.pages };
    default:
      return { kind: run.status, pages: run.pages };
  }
}
