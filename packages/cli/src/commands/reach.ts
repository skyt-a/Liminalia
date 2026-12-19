import { buildStoryMap, endingKinds, endingLabel, endingMatches, endingSitesIn, parse, parseExpr, parseTargetText, variablePaths, type EndingSite, type Script, type Statement, type StoryMap, type TargetHook } from "@liminalia/lang";
import { listScenarioFiles, loadScenarioSource, projectDataReader, readScenarioFile } from "@liminalia/project";
import { capture, display, walk, type ChoiceMade, type Reached, type Value } from "@liminalia/runtime";
import { routeGuide, Sweeper } from "@liminalia/studio/sweep";
import { loadContext, runtimeOptionsOf, type Context } from "../context.ts";
import { overlayForPack, overlayPacks, type Overlay, type OverlayPack } from "../pack-overlay.ts";

/** 到達ルートの手がかり情報（対象行への到達条件と、その条件変数を更新する箇所の一覧）。 */
export interface ReachHints {
  /** 対象行を囲む @if / @elif の条件式および対象ノードへ遷移するエッジの条件式（file と line は条件が記述された位置）。 */
  conditions: { text: string; file: string; line: number }[];
  /** 条件式に含まれる変数（game.* / system.*）を更新している行の一覧。 */
  setters: { path: string; file: string; line: number }[];
}

/** lim reach による到達ルート探索の結果。 */
export interface ReachResult {
  /** 実際に探索対象とした位置（コメント行や空行が指定された場合は直後の実行可能な文の位置）。 */
  target: string;
  /** 引数で指定された元の位置（コメント行や空行の補正により target と異なる場合のみ設定）。 */
  requested?: string;
  file: string;
  line: number;
  found: boolean;
  /** 未到達の理由（unreachable: 全経路探索しても到達不可、timeout: 制限時間超過、cancelled: 中断）。 */
  reason?: "unreachable" | "timeout" | "cancelled";
  /** 対象位置に到達するまでに選択した選択肢の履歴（picked は 0 始まりのインデックス）。 */
  choices: { file: string; line: number; picked: number; count: number; text: string }[];
  /** 到達時点における条件関連変数の値と、その値を最後に代入した位置。 */
  variables: { path: string; value: Value; file?: string; line?: number }[];
  hints: ReachHints;
  /** エンディング指定（--ending / --endings）で探索した場合の対象情報。query は検索クエリ、kind と title は到達した（未到達時は最初に一致した）エンディングの種別とタイトル。 */
  ending?: { query: string; kind: string; title?: string };
  /** パック内シナリオを探索した場合のパックパス（packs/<id>）。ファイル位置は packs/<id>/scenario/<ファイル名> 形式で報告し、lim test はパックを対象外とするためテストコード例は出力しない。 */
  pack?: string;
}

/** パース済みシナリオ群とフローグラフ。overlay がある場合は本体にパックを上書きマージした状態を表す。 */
export interface ProjectScripts {
  scripts: Map<string, Script>;
  texts: Map<string, string>;
  map: StoryMap;
  overlay?: Overlay;
}

/**
 * パック内シナリオの到達探索用に、本体へ全パックを重ねた ProjectScripts を構築する。
 * パック間で相互にジャンプする場合があるため全パックを含めつつ、対象パックを末尾（最優先）に配置する。
 */
export function packProjectScripts(ctx: Context, pack: OverlayPack): ProjectScripts {
  const overlay = overlayForPack(ctx, overlayPacks(ctx), pack);
  return { ...readProjectScripts(ctx, overlay.read(listScenarioFiles(ctx.project.paths.scenario).map((f) => f.name)), overlay.data), overlay };
}

/** 探索結果内のシナリオファイル名を表示用のパス（パック内シナリオは packs/<id>/scenario/<ファイル名>）に変換する。 */
function placed(r: ReachResult, overlay: Overlay, pack: OverlayPack): ReachResult {
  const at = <T extends { file: string }>(x: T): T => ({ ...x, file: overlay.place(x.file) });
  return {
    ...r,
    file: overlay.place(r.file),
    choices: r.choices.map(at),
    variables: r.variables.map((v) => (v.file ? { ...v, file: overlay.place(v.file) } : v)),
    hints: { conditions: r.hints.conditions.map(at), setters: r.hints.setters.map(at) },
    pack: pack.dir,
  };
}

