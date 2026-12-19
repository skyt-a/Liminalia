import type { EndingRef, StoryMap } from "@liminalia/lang";
import type { SaveData, Value } from "@liminalia/runtime";

/**
 * バッドエンド到達時に巻き戻す選択肢を特定するバックトラックガイド（AI テストプレイの `run.ts` が使用）。
 *
 * StoryMap から回避対象エンディングへしか到達できないシーン群（トラップ）を特定し、実行トレース上でトラップ突入直前に通過した非トラップシーン（分岐点）を記録する。
 * バッドエンド到達時は分岐点からトラップへの遷移種別に応じて戻り先の選択肢を決定する:
 * 1. 選択肢（ジャンプ先付きコマンド選択を含む）で直接トラップへ入った場合: その分岐点シーン内の最新の選択肢へ戻る。
 * 2. 条件分岐でトラップへ入った場合: 条件式が参照する変数を逆追跡する。隣接する選択肢時点のセーブデータを比較して変数値が変化した区間を特定し、
 *    その区間で通過したシーンの条件変数も連鎖的に追跡する（フラグを立てた選択肢の後で別フラグを経由して分岐する構造に対応）。
 *    追跡した変数のいずれかを変更した区間の先頭選択肢のうち、最も新しいものへ戻る。
 * いずれでも特定できなければ null を返し、呼び出し側は従来どおり直近の未試行選択肢へ戻る。
 * 一度巻き戻した選択肢より後に同一箇所で再出現した選択肢（誤答ループで出直した質問など）はスキップし、元の選択肢の未試行枝を優先する。
 */
export interface BackGuide {
  /** ランタイムの 1 ステップ実行ごとに呼ばれるトレース記録（非トラップシーンにいれば直近の分岐点候補として記録）。 */
  step(at: { file: string; line: number }): void;
  /** 現在のステップ通し番号を返す（選択肢通過時のマークに付与する）。 */
  stamp(): number;
  /**
   * 巻き戻し可能な選択肢候補（`marks`、古い順）から最適な戻り先を選ぶ（該当なしなら null）。
   * `all` は全枝試行済みも含めた全選択肢履歴（古い順）、`now` はバッドエンド到達時点のセーブデータ（取得不能時は null）。
   */
  pick<M extends BackCandidate>(marks: readonly M[], all?: readonly M[], now?: SaveData | null): M | null;
  /** 指定した選択肢へ巻き戻したことを通知し、それ以降の実行トレースを破棄する。 */
  back(to: BackCandidate): void;
}

/** 巻き戻し候補となる選択肢チェックポイント（シナリオ位置・選択直前のセーブデータ・当時のステップ通し番号）。 */
export interface BackCandidate {
  at: { file: string; line: number } | null;
  save: SaveData;
  step?: number;
}

interface Span {
  id: string;
  line: number;
}

/** 回避対象エンディングへしか到達できないトラップシーン ID 集合を逆算する（`lim playtest` の `endingTraps` と同一ロジック）。 */
export function trapScenes(map: StoryMap, isBad: (ending: EndingRef | undefined, scene: string) => boolean): Set<string> {
  const into = new Map<string, string[]>();
  for (const e of map.edges) {
    if (e.missing) continue;
    (into.get(e.to) ?? into.set(e.to, []).get(e.to)!).push(e.from);
  }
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
  const ends = map.nodes.filter((n) => n.ends === "exit" || n.ends === "end" || n.ends === "stop");
  const bad = back(ends.filter((n) => n.ends === "exit" && isBad(n.ending, n.id)).map((n) => n.id));
  const open = map.edges.filter((e) => e.missing).map((e) => e.from);
  const good = back([...ends.filter((n) => !(n.ends === "exit" && isBad(n.ending, n.id))).map((n) => n.id), ...open]);
  return new Set([...bad].filter((id) => !good.has(id)));
}

/** フラグ変数とみなす変更区間数の上限（これより頻繁に書き換わる作業用変数は逆追跡から除外する）。 */
const CHURN = 3;

const WORDS = new Set(["true", "false", "null", "and", "or", "not", "else", "game", "system", "temp"]);

