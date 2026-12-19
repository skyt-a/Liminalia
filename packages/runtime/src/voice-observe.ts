import { autoVoicedLines, packCombinations, voiceLines, type Script } from "@liminalia/lang";
import { explore } from "./route.ts";
import type { RuntimeOptions } from "./runtime.ts";

/** 1 試行あたりの最大ページ数上限（無限ループ構造のシナリオでも確実に停止させる）。 */
const MAX_PAGES = 200_000;

/**
 * エントリ位置からシナリオをヘッドレスで複数ルート探索し、各台詞キー（`voiceLines`）に対して実際に割り当てられた `@voice-auto` 連番を収集する
 * （`lim voice-lock` および Studio の「番号を固定」機能で使用）。
 * 既存の連番ロックがない状態での現在の発番結果を確定させる用途のため、渡された `runtime` 設定に `voiceLock` が含まれていても意図的に無効化して実行する。
 * 選択肢は未探索分岐を広げる戦略（route.ts の `explore`）で最大 `runs` 回試行し、全候補を網羅した時点で早期終了する。
 */
export async function observeVoiceNumbers(o: {
  scripts: ReadonlyMap<string, Script>;
  entry: string;
  loadSource(file: string): Promise<string>;
  runtime: RuntimeOptions;
  runs: number;
  /**
   * 追加コンテンツパック（`packs/<name>/scenario`）ごとのシナリオ AST とソース取得関数の配列。
   * プレイヤーが任意の組み合わせでパックを導入し得るため、本体のみに加えて 1 パック・2 パック…の組み合わせ順（@liminalia/lang の `packCombinations`、
   * 同名ファイルは後のパックが上書き）でも探索を実行し、パック固有の台詞行のボイス連番を収集する（本体にも存在する台詞は本体単独実行時の番号を維持）。
   * 小さい組み合わせから順に実行し、既に番号が確定した台詞には後続の組み合わせでの番号を追加しない。
   * 未確定の自動ボイス対象行（`autoVoicedLines`）が残っていない組み合わせは実行をスキップする。
   */
  packs?: readonly { scripts: ReadonlyMap<string, Script>; source(file: string): string | undefined }[];
}): Promise<Map<string, Set<number>>> {
  const seen = await observeOnce(o.scripts, o.entry, (file) => o.loadSource(file), o.runtime, o.runs);
  const mainKeys = new Set([...o.scripts.values()].flatMap((script) => voiceLines(script).map((l) => l.key)));
  const packs = (o.packs ?? []).filter((p) => p.scripts.size > 0);
  const packKeys = packs.map((p) => new Set([...p.scripts.values()].flatMap((script) => voiceLines(script).map((l) => l.key)).filter((k) => !mainKeys.has(k))));
  for (const combo of packCombinations(packs.length)) {
    if (combo.length === 0) continue;
    const chosen = combo.map((i) => packs[i]!);
    const set = new Map([...o.scripts, ...chosen.flatMap((p) => [...p.scripts])]);
    // 今回のパック構成で自動ボイスが鳴り得る行（`autoVoicedLines`）のうち、まだ連番を収集していないパック固有の台詞行を抽出する
    const voiced = autoVoicedLines(set, { entry: o.entry });
    const wanted = new Set<string>();
    for (const [name, script] of set) {
      if (!chosen.some((p) => p.scripts.get(name) === script)) continue;
      for (const l of voiceLines(script)) if (voiced.has(`${l.file}:${l.line}`) && combo.some((i) => packKeys[i]!.has(l.key)) && !seen.has(l.key)) wanted.add(l.key);
    }
    if (wanted.size === 0) continue;
    const source = async (file: string) => {
      // 当該パック組み合わせに含まれない別パック専用ファイルへのジャンプが発生した場合は、空シナリオとして安全に終端扱いとする
      if (!set.has(file)) return "";
      for (const p of [...chosen].reverse()) {
        const text = p.source(file);
        if (text !== undefined) return text;
      }
      return o.loadSource(file);
    };
    const observed = await observeOnce(set, o.entry, source, o.runtime, o.runs);
    for (const [key, numbers] of observed) if (wanted.has(key)) for (const n of numbers) (seen.get(key) ?? seen.set(key, new Set()).get(key)!).add(n);
  }
  return seen;
}

/** 単一のシナリオセットをエントリから複数ルート探索し、台詞キー → 再生された連番集合のマップを返す。 */
async function observeOnce(scripts: ReadonlyMap<string, Script>, entry: string, loadSource: (file: string) => Promise<string>, options: RuntimeOptions, runs: number): Promise<Map<string, Set<number>>> {
  const o = { scripts, entry, loadSource, runtime: options, runs };
  const keys = new Map<string, Map<number, string>>();
  for (const [file, script] of o.scripts) keys.set(file, new Map(voiceLines(script).map((l) => [l.line, l.key])));
  const seen = new Map<string, Set<number>>();
  const { onStep: _onStep, onAssign: _onAssign, ...runtime } = o.runtime;
  let pages = 0;
  await explore({
    start: o.entry,
    runs: o.runs,
    loadSource: (file) => o.loadSource(file),
    runtime: { onError: "continue", maxSteps: 5_000_000, ...runtime, voiceLock: null },
    begin: () => {
      pages = 0;
    },
    present: (e, w) => {
      if (e.type !== "page") return;
      if (++pages >= MAX_PAGES) w.runtime.stop();
      if (e.voice?.n === undefined) return;
      const key = keys.get(e.at.file)?.get(e.at.line);
      if (key) (seen.get(key) ?? seen.set(key, new Set()).get(key)!).add(e.voice.n);
    },
  });
  return seen;
}