/** 指定位置がパック内シナリオ（packs/<id>/scenario/…）を指している場合、対象パックと scenario 配下の相対指定を返す。 */
function packPlace(packs: readonly OverlayPack[], place: string): { pack: OverlayPack; rest: string } | null {
  for (const pack of packs) if (place.startsWith(`${pack.dir}/scenario/`)) return { pack, rest: place.slice(`${pack.dir}/scenario/`.length) };
  return null;
}

/** プロジェクトのシナリオを読み込んでフローグラフを構築する。read が渡された場合は読み込み済み AST を再利用し、data にはプロジェクトデータ（パックマージ時はオーバーレイ済みデータ）のリーダーを受け取る。 */
export function readProjectScripts(ctx: Context, read?: ReadonlyMap<string, { script: Script; text: string }>, data: (name: string) => unknown = projectDataReader(ctx.project)): ProjectScripts {
  const scripts = new Map<string, Script>();
  const texts = new Map<string, string>();
  if (read) {
    for (const [name, { script, text }] of read) {
      scripts.set(name, script);
      texts.set(name, text);
    }
  } else {
    for (const { name, path } of listScenarioFiles(ctx.project.paths.scenario)) {
      const { text, encoding } = readScenarioFile(path);
      if (encoding) continue;
      texts.set(name, text);
      scripts.set(name, parse(text, name, { speakers: ctx.cast.speakers }));
    }
  }
  const hooks = new Map<string, TargetHook>();
  for (const c of ctx.combined.commands) if (c.targets) hooks.set(c.name, c.targets.bind(c));
  const map = buildStoryMap({
    scripts: new Map([...scripts].map(([f, s]) => [f, { script: s, text: texts.get(f)! }])),
    registry: ctx.registry,
    entry: ctx.project.config.entry,
    hooks,
    data,
    ...(ctx.project.config.variables ? { variables: ctx.project.config.variables } : {}),
    ...(ctx.project.config.endingKinds ? { endingKinds: ctx.project.config.endingKinds } : {}),
  });
  return { scripts, texts, map };
}

/**
 * lim reach の探索対象位置の解決結果。
 * 有効なファイル・行番号（コメント・空行指定時は直後の文の行へ補正し from に元の行を保持）、または探索不能な理由（missing: ファイル・ラベル不在、outside: 行番号範囲外、after-last: 指定行以降に実行文なし）を表す。
 */
export type ReachPlace =
  | { file: string; line: number; from?: number }
  | { problem: "missing" }
  | { problem: "outside"; file: string; lines: number }
  | { problem: "after-last"; file: string; line: number };

/** 実行時にステップ通過する文の行番号集合を収集する（@if や @define の内部を含み、選択肢項目行や @elif / @else / @end 自体は含めない）。 */
function statementLines(body: readonly Statement[], out = new Set<number>()): Set<number> {
  for (const s of body) {
    if (s.kind === "use" || s.kind === "function") continue;
    if (s.kind === "define") {
      statementLines(s.body, out);
      continue;
    }
    out.add(s.line);
    if (s.kind === "if") for (const b of s.branches) statementLines(b.body, out);
  }
  return out;
}

/**
 * 探索開始前にターゲット位置を検証・正規化する（存在しない行やコメント行の指定でタイムアウトまで空振りするのを防ぐため）。
 * `ファイル:行` 指定で行範囲外なら outside、コメント・空行なら直後の実行文の行（存在しなければ after-last）を返す。`ファイル#ラベル` と `ファイル` は resolvePlace に委譲する。
 */
export function reachPlace(place: string, p: Pick<ProjectScripts, "scripts" | "texts">): ReachPlace {
  const at = /^(.+):(-?\d+)$/.exec(place);
  if (!at) return resolvePlace(place, p.scripts) ?? { problem: "missing" };
  const file = at[1]!;
  const line = Number(at[2]);
  const script = p.scripts.get(file);
  const text = p.texts.get(file);
  if (!script || text === undefined) return { problem: "missing" };
  const rows = text.split("\n");
  const lines = text.endsWith("\n") ? rows.length - 1 : rows.length;
  if (line < 1 || line > lines) return { problem: "outside", file, lines };
  const row = rows[line - 1]!.trim();
  if (row !== "" && !row.startsWith("//")) return { file, line };
  const next = [...statementLines(script.body)].filter((l) => l > line).sort((a, b) => a - b)[0];
  return next === undefined ? { problem: "after-last", file, line } : { file, line: next, from: line };
}