/** 条件式文字列から参照されている変数名一覧（`game.x`・`system.x`・`temp.x` および無修飾の一時変数）を抽出する。 */
export function condVars(cond: string): string[] {
  const out: string[] = [];
  const text = cond.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, "");
  for (const m of text.matchAll(/(?<![\w.])(game|system|temp)\.([A-Za-z_]\w*)/g)) out.push(`${m[1]}.${m[2]}`);
  for (const m of text.matchAll(/(?<![\w.])([A-Za-z_]\w*)(?![\w.(])/g)) if (!WORDS.has(m[1]!)) out.push(m[1]!);
  return out;
}

/** シナリオ行から `@set` が代入している対象変数名を抽出する（`@set` 行でなければ null）。 */
export function setVar(line: string): string | null {
  const m = line.match(/^\s*@set\s+(?:(game|system|temp)\.)?([A-Za-z_]\w*)\b/);
  if (!m) return null;
  return m[1] ? `${m[1]}.${m[2]}` : m[2]!;
}

/** StoryMap の各シーン内で `@set` により書き換えられる変数名一覧（シーン ID → 変数名配列）を静的に抽出する。 */
export function sceneWrites(map: StoryMap, sources: ReadonlyMap<string, string>): Map<string, string[]> {
  const byFile = new Map<string, string[]>();
  const out = new Map<string, string[]>();
  for (const n of map.nodes) {
    let lines = byFile.get(n.file);
    if (!lines) {
      const text = sources.get(n.file);
      lines = text ? text.split(/\r?\n/) : [];
      byFile.set(n.file, lines);
    }
    if (lines.length === 0) continue;
    const vars = new Set<string>();
    const from = Math.max(1, n.line);
    const to = Math.min(lines.length, n.end);
    for (let ln = from; ln <= to; ln++) {
      const v = setVar(lines[ln - 1] ?? "");
      if (v) vars.add(v);
    }
    if (vars.size > 0) out.set(n.id, [...vars]);
  }
  return out;
}

/**
 * StoryMap と `@set` の静的依存関係から、トラップ回避条件に関わる変数群と関連シーン群を逆算する。
 * トラップ分岐点の条件変数 → それを `@set` するシーン → そのシーンへ至る条件変数…の順に遡る。
 */
export function staticRelevant(
  map: StoryMap,
  traps: ReadonlySet<string>,
  sources?: ReadonlyMap<string, string>,
): { vars: Set<string>; scenes: Set<string>; writers: Map<string, Set<string>> } {
  const out = new Map<string, StoryMap["edges"]>();
  const spans = new Map<string, Span[]>();
  for (const n of map.nodes) (spans.get(n.file) ?? spans.set(n.file, []).get(n.file)!).push({ id: n.id, line: n.line });
  for (const list of spans.values()) list.sort((a, b) => a.line - b.line);
  const ids = new Set(map.nodes.map((n) => n.id));
  const resolve = (to: string): string => (ids.has(to) ? to : (spans.get(to)?.[0]?.id ?? to));
  for (const e of map.edges) (out.get(e.from) ?? out.set(e.from, []).get(e.from)!).push(e);

  const reads = new Map<string, string[]>();
  const addRead = (scene: string, cond: string) => {
    const vars = new Set<string>(reads.get(scene) ?? []);
    for (const v of condVars(cond)) vars.add(v);
    if (vars.size > 0) reads.set(scene, [...vars]);
  };
  for (const [scene, edges] of out) {
    for (const e of edges) if (!e.missing && e.cond !== undefined && e.cond !== "else") addRead(scene, e.cond);
  }
  const writers = new Map<string, Set<string>>();
  if (sources) {
    const byFile = new Map<string, string[]>();
    for (const n of map.nodes) {
      let lines = byFile.get(n.file);
      if (!lines) {
        const text = sources.get(n.file);
        lines = text ? text.split(/\r?\n/) : [];
        byFile.set(n.file, lines);
      }
      const from = Math.max(1, n.line);
      const to = Math.min(lines.length, n.end);
      for (let ln = from; ln <= to; ln++) {
        const raw = (lines[ln - 1] ?? "").trim();
        if (raw.startsWith("@if ") || raw.startsWith("@elif ")) addRead(n.id, raw.replace(/^@(?:if|elif)\s+/, ""));
      }
    }
    for (const [scene, list] of sceneWrites(map, sources)) {
      for (const v of list) (writers.get(v) ?? writers.set(v, new Set()).get(v)!).add(scene);
    }
  }
  const vars = new Set<string>();
  const scenes = new Set<string>();
  const queue: string[] = [];
  for (const [scene, edges] of out) {
    if (traps.has(scene)) continue;
    if (!edges.some((e) => !e.missing && traps.has(resolve(e.to)))) continue;
    scenes.add(scene);
    for (const v of reads.get(scene) ?? []) {
      if (!vars.has(v)) {
        vars.add(v);
        queue.push(v);
      }
    }
  }
  while (queue.length > 0) {
    const v = queue.pop()!;
    for (const w of writers.get(v) ?? []) {
      if (scenes.has(w)) continue;
      scenes.add(w);
      for (const rv of reads.get(w) ?? []) {
        if (!vars.has(rv)) {
          vars.add(rv);
          queue.push(rv);
        }
      }
    }
  }
  return { vars, scenes, writers };
}

