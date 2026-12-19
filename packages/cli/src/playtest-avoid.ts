import { buildStoryMap, CORE_COMMANDS, createRegistry, endingKinds, endingLabel, endingMatches, type EndingKinds, type EndingRef, type StoryMap, type TargetHook } from "@liminalia/lang";
import { loadCommandPlugins, projectDataReader, projectScripts, type Project } from "@liminalia/project";
import { combinePlugins } from "@liminalia/plugin-host";

/**
 * `lim playtest` および録画機能における特定エンディングの回避ロジック（`--avoid-ending`）。
 * シナリオから構築したフローグラフ（`buildStoryMap`）を用いて、選択すると回避対象エンディングにしか到達できないシーンを特定する。
 * 回避対象は終了コマンドの `ending=` 種別（例: `@title-screen ending=bad`）または `title=` への部分一致（`@liminalia/lang` の `endingMatches`）で判定する（シナリオ原文を基準にするため翻訳言語に依存しない）。
 * 条件分岐の両方向を通過可能として扱うため、どのルートを通っても回避対象エンディングにしか至らない選択肢のみを回避する。
 */

/** `--avoid-ending` の値省略時に適用する既定の回避対象リスト（`@liminalia/lang` の `DEFAULT_AVOID_ENDINGS`。Studio の自動テストプレイと共通）。 */
export { DEFAULT_AVOID_ENDINGS } from "@liminalia/lang";

/** 開始ログに列挙する回避対象エンディングの最大表示件数（超過分は件数のみ表示）。 */
const NOTE_LIMIT = 6;

/** エンディングが回避条件（種別名またはタイトル部分一致）のいずれかに該当するか判定する。未定義の場合は false。 */
export function endingAvoided(ending: EndingRef | undefined, avoid: readonly string[], kinds?: EndingKinds): boolean {
  if (!ending) return false;
  return avoid.some((q) => endingMatches(ending, q, kinds));
}

/**
 * 回避対象エンディングにしか到達できないシーン ID（`"ファイル"` または `"ファイル#ラベル"`）の一覧を返す。
 * ランタイムが選択肢のジャンプ先として UI 側へ渡す表記と一致させるため、先頭ラベルより前に実行文がないファイルについてはファイル名単体も結果に含める。
 * ファイル末尾での自然終了、`@stop` による停止、および未作成のファイル・ラベルへの遷移（執筆途中の分岐先）は非回避側の終端として扱う。
 */
export function endingTraps(map: StoryMap, avoid: readonly string[], kinds?: EndingKinds): string[] {
  if (avoid.length === 0) return [];
  const into = new Map<string, string[]>();
  for (const e of map.edges) {
    if (e.missing) continue;
    (into.get(e.to) ?? into.set(e.to, []).get(e.to)!).push(e.from);
  }
  /** 指定ノード群へ到達可能な上流シーンを逆向き探索で集める。 */
  const back = (starts: string[]): Set<string> => {
    const seen = new Set<string>();
    const queue = [...starts];
    while (queue.length > 0) {
      const id = queue.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const from of into.get(id) ?? []) if (!seen.has(from)) queue.push(from);
    }
    return seen;
  };
  // @stop で停止するシーン（執筆途中の暫定終端など）も非回避側の終端に含める
  const ends = map.nodes.filter((n) => n.ends === "exit" || n.ends === "end" || n.ends === "stop");
  const bad = back(ends.filter((n) => n.ends === "exit" && endingAvoided(n.ending, avoid, kinds)).map((n) => n.id));
  const open = map.edges.filter((e) => e.missing).map((e) => e.from);
  const good = back([...ends.filter((n) => !(n.ends === "exit" && endingAvoided(n.ending, avoid, kinds))).map((n) => n.id), ...open]);
  const traps = new Set([...bad].filter((id) => !good.has(id)));
  // 先頭に実行文がないファイルは最初のラベルが実質的な入口になるため、ファイル名単体のジャンプ先とも対応付ける
  const firstOf = new Map<string, { id: string; line: number }>();
  for (const n of map.nodes) {
    const first = firstOf.get(n.file);
    if (!first || n.line < first.line) firstOf.set(n.file, { id: n.id, line: n.line });
  }
  const ids = new Set(map.nodes.map((n) => n.id));
  for (const [file, first] of firstOf) if (!ids.has(file) && traps.has(first.id)) traps.add(file);
  return [...traps].sort();
}

/** フローグラフ内で回避条件に該当する全エンディングとそのシーン ID（`ファイル#ラベル`）を列挙する。 */
export function avoidedEndings(map: StoryMap, avoid: readonly string[], kinds?: EndingKinds): { at: string; ending: EndingRef }[] {
  if (avoid.length === 0) return [];
  return map.nodes.filter((n) => n.ends === "exit" && endingAvoided(n.ending, avoid, kinds)).map((n) => ({ at: n.id, ending: n.ending! }));
}

/**
 * エンディング回避設定（`--avoid-ending` / `playtest.avoidEndings`）の適用時に実行開始ログへ出力する案内メッセージを組み立てる。
 * 該当するエンディング一覧（0 件なら該当なしの旨）を返し、`avoid` が空の場合は空配列を返す。
 */
export function avoidEndingNotes(map: StoryMap, avoid: readonly string[], kinds?: EndingKinds): string[] {
  const list = avoid.filter((x) => x.trim() !== "");
  if (list.length === 0) return [];
  const hits = avoidedEndings(map, list, kinds);
  if (hits.length === 0) return [`避けるエンディングがありません（${list.join("、")} に当たるエンディングがありません）。種類（ending=）か名前（title=）を --avoid-ending に書きます`];
  const shown = hits
    .slice(0, NOTE_LIMIT)
    .map((h) => `${endingLabel(h.ending)}（${h.at}）`)
    .join("、");
  return [hits.length > NOTE_LIMIT ? `避けるエンディング: ${shown}、ほか ${hits.length - NOTE_LIMIT} か所` : `避けるエンディング: ${shown}`];
}

/** プロジェクトの全シナリオからフローグラフ（`StoryMap`）を構築する。コマンドプラグインが返すカスタムジャンプ先も反映する（`lim shot --video` の進捗予測でも使用）。 */
export async function projectStoryMap(project: Project): Promise<StoryMap> {
  const plugins = combinePlugins(await loadCommandPlugins(project));
  const hooks = new Map<string, TargetHook>();
  for (const c of plugins.commands) if (c.targets) hooks.set(c.name, c.targets.bind(c));
  return buildStoryMap({
    scripts: projectScripts(project),
    registry: createRegistry(CORE_COMMANDS, plugins.specs),
    entry: project.config.entry,
    hooks,
    data: projectDataReader(project),
    ...(project.config.variables ? { variables: project.config.variables } : {}),
    ...(project.config.endingKinds ? { endingKinds: project.config.endingKinds } : {}),
  });
}

/** プロジェクトの全シナリオから回避対象エンディングにしか到達しないシーン一覧（`endingTraps`）を算出する（プラグインのジャンプ先も考慮）。 */
export async function projectEndingTraps(project: Project, avoid: readonly string[]): Promise<string[]> {
  if (avoid.length === 0) return [];
  return endingTraps(await projectStoryMap(project), avoid, endingKinds(project.config.endingKinds));
}