/** `ファイル#ラベル` / `ファイル:行` / `ファイル` 形式の指定をファイル名と行番号に解決する（ファイル名のみの場合は先頭の文の行）。解決できなければ null を返す。 */
export function resolvePlace(place: string, scripts: ReadonlyMap<string, Script>): { file: string; line: number } | null {
  const at = /^(.+):(\d+)$/.exec(place);
  if (at) return scripts.has(at[1]!) ? { file: at[1]!, line: Number(at[2]) } : null;
  const t = parseTargetText(place.trim());
  if (!t?.file || !scripts.has(t.file)) return null;
  const body = scripts.get(t.file)!.body;
  if (t.label === null) {
    const first = body.find((s) => s.kind !== "use" && s.kind !== "define" && s.kind !== "function");
    return { file: t.file, line: first?.line ?? 1 };
  }
  const label = body.find((s) => s.kind === "label" && s.name === t.label);
  return label ? { file: t.file, line: label.line } : null;
}

/** 対象行への到達条件と条件変数の代入箇所を静的解析で抽出する（条件式はソース上の記述テキストをそのまま保持する）。 */
export function reachHints(p: ProjectScripts, file: string, line: number): ReachHints {
  const conditions: ReachHints["conditions"] = [];
  const rows = p.texts.get(file)?.split("\n") ?? [];
  const textAt = (l: number) => (rows[l - 1] ?? "").trim();
  // 対象行を囲む @if / @elif（@else の場合は先行ブランチの否定、インライン if=(式) はその行自身の条件）を収集する
  const enclosing = (body: readonly Statement[]) => {
    for (const st of body) {
      if (st.kind !== "if" || st.with) continue;
      for (const b of st.branches) {
        const lines = b.body.flatMap(lineSpan);
        if (lines.length === 0 || line < Math.min(...lines) || line > Math.max(...lines)) continue;
        if (st.guard !== undefined) conditions.push({ text: st.guard, file, line: b.line });
        else if (st.each) conditions.push({ text: textAt(b.line).replace(/^@for\s+/, "@for "), file, line: b.line });
        else if (b.condition) conditions.push({ text: textAt(b.line).replace(/^@(if|elif|while)\s+/, ""), file, line: b.line });
        else conditions.push({ text: "@else", file, line: b.line });
        enclosing(b.body);
        return;
      }
    }
  };
  enclosing(p.scripts.get(file)?.body ?? []);
  // 対象ノードへ流入するフローエッジ上の遷移条件を収集する
  const node = [...p.map.nodes].filter((n) => n.file === file && n.line <= line).sort((a, b) => b.line - a.line)[0];
  for (const e of p.map.edges) {
    if (e.to !== node?.id || !e.cond || e.cond === "else") continue;
    const from = p.map.nodes.find((n) => n.id === e.from);
    conditions.push({ text: e.cond, file: from?.file ?? file, line: e.line });
  }
  // 条件式内の変数を更新する行を収集する（ルート探索のウェイポイントとなる条件合致代入を優先し、その他の @set を後に並べる）
  const wanted = new Set<string>();
  for (const c of conditions) {
    try {
      for (const v of variablePaths(parseExpr(c.text))) if (v.startsWith("game.") || v.startsWith("system.")) wanted.add(v);
    } catch {
      // 式としてパースできない条件テキスト（@else や @for 行など）はスキップする
    }
  }
  const guide = routeGuide(p.map, p.scripts, file, line);
  const first = new Set(guide.waypoints.map((w) => `${w.file}:${w.line}`));
  const setters: ReachHints["setters"] = [];
  const visit = (f: string, body: readonly Statement[]) => {
    for (const st of body) {
      if (st.kind === "set") {
        const path = variablePaths(st.target)[0];
        if (path && wanted.has(path)) setters.push({ path, file: f, line: st.line });
      } else if (st.kind === "if") for (const b of st.branches) visit(f, b.body);
      else if (st.kind === "define") visit(f, st.body);
    }
  };
  for (const [f, script] of p.scripts) visit(f, script.body);
  setters.sort((a, b) => Number(!first.has(`${a.file}:${a.line}`)) - Number(!first.has(`${b.file}:${b.line}`)));
  return { conditions, setters };
}