/** セーブデータ内から指定変数パスの値を取得する（未定義なら undefined）。 */
function valueOf(save: SaveData, name: string): Value | undefined {
  const dot = name.indexOf(".");
  if (dot < 0) return save.locals[name];
  const scope = name.slice(0, dot);
  const table = scope === "game" ? save.game : scope === "system" ? save.system : save.temp;
  return table?.[name.slice(dot + 1)];
}

function same(a: Value | undefined, b: Value | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

export function backGuide(map: StoryMap, isBad: (ending: EndingRef | undefined, scene: string) => boolean, sources?: ReadonlyMap<string, string>): BackGuide | null {
  const traps = trapScenes(map, isBad);
  if (traps.size === 0) return null;
  const rel = sources ? staticRelevant(map, traps, sources) : null;
  // 逆方向エッジ表（対象シーン群から StoryMap を逆向きに辿って到達元を求めるために使用）
  const into = new Map<string, string[]>();
  // ファイルごとのシーン開始行リスト（実行ステップの行番号から所属シーンを逆引きする用）
  const spans = new Map<string, Span[]>();
  for (const n of map.nodes) (spans.get(n.file) ?? spans.set(n.file, []).get(n.file)!).push({ id: n.id, line: n.line });
  for (const list of spans.values()) list.sort((a, b) => a.line - b.line);
  const sceneAt = (file: string, line: number): string | null => {
    const list = spans.get(file);
    if (!list) return null;
    let found: string | null = list[0]?.id ?? null;
    for (const s of list) {
      if (s.line > line) break;
      found = s.id;
    }
    return found;
  };
  // ファイル先頭に無名区間がないファイルでは、ファイル名のみのジャンプ先を先頭ラベルのシーン ID へ解決する
  const ids = new Set(map.nodes.map((n) => n.id));
  const resolve = (to: string): string => (ids.has(to) ? to : (spans.get(to)?.[0]?.id ?? to));
  const out = new Map<string, StoryMap["edges"]>();
  for (const e of map.edges) {
    (out.get(e.from) ?? out.set(e.from, []).get(e.from)!).push(e);
    if (!e.missing) {
      const to = resolve(e.to);
      (into.get(to) ?? into.set(to, []).get(to)!).push(e.from);
    }
  }
  // 各シーンから出る条件分岐エッジが参照している変数一覧を収集する
  const reads = new Map<string, string[]>();
  for (const [scene, edges] of out) {
    const vars = new Set<string>();
    for (const e of edges) if (!e.missing && e.cond !== undefined && e.cond !== "else") for (const v of condVars(e.cond)) vars.add(v);
    if (vars.size > 0) reads.set(scene, [...vars]);
  }

  let fork: string | null = null;
  let last: string | null = null;
  let steps = 0;
  /** 通過シーンの履歴列（ステップ番号とシーン ID）。選択肢へ巻き戻した際はそれ以降の履歴を切り捨てる。 */
  const trail: { n: number; scene: string }[] = [];
  /** 選択肢位置（`file:line`）ごとに直近巻き戻したチェックポイントを記録するマップ。 */
  const sent = new Map<string, BackCandidate>();
  /** 条件分岐の逆追跡で前回巻き戻した選択肢と、当時の分岐点・フラグ値スナップショット。 */
  let tried: { m: BackCandidate; from: string; flags: string[]; sig: string; layer: number } | null = null;
  /** 分岐点の条件変数を直接変更するが、選択肢を選び直しても結果が変わらなかった無効箇所（`分岐点|file:line`）。 */
  const useless = new Set<string>();
  /** 選び直してもフラグ値が変化しなかった選択肢集合（これ自身およびこれより後の選択肢への再巻き戻しを抑止）。 */
  const dead = new Set<BackCandidate>();
  const where = (m: BackCandidate): string | null => (m.at ? `${m.at.file}:${m.at.line}` : null);

  /** ステップ番号 `[from, to)` の区間で滞在・通過したシーン ID 一覧を返す（区間開始前から継続しているシーンも含む）。 */
  const scenesIn = (from: number, to: number): string[] => {
    let lo = 0;
    let hi = trail.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (trail[mid]!.n < from) lo = mid + 1;
      else hi = mid;
    }
    const list: string[] = lo > 0 ? [trail[lo - 1]!.scene] : [];
    for (let i = lo; i < trail.length && trail[i]!.n < to; i++) list.push(trail[i]!.scene);
    return list;
  };

  return {
    step(at) {
      steps++;
      const scene = sceneAt(at.file, at.line);
      if (scene !== null && scene !== trail.at(-1)?.scene) trail.push({ n: steps, scene });
      last = scene;
      if (scene !== null && !traps.has(scene)) fork = scene;
    },
    stamp: () => steps,
    back(to) {
      if (to.step === undefined) return;
      while (trail.length > 0 && trail.at(-1)!.n > to.step) trail.pop();
    },
    pick(marks, all = marks, now = null) {
      if (fork === null || last === null || !traps.has(last)) return null;
      const from = fork;
      const edges = (out.get(from) ?? []).filter((e) => !e.missing && traps.has(resolve(e.to)));
      if (edges.length === 0) return null;
      // 前回巻き戻した選択肢より後に同一箇所で発生した選択肢（誤答で再表示された同一質問など）を除外するための順序マップ
      const order = new Map<BackCandidate, number>(all.map((m, i) => [m, i]));
      // 巻き戻しで破棄された未来の選択肢への参照をクリアし、不要なセーブデータをメモリに残さないようにする
      for (const m of dead) if (!order.has(m)) dead.delete(m);
      for (const [key, m] of sent) if (!order.has(m)) sent.delete(key);
      const later = (m: BackCandidate): boolean => {
        const key = where(m);
        const before = key === null ? undefined : sent.get(key);
        if (!before || before === m) return false;
        const i = order.get(before);
        return i !== undefined && i < (order.get(m) ?? -1);
      };
      const take = <T extends BackCandidate>(m: T): T => {
        const key = where(m);
        if (key !== null) sent.set(key, m);
        return m;
      };
      // 1. 選択肢から直接トラップへ遷移した場合: 分岐点シーン内の最新の選択肢へ戻る
      if (edges.some((e) => e.kind === "choice" || e.kind === "command")) {
        for (let i = marks.length - 1; i >= 0; i--) {
          const m = marks[i]!;
          if (m.at && sceneAt(m.at.file, m.at.line) === from && !later(m)) return take(m);
        }
      }
      // 2. 条件分岐でトラップへ遷移した場合: 条件変数を逆追跡し、その値を変更した区間の先頭選択肢へ戻る
      const first = reads.get(from) ?? [];
      if (first.length === 0 || all.some((m) => m.step === undefined)) return null;
      // 区間 i は選択肢 `all[i]` から次の選択肢（末尾はバッドエンド到達時点 `now`）までの範囲を表す
      const spansOf = all.map((m, i) => ({ m, end: all[i + 1]?.save ?? now, to: all[i + 1]?.step ?? steps + 1 }));
      const moved = (i: number, v: string): boolean => {
        const { m, end } = spansOf[i]!;
        return end !== null && !same(valueOf(m.save, v), valueOf(end, v));
      };
      // 多数の区間で頻繁に書き換わる変数（ミニゲームの作業変数など）は分岐フラグとみなさず追跡対象から外す
      const churn = (v: string): boolean => {
        let n = 0;
        for (let i = 0; i < spansOf.length && n <= CHURN; i++) if (moved(i, v)) n++;
        return n > CHURN;
      };
      // 分岐点の条件変数を変更した区間を深さ 0、その区間内の通過シーンの条件変数を変更した区間を深さ 1…として階層的に収集する
      const seen = new Set<string>(first);
      const layers: number[][] = [];
      const taken = new Set<number>();
      for (let vars = first; vars.length > 0; ) {
        const layer: number[] = [];
        for (let i = 0; i < spansOf.length; i++) if (!taken.has(i) && vars.some((v) => moved(i, v))) layer.push(i);
        if (layer.length === 0) break;
        layers.push(layer);
        const next: string[] = [];
        for (const i of layer) {
          taken.add(i);
          for (const scene of scenesIn(spansOf[i]!.m.step!, spansOf[i]!.to)) {
            for (const v of reads.get(scene) ?? []) {
              if (seen.has(v)) continue;
              seen.add(v);
              if (!churn(v)) next.push(v);
            }
          }
        }
        vars = next;
      }
      const flags = [...seen].filter((v) => first.includes(v) || !churn(v));
      const signature = (names: readonly string[]): string => JSON.stringify([from, names.map((v) => (now ? (valueOf(now, v) ?? null) : null))]);
      // 前回巻き戻した選択肢で別枝を選んだ結果、同じ質問が再出現し、その後に条件変数が書き換わって
      // まったく同じフラグ値で同じ分岐点に再到達した場合: どの枝を選んでも結果が変わらない質問とみなし、その選択肢以降には戻らない
      // （分岐点の条件変数を直接書き換える深さ 0 の箇所にのみ適用し、間接箇所は全選択肢を試す）
      const prev = tried;
      const at = prev ? order.get(prev.m) : undefined;
      const reasked = prev !== null && at !== undefined && (layers[0] ?? []).some((i) => i > at && where(all[i]!) === where(prev.m));
      if (prev && reasked && prev.layer === 0 && prev.from === from && signature(prev.flags) === prev.sig) {
        dead.add(prev.m);
        // 同じ分岐点からは当該位置の選択肢へ二度と戻らないよう記録する
        useless.add(`${from}|${where(prev.m)}`);
      }
      let cut = Infinity;
      for (const m of dead) cut = Math.min(cut, order.get(m) ?? Infinity);
      // 分岐点の直接条件変数（first）がトラップ突入時の値で確定した区間より後ろの選択肢は、選び直しても結果を覆せないため除外する
      let lockedAfter = Infinity;
      if (now) {
        let lastMoved = -1;
        for (let i = spansOf.length - 1; i >= 0; i--) {
          if (first.some((v) => moved(i, v))) {
            lastMoved = i;
            break;
          }
        }
        if (lastMoved >= 0) lockedAfter = lastMoved + 1;
      }
      const limit = Math.min(cut, lockedAfter);
      for (const [depth, layer] of layers.entries()) {
        for (let i = marks.length - 1; i >= 0; i--) {
          const m = marks[i]!;
          const k = order.get(m);
          if (k === undefined || k >= limit || !layer.includes(k) || (depth === 0 && useless.has(`${from}|${where(m)}`))) continue;
          tried = { m, from, flags, sig: signature(flags), layer: depth };
          return take(m);
        }
      }
      // 実行時の値差分から候補が見つからない場合（正解ルートでしか立たない未設定フラグなど）は、静的 `@set` 依存グラフから関連シーンへ到達可能な最新の選択肢を選ぶ
      if (rel && rel.scenes.size > 0) {
        const reach = new Set<string>(rel.scenes);
        const q = [...rel.scenes];
        while (q.length > 0) {
          const cur = q.pop()!;
          for (const prevScene of into.get(cur) ?? []) {
            if (!reach.has(prevScene) && !traps.has(prevScene)) {
              reach.add(prevScene);
              q.push(prevScene);
            }
          }
        }
        for (let i = marks.length - 1; i >= 0; i--) {
          const m = marks[i]!;
          const k = order.get(m);
          if (k === undefined || k >= limit || !m.at || later(m)) continue;
          const sc = sceneAt(m.at.file, m.at.line);
          if (sc && reach.has(sc) && !useless.has(`${from}|${where(m)}`)) {
            tried = { m, from, flags, sig: signature(flags), layer: layers.length };
            return take(m);
          }
        }
      }
      // トラップ突入が既に確定した後の選択肢へ無意味にフォールバックするのを防ぎ、確定前の最新候補を返す
      if (lockedAfter < Infinity) {
        for (let i = marks.length - 1; i >= 0; i--) {
          const m = marks[i]!;
          const k = order.get(m);
          if (k !== undefined && k < limit && !later(m)) return take(m);
        }
      }
      return null;
    },
  };
}
