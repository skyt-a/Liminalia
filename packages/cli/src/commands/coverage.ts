import { existsSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { endingKinds, endingLabel, endingSitesIn, parse, promisedTargets, type EndingKinds, type EndingRef, type Registry, type Script, type Statement, type TargetHook } from "@liminalia/lang";
import { listScenarioFiles, loadScenarioSource } from "@liminalia/project";
import { coverage, routeCoverage, type CoverageReport } from "@liminalia/runtime";
import { loadContext, runtimeOptionsOf, type Context } from "../context.ts";
import { overlayForPack, overlayOf, overlayPacks, type OverlayPack } from "../pack-overlay.ts";
import { githubAnnotation } from "./check.ts";
import { reachHints, readProjectScripts, type ReachHints } from "./reach.ts";

/** ゲーム終了コマンドの行における表示名とエンディング参照情報（ending= も title= も無い場合は ref が null）。 */
export interface EndingSiteName {
  /** レポート出力用の表示名（例: `bad「沈黙」（ファイル:行）`。ending= も title= も無ければ `@コマンド名（ファイル:行）`）。 */
  name: string;
  ref: EndingRef | null;
}

/**
 * ゲーム終了コマンド（仕様上 ends を持つ @title-screen など）の「ファイル:行」から表示名・エンディング情報へのマップを構築する。
 * 表示名は種別とタイトル（endingLabel）に位置を添えた形式。種別はシナリオ原文から取得するため、多言語プロジェクトでも実行言語に依存しない。
 * place は表示名に使うファイル位置の変換関数（パックのオーバーレイ時にパス表記へ変換するため。省略時はシナリオ名をそのまま使う）。
 */
export function endingSites(scripts: ReadonlyMap<string, { script: Script }>, registry: Registry, kinds?: EndingKinds, place: (file: string) => string = (file) => file): Map<string, EndingSiteName> {
  const out = new Map<string, EndingSiteName>();
  const visit = (file: string, body: Statement[], refs: ReadonlyMap<number, EndingRef>, macros: ReadonlySet<string>) => {
    for (const s of body) {
      if (s.kind === "command" && registry.get(s.name)?.ends && !macros.has(s.name)) {
        const ref = refs.get(s.line) ?? null;
        // 表示名には出力用パス（パック内シナリオなら packs/<フォルダ>/scenario/<シナリオ名>）を使い、マップのキーはランタイム上のシナリオ名を維持する
        out.set(`${file}:${s.line}`, { name: `${ref ? endingLabel(ref) : `@${s.name}`}（${place(file)}:${s.line}）`, ref });
      }
      if (s.kind === "if") for (const b of s.branches) visit(file, b.body, refs, macros);
      // @define マクロ内の終了コマンドも @with 経由で実行され得るため集計対象に含める（@liminalia/lang の endingSitesIn と同様）
      if (s.kind === "define") visit(file, s.body, refs, macros);
    }
  };
  for (const [file, { script }] of scripts) {
    // 下書き（// lim: draft）はカバレッジ実行の対象外であるため、内部の終了コマンドも母数に含めない
    if (script.draft) continue;
    // 組み込みコマンドと同名のマクロ（同一ファイルまたは @use 先の @define）がある場合は実行時にマクロが優先されるため、
    // そのコマンド呼び出しはゲーム終了コマンドとして扱わない
    const macros = new Set<string>();
    const collect = (f: string) => {
      const sc = scripts.get(f);
      if (sc) for (const t of sc.script.body) if (t.kind === "define") macros.add(t.name);
    };
    collect(file);
    for (const s of script.body) if (s.kind === "use") collect(s.file);
    visit(file, script.body, new Map(endingSitesIn(file, script, registry, kinds).map((x) => [x.line, x.ref])), macros);
  }
  return out;
}

/** エンディング種別ごとの到達数と総数を集計する（種別名でソート。ending= 未指定の終了箇所は集計外）。 */
export function endingKindCounts(sites: ReadonlyMap<string, EndingSiteName>, reached: ReadonlySet<string>): Record<string, { reached: number; total: number }> {
  const out: Record<string, { reached: number; total: number }> = {};
  for (const { name, ref } of sites.values()) {
    if (!ref) continue;
    const c = (out[ref.kind] ??= { reached: 0, total: 0 });
    c.total++;
    if (reached.has(name)) c.reached++;
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * lim coverage [プロジェクト] [--runs 8] [--seeds 1] [--route-runs 8] [--json] [--min-lines 80] [--require-endings] [--github]
 * 全シナリオファイルをヘッドレスで実行し、未選択の選択肢へ分岐を広げながら最大 --runs 回走査して、本文の行カバレッジと実行時診断を出力する
 * （全分岐を網羅したファイルは上限回数より前に終了し、未網羅の分岐が残ったファイルはその旨を表示する）。
 * --seeds N で乱数シードを 1〜N に変えて実行し、random 分岐を網羅できるようにする（実行エンジンは Studio の全ルートテストと同じ @liminalia/runtime の coverage）。
 * 続けてエントリシナリオ（liminalia.json の entry）からファイルをまたいで最大 --route-runs 回通し実行し（routeCoverage。ファイル間の変数状態を引き継ぐ）、
 * 各エンディング（@title-screen ending= などの終了コマンド）への到達状況と、全分岐を網羅したか上限で打ち切ったかを出力する（--route-runs 0 でスキップ）。
 * CI 判定基準: --min-lines N は本文到達率が N% 未満の場合、--require-endings は未到達エンディングがある場合に失敗とする。
 * --json は JSON 形式で出力し、--github は実行時診断および基準未達を GitHub Actions のアノテーション形式でも出力する。
 * 追加パック（packs/<フォルダ>/scenario）のシナリオも、本体に全パックを重ねたうえで対象パックを最優先にした状態でファイル単位カバレッジを計測し（--min-lines の集計対象）、
 * さらに全パックをビルド時と同じ順で重ねたエントリからの通し実行も行って、パック内シナリオの本文到達数とエンディング到達状況を計測する（--require-endings の集計対象）。
 */
export interface CoverageCliOptions {
  /** テキスト出力の代わりに JSON 形式で結果を出力する。 */
  json?: boolean;
  /** 本文の行カバレッジ（%）がこの値を下回る場合に失敗とする。 */
  minLines?: number;
  /** 未到達のエンディングが 1 件でもあれば失敗とする。 */
  requireEndings?: boolean;
  /** GitHub Actions のアノテーション（::error 形式）も併せて出力する。 */
  github?: boolean;
}

export async function runCoverage(dir: string, runs: number, seeds = 1, routeRuns = 8, o: CoverageCliOptions = {}): Promise<boolean> {
  const ctx = await loadContext(dir);
  const scenario = ctx.project.paths.scenario;
  const files = listScenarioFiles(scenario).map((f) => f.name);
  // コマンド仕様が宣言するジャンプ先候補を集めるため全シナリオをパースする（ヘッドレス実行で一度も選択肢に現れなかった遷移先を警告するため）
  const scripts = new Map<string, { script: Script; text: string }>();
  // UTF-8 で読み込めないシナリオがある場合は文字化けしたまま実行せずエラーで中断する
  for (const f of files) {
    const text = loadScenarioSource(scenario, f);
    scripts.set(f, { script: parse(text, f, { speakers: ctx.cast.speakers }), text });
  }
  const hooks = new Map<string, TargetHook>();
  for (const c of ctx.combined.commands) if (c.targets) hooks.set(c.name, c.targets.bind(c));
  const dataDir = ctx.project.paths.data;
  const data = (name: string): unknown => {
    const path = resolve(dataDir, ...name.split("/"));
    if (!path.startsWith(dataDir + sep) || !existsSync(path)) return undefined;
    try {
      return JSON.parse(readFileSync(path, "utf8"));
    } catch {
      // 読み込めないデータファイルは未定義扱いとして実行を続ける（JSON 構文エラーなどは lim check 側で検出する）
      return undefined;
    }
  };
  const seedList = Array.from({ length: Math.max(1, seeds) }, (_, i) => i + 1);
  const main = await coverage({
    files,
    loadSource: async (f) => loadScenarioSource(scenario, f),
    runtime: runtimeOptionsOf(ctx),
    runs,
    seeds: seedList,
    promised: promisedTargets({ scripts, registry: ctx.registry, hooks, data }),
  });
  // パック内のシナリオは、本体に全パックを重ねつつ対象パックを末尾（最優先）に置いてファイル単位でカバレッジを計測する（表示パスは packs/<フォルダ>/scenario/<シナリオ名>）
  const byPack = await packFileCoverage(ctx, files, runs, seedList);
  const packs = byPack.packs;
  // file はレポート表示上のパス、name はランタイム上のシナリオ名、pack は対象パック情報
  const report: { files: (CoverageReport["files"][number] & { pack?: OverlayPack; name: string })[]; diagnostics: CoverageReport["diagnostics"]; endings: Map<string, number> } = {
    files: [...main.files.map((f) => ({ ...f, name: f.file })), ...byPack.files],
    diagnostics: [...main.diagnostics],
    endings: new Map(main.endings),
  };
  mergeDiagnostics(report.diagnostics, byPack.diagnostics);
  for (const [k, v] of byPack.endings) report.endings.set(k, (report.endings.get(k) ?? 0) + v);

  let all = 0;
  let hit = 0;
  const unreached: { file: string; reached: number; total: number }[] = [];
  for (const f of report.files) {
    const t = f.lines.length;
    const h = f.reached.size;
    all += t;
    hit += h;
    if (h < t) unreached.push({ file: f.file, reached: h, total: t });
  }
  const percent = (n: number) => Math.round((n / Math.max(all, 1)) * 1000) / 10;
  const diagnostics = [...report.diagnostics].sort((a, b) => b.count - a.count);

  // ---- エントリからのファイル横断ルートカバレッジ ----
  const sites = endingSites(scripts, ctx.registry, endingKinds(ctx.project.config.endingKinds));
  const route =
    routeRuns > 0
      ? await routeCoverage({
          entry: ctx.project.config.entry,
          loadSource: async (f) => loadScenarioSource(scenario, f),
          runtime: runtimeOptionsOf(ctx),
          runs: routeRuns,
          seeds: Array.from({ length: Math.max(1, seeds) }, (_, i) => i + 1),
          endings: new Map([...sites].map(([site, x]) => [site, x.name])),
        })
      : null;
  let routeHit = 0;
  if (route) for (const f of report.files) if (!f.pack) routeHit += countReached(f.lines, route.reached.get(f.file));
  const names = new Set([...sites.values()].map((x) => x.name));
  const reachedEndings = route ? [...route.endings].filter(([name]) => names.has(name)).sort((a, b) => b[1] - a[1]) : [];
  const otherEndings = route ? [...route.endings].filter(([name]) => !names.has(name)).sort((a, b) => b[1] - a[1]) : [];
  const missed = route ? [...names].filter((n) => !route.endings.has(n)) : [];
  // 未到達エンディングへの到達ヒント（到達条件と関連変数の代入箇所。具体的な到達ルート探索は lim reach で行う）
  const siteOf = new Map([...sites].map(([site, x]) => [x.name, site] as const));
  // エンディング種別ごとの到達数集計（ending= 指定のある終了箇所のみ）
  const kinds = route ? endingKindCounts(sites, new Set(route.endings.keys())) : {};
  const project = missed.length > 0 ? readProjectScripts(ctx, scripts) : null;
  const hints = new Map<string, { site: string; hints: ReachHints }>();
  for (const name of missed) {
    const site = siteOf.get(name);
    const m = site ? /^(.+):(\d+)$/.exec(site) : null;
    if (m && project) hints.set(name, { site: site!, hints: reachHints(project, m[1]!, Number(m[2])) });
  }
  const siteKey = ({ code, file, line }: { code: string; file: string; line: number }) => JSON.stringify([code, file, line]);
  const reported = new Set(report.diagnostics.map((x) => siteKey(x.diagnostic)));
  const isFresh = (x: CoverageReport["diagnostics"][number]) => !reported.has(siteKey(x.diagnostic));
  const fresh = route ? route.diagnostics.filter(isFresh).sort((a, b) => b.count - a.count) : [];

  // ---- 全パックをビルド時と同じ順で重ねたエントリからの通し実行（パック内シナリオの本文とエンディング） ----
  const packRoute = routeRuns > 0 && packs.length > 0 ? await packRouteCoverage(ctx, files, packs, report.files, routeRuns, seedList) : null;
  const packFresh = packRoute ? packRoute.diagnostics.filter(isFresh) : [];

  // ---- CI 合格基準の判定 ----
  const tooFew = o.minLines !== undefined && percent(hit) < o.minLines;
  const missedRequired = o.requireEndings === true && ((route !== null && missed.length > 0) || (packRoute !== null && packRoute.missed.length > 0));
  const ok = report.diagnostics.length === 0 && fresh.length === 0 && packFresh.length === 0 && !tooFew && !missedRequired;

  if (o.json) {
    console.log(
      JSON.stringify(
        {
          ok,
          lines: { reached: hit, total: all, percent: percent(hit) },
          files: report.files.map((f) => ({ file: f.file, reached: f.reached.size, total: f.lines.length, complete: f.complete })),
          endings: Object.fromEntries(report.endings),
          diagnostics: diagnostics.map(({ diagnostic, count }) => ({ ...diagnostic, count })),
          ...(route
            ? {
                route: {
                  entry: ctx.project.config.entry,
                  runs: route.runs.length,
                  complete: route.complete,
                  lines: { reached: routeHit, total: all, percent: percent(routeHit) },
                  endings: Object.fromEntries(reachedEndings),
                  kinds,
                  missedEndings: missed,
                  missedHints: Object.fromEntries([...hints].map(([name, h]) => [name, { reach: `lim reach ${h.site}`, ...h.hints }])),
                  otherEndings: Object.fromEntries(otherEndings),
                  diagnostics: fresh.map(({ diagnostic, count }) => ({ ...diagnostic, count })),
                  ...(packRoute
                    ? {
                        packs: {
                          runs: packRoute.runs,
                          complete: packRoute.complete,
                          lines: { reached: packRoute.reached, total: packRoute.total, percent: Math.round((packRoute.reached / Math.max(packRoute.total, 1)) * 1000) / 10 },
                          endings: Object.fromEntries(packRoute.endings),
                          missedEndings: packRoute.missed,
                          diagnostics: packFresh.map(({ diagnostic, count }) => ({ ...diagnostic, count })),
                        },
                      }
                    : {}),
                },
              }
            : {}),
          ...(o.minLines !== undefined ? { minLines: o.minLines } : {}),
        },
        null,
        2,
      ),
    );
  } else {
    console.log(`到達した本文: ${hit}/${all} 行（${percent(hit).toFixed(1)}%）`);
    console.log(`終了の理由: ${[...report.endings].map(([k, v]) => `${k} ${v}`).join(" / ")}`);
    if (unreached.length) console.log(`未到達の行があるファイル:\n${unreached.map((u) => `  ${u.file}: ${u.reached}/${u.total}`).join("\n")}`);
    const cut = report.files.filter((f) => !f.complete).map((f) => f.file);
    if (cut.length > 0) console.log(`探索の上限で打ち切ったファイル: ${cut.length} 件（${cut.slice(0, 10).join("、")}${cut.length > 10 ? ` ほか ${cut.length - 10} 件` : ""}。試行回数の上限は --runs ${runs}）`);
    console.log(`エラーと警告: ${report.diagnostics.length} 種類`);
    for (const { diagnostic: d, count } of diagnostics.slice(0, 40)) console.log(`  ${count}× ${d.code} ${d.file}:${d.line} ${d.message}`);
    if (route) {
      const how = route.complete ? "探索候補を試し終えました" : `探索の上限で打ち切りました。試行回数の上限は --route-runs ${routeRuns}`;
      console.log(`\nはじめから（${ctx.project.config.entry}）ファイルをまたいで ${route.runs.length} 回流しました（変数を引き継ぐ。${how}）:`);
      console.log(`  到達した本文: ${routeHit}/${all} 行（${percent(routeHit).toFixed(1)}%）`);
      if (Object.keys(kinds).length > 0) console.log(`  エンディングの種類ごと（届いた数 / 全部）: ${Object.entries(kinds).map(([k, c]) => `${k} ${c.reached}/${c.total}`).join("、")}`);
      if (reachedEndings.length > 0) {
        console.log("  届いたエンディング:");
        for (const [name, n] of reachedEndings) console.log(`    ${name}: ${n} 回`);
      }
      if (missed.length > 0) {
        console.log("  届かなかったエンディング（選び方を増やすなら --route-runs、random の分かれなら --seeds。届く選び方は lim reach で探せます）:");
        for (const name of missed) {
          console.log(`    ${name}`);
          const h = hints.get(name);
          if (!h) continue;
          for (const c of h.hints.conditions) console.log(`      入る条件: ${c.text}（${c.file}.lim:${c.line}）`);
          for (const w of h.hints.setters.slice(0, 5)) console.log(`      条件の変数を決める行: ${w.path ? `${w.path} ` : ""}${w.file}.lim:${w.line}`);
          console.log(`      lim reach ${h.site}`);
        }
      }
      if (otherEndings.length > 0) {
        console.log("  ほかの終わり方:");
        for (const [name, n] of otherEndings) console.log(`    ${name}: ${n} 回`);
      }
      if (names.size === 0) console.log("  プレイを終える命令（@title-screen など）がありません。終わり方はファイルの終わりで数えています");
      if (fresh.length > 0) {
        console.log(`  ファイルをまたいだときだけ出たエラーと警告: ${fresh.length} 種類`);
        for (const { diagnostic: d, count } of fresh.slice(0, 40)) console.log(`    ${count}× ${d.code} ${d.file}:${d.line} ${d.message}`);
      }
    }
    if (packRoute) {
      const how = packRoute.complete ? "探索候補を試し終えました" : `探索の上限で打ち切りました。試行回数の上限は --route-runs ${routeRuns}`;
      console.log(`\nすべてのパックを重ねて、はじめから（${ctx.project.config.entry}）ファイルをまたいで ${packRoute.runs} 回流しました（${how}）:`);
      console.log(`  到達したパックの本文: ${packRoute.reached}/${packRoute.total} 行`);
      if (packRoute.endings.size > 0) {
        console.log("  届いたエンディング:");
        for (const [name, n] of packRoute.endings) console.log(`    ${name}: ${n} 回`);
      }
      if (packRoute.missed.length > 0) {
        console.log("  届かなかったパックのエンディング（届く選び方は lim reach で探せます）:");
        for (const name of packRoute.missed) console.log(`    ${name}`);
      }
      if (packFresh.length > 0) {
        console.log(`  パックを重ねたときだけ出たエラーと警告: ${packFresh.length} 種類`);
        for (const { diagnostic: d, count } of packFresh.slice(0, 40)) console.log(`    ${count}× ${d.code} ${d.file}:${d.line} ${d.message}`);
      }
    }
    if (tooFew) console.log(`\n--min-lines ${o.minLines}: 到達した本文が ${percent(hit).toFixed(1)}% で、基準より低いため失敗にします`);
    if (missedRequired) console.log(`\n--require-endings: 届かなかったエンディングが ${missed.length + (packRoute?.missed.length ?? 0)} 件あるため失敗にします`);
  }
  if (o.github) {
    // 実行時診断と CI 基準未達を GitHub Actions のアノテーションとして出力する
    const packPlaces = new Set(report.files.filter((f) => f.pack).map((f) => f.file));
    const pathOf = (file: string) => (file === "" ? "" : relative(process.cwd(), packPlaces.has(file) ? join(ctx.project.root, `${file}.lim`) : join(scenario, `${file}.lim`)).split(sep).join("/"));
    for (const { diagnostic: d } of [...diagnostics, ...fresh, ...packFresh]) console.log(githubAnnotation(d, pathOf(d.file)));
    if (tooFew) console.log(`::error title=lim coverage::${`到達した本文が ${percent(hit).toFixed(1)}% で、--min-lines ${o.minLines} より低い`}`);
    for (const name of [...missed, ...(packRoute?.missed ?? [])]) console.log(`::${o.requireEndings ? "error" : "warning"} title=lim coverage::${`届かなかったエンディング: ${name}`.replace(/%/g, "%25")}`);
  }
  return ok;
}

/**
 * 追加パック（packs/<フォルダ>/scenario）内のシナリオをファイル単位でカバレッジ実行する（lim coverage と MCP の coverage で共通利用）。
 * 本体に全パックを重ねたうえで対象パックを末尾（最優先）にして実行する（データファイルも同様にオーバーレイ。pack-overlay.ts 参照）。
 * file はレポート表示上のパス（packs/<フォルダ>/scenario/<シナリオ名>）、name はランタイム上のシナリオ名、mainNames は本体側のシナリオ名一覧。
 */
export async function packFileCoverage(
  ctx: Context,
  mainNames: readonly string[],
  runs: number,
  seeds: readonly number[] = [1],
): Promise<{ packs: OverlayPack[]; files: (CoverageReport["files"][number] & { pack: OverlayPack; name: string })[]; diagnostics: CoverageReport["diagnostics"]; endings: Map<string, number> }> {
  const packs = overlayPacks(ctx);
  const hooks = new Map<string, TargetHook>();
  for (const c of ctx.combined.commands) if (c.targets) hooks.set(c.name, c.targets.bind(c));
  const out = { packs, files: [] as (CoverageReport["files"][number] & { pack: OverlayPack; name: string })[], diagnostics: [] as CoverageReport["diagnostics"], endings: new Map<string, number>() };
  for (const pack of packs) {
    const ov = overlayForPack(ctx, packs, pack);
    const read = ov.read(mainNames);
    const r = await coverage({ files: pack.names, loadSource: ov.loadSource, runtime: ov.runtime, runs, seeds, promised: promisedTargets({ scripts: read, registry: ctx.registry, hooks, data: ov.data }) });
    out.files.push(...r.files.map((f) => ({ ...f, file: ov.place(f.file), name: f.file, pack })));
    mergeDiagnostics(out.diagnostics, r.diagnostics.map((x) => ({ ...x, diagnostic: { ...x.diagnostic, file: x.diagnostic.file === "" ? "" : ov.place(x.diagnostic.file) } })));
    for (const [k, v] of r.endings) out.endings.set(k, (out.endings.get(k) ?? 0) + v);
  }
  return out;
}

/** lines は本文行の重複のない一覧。到達側の Set をそのまま照合に使う。 */
function countReached(lines: readonly number[], reached?: ReadonlySet<number>): number {
  if (!reached) return 0;
  let count = 0;
  for (const line of lines) if (reached.has(line)) count++;
  return count;
}

/** 同一箇所・同一内容の実行時診断の件数を合算する（本体と各パックのファイル単位実行結果のマージ用）。 */
function mergeDiagnostics(into: CoverageReport["diagnostics"], more: CoverageReport["diagnostics"]): void {
  if (!more.length) return;
  const key = ({ diagnostic: d }: CoverageReport["diagnostics"][number]) => JSON.stringify([d.code, d.file, d.line, d.message]);
  const index = new Map(into.map((x) => [key(x), x]));
  for (const x of more) {
    const k = key(x);
    const same = index.get(k);
    if (same) same.count += x.count;
    else {
      const added = { ...x };
      index.set(k, added);
      into.push(added);
    }
  }
}

/**
 * 本体に全パックをビルド時と同じ順で重ねてエントリから通し実行する。
 * オーバーレイ後に有効なパック内シナリオの本文到達行数と、パック内エンディングへの到達状況を返す（パス表記は packs/<フォルダ>/scenario/<シナリオ名>）。
 */
async function packRouteCoverage(
  ctx: Context,
  mainNames: readonly string[],
  packs: readonly OverlayPack[],
  files: readonly { pack?: OverlayPack; name: string; lines: number[] }[],
  runs: number,
  seeds: readonly number[],
): Promise<{ runs: number; complete: boolean; reached: number; total: number; endings: Map<string, number>; missed: string[]; diagnostics: { diagnostic: CoverageReport["diagnostics"][number]["diagnostic"]; count: number }[] }> {
  const ov = overlayOf(ctx, packs);
  const scripts = ov.read(mainNames);
  const sites = endingSites(scripts, ctx.registry, endingKinds(ctx.project.config.endingKinds), ov.place);
  const route = await routeCoverage({ entry: ctx.project.config.entry, loadSource: ov.loadSource, runtime: ov.runtime, runs, seeds, endings: new Map([...sites].map(([site, x]) => [site, x.name])) });
  // 最終オーバーレイで有効になるパック内シナリオの本文のみ集計する（後続パックに同名シナリオで上書きされたものは除外）
  let reached = 0;
  let total = 0;
  for (const f of files) {
    if (!f.pack || ov.owner(f.name) !== f.pack) continue;
    total += f.lines.length;
    reached += countReached(f.lines, route.reached.get(f.name));
  }
  const own = [...sites].filter(([site]) => ov.owner(site.slice(0, site.lastIndexOf(":"))) !== null).map(([, x]) => x.name);
  const names = new Set([...sites.values()].map((x) => x.name));
  return {
    runs: route.runs.length,
    complete: route.complete,
    reached,
    total,
    endings: new Map([...route.endings].filter(([name]) => names.has(name)).sort((a, b) => b[1] - a[1])),
    missed: own.filter((name) => !route.endings.has(name)),
    diagnostics: route.diagnostics.map((x) => ({ ...x, diagnostic: { ...x.diagnostic, file: x.diagnostic.file === "" ? "" : ov.place(x.diagnostic.file) } })).sort((a, b) => b.count - a.count),
  };
}