/** 文およびそのネストされた子ブロックに含まれるすべての行番号を列挙する。 */
function lineSpan(s: Statement): number[] {
  if (s.kind === "if") return [s.line, ...s.branches.flatMap((b) => [b.line, ...b.body.flatMap(lineSpan)])];
  if (s.kind === "choice") return [s.line, ...s.options.map((o) => o.line)];
  return [s.line];
}

/** 到達時点における条件関連変数の現在値と最終代入箇所をまとめる。 */
function variablesAt(at: Reached, hints: ReachHints): ReachResult["variables"] {
  const paths = new Set<string>();
  for (const c of hints.conditions) {
    try {
      for (const p of variablePaths(parseExpr(c.text))) if (p.startsWith("game.") || p.startsWith("system.") || p.startsWith("temp.")) paths.add(p);
    } catch {
      // 式としてパースできない条件テキスト（@else など）は変数抽出をスキップする
    }
  }
  for (const s of hints.setters) if (s.path) paths.add(s.path);
  return [...paths].sort().map((path) => {
    const [scope, name] = path.split(".") as [string, string];
    const root = scope === "game" ? at.save.game : scope === "system" ? at.system : at.temp;
    const origin = at.assigned[path];
    return { path, value: (root as Record<string, Value>)[name] ?? null, ...(origin ? { file: origin.file, line: origin.line } : {}) };
  });
}

/** 1 回の実行あたりの最大ステップ数（Studio の未到達行探索と共通）。 */
const MAX_STEPS = 500_000;
/** 発見した選択肢列を短縮（不要な回り道の除去）する処理のタイムアウト（ミリ秒）。 */
const SHRINK_BUDGET_MS = 10_000;

/** シナリオテストの choose 指定と同じ表現（テキストがあればテキスト、テキストのない画像ボタン等はインデックス）に変換する。 */
const pickOf = (c: Pick<ChoiceMade, "text" | "picked">): string | number => (c.text === "" ? c.picked : c.text);

/**
 * 「はじめから」開始して picks の選択肢を順に選びながら実行し（lim test の choose と同様に完全一致または部分一致で選択）、目標行に到達した時点の状態を返す。
 * 選択候補が尽きるか一致する選択肢が存在しない場合は終了し、未到達なら null を返す。
 */
async function replay(ctx: Context, p: Pick<ProjectScripts, "overlay">, place: { file: string; line: number }, picks: readonly (string | number)[]): Promise<Reached | null> {
  const scenario = ctx.project.paths.scenario;
  let hit: Reached | null = null;
  let next = 0;
  let index = 0;
  await walk({
    loadSource: p.overlay?.loadSource ?? (async (file) => loadScenarioSource(scenario, file)),
    runtime: { ...(p.overlay?.runtime ?? runtimeOptionsOf(ctx)), onError: "continue", maxSteps: MAX_STEPS },
    start: ctx.project.config.entry,
    choice: (_at, options) => {
      const want = picks[next++];
      if (want === undefined) return true;
      index = typeof want === "number" ? want : options.indexOf(want) >= 0 ? options.indexOf(want) : options.findIndex((o) => o.includes(want));
      return index < 0 || index >= options.length;
    },
    pick: () => index,
    step: (at, w) => {
      // マクロ（@define）展開中の内部ステップは除外する（Studio の未到達行探索と共通）
      if (hit || at.file !== place.file || at.line !== place.line || w.runtime.state.position.unit.includes("::")) return;
      hit = capture(w, at);
      w.runtime.stop();
    },
  });
  return hit;
}

/**
 * 発見した選択肢列から不要な回り道を除去して最短化する（ループする選択肢などを 1 つずつ取り除いてリプレイし、なお目標行に到達できるなら除去を確定する）。
 * 乱数分岐などでリプレイ自体が目標行に到達しなかった場合は null を返し、元の発見経路をそのまま採用する。
 */
async function shorterRoute(ctx: Context, p: Pick<ProjectScripts, "overlay">, place: { file: string; line: number }, found: readonly ChoiceMade[], budgetMs: number): Promise<Reached | null> {
  const deadline = Date.now() + Math.min(budgetMs, SHRINK_BUDGET_MS);
  let best = await replay(ctx, p, place, found.map(pickOf));
  if (!best) return null;
  let picks = best.choices.map(pickOf);
  for (let changed = true; changed && Date.now() < deadline; ) {
    changed = false;
    for (let i = 0; i < picks.length && Date.now() < deadline; ) {
      const r = await replay(ctx, p, place, [...picks.slice(0, i), ...picks.slice(i + 1)]);
      if (r) {
        best = r;
        picks = r.choices.map(pickOf);
        changed = true;
      } else i++;
    }
  }
  return best;
}

/** 指定位置への到達ルートを探索する（lim reach および lim coverage のヒント生成で使用）。budgetMs は制限時間。指定位置が存在しないか行範囲外の場合は null を返す。 */
export async function findReach(ctx: Context, p: ProjectScripts, target: string, budgetMs: number): Promise<ReachResult | null> {
  const where = reachPlace(target, p);
  if ("problem" in where) return null;
  // コメント行や空行が指定された場合は直後の実行文を探索対象にする（出力するテストコード例もその行番号を使う）
  const place = { file: where.file, line: where.line };
  const name = where.from !== undefined ? `${place.file}:${place.line}` : target;
  const sweeper = new Sweeper({
    loadSource: p.overlay?.loadSource ?? (async (file) => loadScenarioSource(ctx.project.paths.scenario, file)),
    runtime: p.overlay?.runtime ?? runtimeOptionsOf(ctx),
    entry: ctx.project.config.entry,
  });
  const hints = reachHints(p, place.file, place.line);
  const requested = where.from !== undefined ? { requested: target } : {};
  const r = await sweeper.entryReaching(place.file, place.line, routeGuide(p.map, p.scripts, place.file, place.line), undefined, budgetMs);
  if (!r.entry) return { target: name, ...requested, ...place, found: false, reason: r.reason, choices: [], variables: [], hints };
  const found = r.at ?? r.entry;
  const at = (await shorterRoute(ctx, p, place, found.choices, budgetMs)) ?? found;
  return {
    target: name,
    ...requested,
    ...place,
    found: true,
    choices: at.choices.map((c) => ({ file: c.file, line: c.line, picked: c.picked, count: c.count, text: c.text })),
    variables: variablesAt(at, hints),
    hints,
  };
}

/** シナリオ内の全エンディング箇所（終了コマンドに ending= / title= が指定された行）をファイル順・行順で列挙する。 */
export function endingSites(ctx: Context, p: Pick<ProjectScripts, "scripts">): EndingSite[] {
  const kinds = endingKinds(ctx.project.config.endingKinds);
  return [...p.scripts].flatMap(([file, script]) => endingSitesIn(file, script, ctx.registry, kinds));
}

/**
 * 本体および全パック内のエンディング箇所と、それぞれの探索用 ProjectScripts の組を列挙する（lim reach --ending / --endings 用）。
 * 本体エンディングは本体シナリオのみで探索し、パック内エンディングはプレイヤー実行時と同じロード順で全パックを重ねた上で該当パックを最優先にした構成で探索する。
 */
function allEndingSites(ctx: Context, p: ProjectScripts): { site: EndingSite; p: ProjectScripts; pack?: OverlayPack }[] {
  const out: { site: EndingSite; p: ProjectScripts; pack?: OverlayPack }[] = endingSites(ctx, p).map((site) => ({ site, p }));
  for (const pack of overlayPacks(ctx)) {
    const q = packProjectScripts(ctx, pack);
    for (const site of endingSites(ctx, q)) if (q.overlay!.owner(site.file) === pack) out.push({ site, p: q, pack });
  }
  return out;
}

/** 指定されたエンディング箇所への到達探索を実行する（パック内の場合は表示用パスへ変換して返す）。 */
async function reachAt(ctx: Context, x: { site: EndingSite; p: ProjectScripts; pack?: OverlayPack }, budgetMs: number): Promise<ReachResult | null> {
  const r = await findReach(ctx, x.p, `${x.site.file}:${x.site.line}`, budgetMs);
  return r && x.pack ? placed(r, x.p.overlay!, x.pack) : r;
}

/**
 * エンディング種別またはタイトル（query。lim test の expect ending と同じ照合規則）に一致するエンディングへの到達ルートを探索する。
 * 一致する箇所を順に探索して最初に到達できた結果を返す（いずれも未到達なら先頭候補の結果、一致箇所自体が無ければ null）。パック内のエンディングも対象に含む。
 */
export async function findEndingReach(ctx: Context, p: ProjectScripts, query: string, budgetMs: number): Promise<ReachResult | null> {
  const kinds = endingKinds(ctx.project.config.endingKinds);
  const sites = allEndingSites(ctx, p).filter((x) => endingMatches(x.site.ref, query, kinds));
  if (sites.length === 0) return null;
  const deadline = Date.now() + budgetMs;
  let first: ReachResult | null = null;
  for (const x of sites) {
    const s = x.site;
    const left = Math.max(1000, deadline - Date.now());
    const r = await reachAt(ctx, x, left);
    if (!r) continue;
    const named = { ...r, ending: { query, kind: s.ref.kind, ...(s.ref.title ? { title: s.ref.title } : {}) } };
    if (r.found) return named;
    first ??= named;
    if (Date.now() >= deadline) break;
  }
  return first;
}

/** 到達ルートを tests/*.limtest にそのまま貼り付けられるテストケース文字列に整形する（エンディング探索時は expect ending を出力）。 */
export function reachTestText(r: ReachResult, language: "ja" | "en" = "ja"): string {
  // 選択肢テキストで指定する（数字のみのテキストはインデックス指定と区別するため引用符で囲み、テキストのない画像ボタンは 1 始まりの番号で指定する）
  const pick = (c: ReachResult["choices"][number]) => (c.text === "" ? String(c.picked + 1) : /^\d+$/.test(c.text) ? JSON.stringify(c.text) : c.text);
  const name = r.ending ? endingLabel(r.ending) : r.target;
  const head = language === "en" ? `# Reaches ${r.ending ? `the ending ${name}` : name}` : `# ${r.ending ? `エンディング ${name}` : name} へ届く`;
  const expect = r.ending ? `expect ending ${r.ending.query}` : `expect reach ${r.target}`;
  return [head, ...r.choices.map((c) => `choose ${pick(c)}`), expect].join("\n");
}

/**
 * lim reach [プロジェクト] <ファイル#ラベル|ファイル:行|ファイル|--ending 種別またはタイトル|--endings> [--timeout 秒] [--json] [--lang en]
 *
 * エントリポイント（liminalia.json の entry）から指定箇所へ到達する選択肢ルートを探索する（Studio の未到達行探索と同じ @liminalia/studio の Sweeper と routeGuide を使用）。
 * - 到達できた場合は選択肢列（不要な回り道を除去して最短化したもの）、到達時点の条件変数、.limtest 用のテストコード例を出力する。未到達の場合は到達条件と関連変数の更新行をヒントとして出力する。
 * - --ending はエンディング種別（bad など）またはタイトル（title= の部分一致）で探索し、--endings は全エンディングの到達可否を一覧表示する。
 * - 行範囲外や末尾以降に実行文がない行は探索せず終了コード 2 を返し、コメント・空行は直後の実行文へ補正する。終了コードは 0（到達）、1（未到達）、2（位置指定エラー）。
 * - パック内シナリオ（packs/<id>/scenario/<ファイル名>:<行> など）は全パックをマージして該当パックを最優先にした状態で探索する（lim test はパック非対応のためテストコード例は省略）。
 */
export async function runReach(
  dir: string,
  target: string,
  o: { timeoutSeconds?: number; json?: boolean; language?: "ja" | "en"; ending?: string; endings?: boolean } = {},
): Promise<0 | 1 | 2> {
  const ctx = await loadContext(dir);
  const p = readProjectScripts(ctx);
  const en = o.language === "en";
  const fail = (message: string, code: 1 | 2) => {
    if (o.json) console.log(JSON.stringify({ ok: false, target: o.ending ?? target, error: message }, null, 2));
    else console.error(`lim reach: ${message}`);
    return code;
  };
  const budgetMs = Math.max(1, o.timeoutSeconds ?? 30) * 1000;
  if (o.endings) return await reachEndings(ctx, p, budgetMs, o);
  if (o.ending !== undefined) {
    const r = await findEndingReach(ctx, p, o.ending, budgetMs);
    if (!r) return fail(en ? `No ending matches ${o.ending} (write a kind such as bad, or part of a title=)` : `${o.ending} に当たるエンディングがありません（bad などの種類か、title= の名前の一部を書きます）`, 2);
    return printReach(r, o);
  }
  // パック内シナリオ（packs/<id>/scenario/…）が指定された場合は、本体に全パックを重ねて対象パックを最優先にした構成で探索する
  const inPack = packPlace(overlayPacks(ctx), target);
  const q = inPack ? packProjectScripts(ctx, inPack.pack) : p;
  const sought = inPack ? inPack.rest : target;
  const placeOf = (file: string) => q.overlay?.place(file) ?? file;
  // 探索開始前に位置指定の妥当性を検証する（存在しない行やコメント行でタイムアウトまで待機しないため）
  const where = reachPlace(sought, q);
  const missing = () => fail(en ? `${target} doesn't exist (write file#label, file:line or file)` : `${target} がありません（ファイル#ラベル、ファイル:行、ファイルのどれかで書きます）`, 1);
  // パックパス形式で指定されたが、当該パック自身にはそのシナリオが存在しない（本体側のシナリオにフォールバックした）場合はエラーにする
  if (inPack && !("problem" in where && where.problem === "missing") && q.overlay!.owner((where as { file: string }).file) !== inPack.pack) return missing();
  if ("problem" in where && where.problem === "outside") {
    return fail(en ? `${target} is outside the lines of ${placeOf(where.file)}.lim (1 to ${where.lines})` : `${target} は ${placeOf(where.file)}.lim の行の範囲（1〜${where.lines} 行）の外です`, 2);
  }
  if ("problem" in where && where.problem === "after-last") {
    return fail(en ? `${target} is a comment or blank line with no statement after it in ${placeOf(where.file)}.lim` : `${target} はコメントか空行で、${placeOf(where.file)}.lim のその行より後に文がありません`, 2);
  }
  if (!("problem" in where) && where.from !== undefined && !o.json) {
    const next = `${placeOf(where.file)}:${where.line}`;
    console.log(en ? `${target} is a comment or blank line, so searching from the next statement line, ${next}` : `${target} はコメントか空行なので、次の文の行 ${next} で探します`);
  }
  const found = await findReach(ctx, q, sought, budgetMs);
  if (!found) return missing();
  // パック内シナリオの探索結果では target と requested もパック基準の表示パスに揃える
  const r = inPack ? placed({ ...found, target: found.target === sought ? target : `${placeOf(found.file)}:${found.line}`, ...(found.requested !== undefined ? { requested: target } : {}) }, q.overlay!, inPack.pack) : found;
  return printReach(r, o);
}

/** 単一の到達探索結果を出力し、終了コード（0: 到達、1: 未到達）を返す。 */
function printReach(r: ReachResult, o: { timeoutSeconds?: number; json?: boolean; language?: "ja" | "en" }): 0 | 1 {
  const en = o.language === "en";
  // lim test はパック内シナリオを実行対象にしないため、パック探索時はテストコード例を出力しない
  const test = r.found && !r.pack;
  if (o.json) {
    console.log(JSON.stringify({ ok: r.found, ...r, ...(test ? { test: reachTestText(r, en ? "en" : "ja") } : {}) }, null, 2));
    return r.found ? 0 : 1;
  }
  const at = `${r.file}.lim:${r.line}`;
  const name = r.ending ? (en ? `the ending ${endingLabel(r.ending)}` : `エンディング ${endingLabel(r.ending)}`) : r.target;
  if (r.found) {
    console.log(en ? `Choices that reach ${name} (${at}) from the start:` : `はじめから ${name}（${at}）へ届く選び方:`);
    if (r.choices.length === 0) console.log(en ? "  (no choices; it's reached by going straight)" : "  （選択肢なし。そのまま進めば届きます）");
    r.choices.forEach((c, i) => console.log(`  ${i + 1}. ${c.file}.lim:${c.line}  ${c.text !== "" ? (en ? `"${c.text}"` : `「${c.text}」`) : ""}${en ? ` (option ${c.picked + 1} of ${c.count})` : `（${c.count} 個のうち ${c.picked + 1} 番目）`}`));
    if (r.variables.length > 0) {
      console.log(en ? "\nVariables when it gets there:" : "\n届いた時点の変数:");
      for (const v of r.variables) console.log(`  ${v.path} = ${typeof v.value === "string" ? JSON.stringify(v.value) : display(v.value) || "null"}${v.file ? (en ? ` (set at ${v.file}.lim:${v.line})` : `（${v.file}.lim:${v.line} で決めた）`) : ""}`);
    }
  } else {
    console.log(en ? `No way to reach ${name} (${at}) was found${r.reason === "timeout" ? ` within ${o.timeoutSeconds ?? 30} seconds (raise --timeout)` : " (no choice reaches it)"}` : `${name}（${at}）へ届く選び方は見つかりませんでした${r.reason === "timeout" ? `（${o.timeoutSeconds ?? 30} 秒で探し終わりませんでした。--timeout で延ばせます）` : "（どの選び方でも届きません）"}`);
  }
  if (r.hints.conditions.length > 0) {
    console.log(en ? "\nConditions to get in:" : "\n入る条件:");
    for (const c of r.hints.conditions) console.log(`  ${c.text}  (${c.file}.lim:${c.line})`);
  }
  if (!r.found && r.hints.setters.length > 0) {
    console.log(en ? "\nLines that set the variables in the conditions:" : "\n条件の変数を決める行:");
    for (const s of r.hints.setters) console.log(`  ${s.path ? `${s.path}  ` : ""}${s.file}.lim:${s.line}`);
  }
  if (test) console.log(`\n${en ? "As a test (tests/*.limtest):" : "テストにするなら（tests/*.limtest）:"}\n${reachTestText(r, en ? "en" : "ja").split("\n").map((l) => `  ${l}`).join("\n")}`);
  return r.found ? 0 : 1;
}

/**
 * lim reach --endings: プロジェクト内の全エンディング箇所についてエントリポイントからの到達可否を探索し一覧表示する。
 * 到達可能なものはテストコード例（expect ending）、未到達のものは理由と到達条件を出力する。すべて到達可能なら 0、1 つでも未到達があれば 1 を返す。
 */
async function reachEndings(ctx: Context, p: ProjectScripts, budgetMs: number, o: { timeoutSeconds?: number; json?: boolean; language?: "ja" | "en" }): Promise<0 | 1> {
  const en = o.language === "en";
  const results: ReachResult[] = [];
  for (const x of allEndingSites(ctx, p)) {
    const s = x.site;
    const r = await reachAt(ctx, x, budgetMs);
    if (r) results.push({ ...r, ending: { query: s.ref.title ?? s.ref.kind, kind: s.ref.kind, ...(s.ref.title ? { title: s.ref.title } : {}) } });
  }
  const ok = results.every((r) => r.found);
  if (o.json) {
    const endings = results.map((r) => ({
      kind: r.ending!.kind,
      ...(r.ending!.title ? { title: r.ending!.title } : {}),
      file: r.file,
      line: r.line,
      found: r.found,
      ...(r.reason ? { reason: r.reason } : {}),
      choices: r.choices,
      ...(r.pack ? { pack: r.pack } : {}),
      ...(r.found ? (r.pack ? {} : { test: reachTestText(r, en ? "en" : "ja") }) : { conditions: r.hints.conditions }),
    }));
    console.log(JSON.stringify({ ok, endings }, null, 2));
    return ok ? 0 : 1;
  }
  if (results.length === 0) {
    console.log(en ? "This project has no endings (an ending is a command that ends play, written with ending= or title=)" : "エンディングがありません（プレイを終える命令に ending= か title= を書いたものがエンディングです）");
    return 0;
  }
  for (const r of results) {
    const label = endingLabel(r.ending!);
    const at = `${r.file}.lim:${r.line}`;
    if (r.found) {
      const picks = r.choices.length === 0 ? (en ? "no choices" : "選択肢なし") : en ? `${r.choices.length} choice(s)` : `選択 ${r.choices.length} 回`;
      console.log(en ? `Reached: ${label} (${at}, ${picks})` : `届く: ${label}（${at}、${picks}）`);
    } else {
      const why = r.reason === "timeout" ? (en ? `not found within ${o.timeoutSeconds ?? 30} seconds` : `${o.timeoutSeconds ?? 30} 秒で見つからない`) : en ? "no choice reaches it" : "どの選び方でも届かない";
      console.log(en ? `Not reached: ${label} (${at}, ${why})` : `届かない: ${label}（${at}、${why}）`);
      for (const c of r.hints.conditions) console.log(`  ${c.text}  (${c.file}.lim:${c.line})`);
    }
  }
  const tests = results.filter((r) => r.found && !r.pack).map((r) => reachTestText(r, en ? "en" : "ja"));
  if (tests.length > 0) console.log(`\n${en ? "As tests (tests/*.limtest):" : "テストにするなら（tests/*.limtest）:"}\n${tests.join("\n\n").split("\n").map((l) => (l === "" ? "" : `  ${l}`)).join("\n")}`);
  return ok ? 0 : 1;
}
