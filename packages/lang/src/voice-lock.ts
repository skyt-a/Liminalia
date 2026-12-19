import type { Argument, Diagnostic, Script, Statement, Target } from "./ast.ts";
import { parseTargetText } from "./args.ts";
import { printInline } from "./inline.ts";
import { hash, similarity } from "./text-hash.ts";

/**
 * 連番ボイス（`@voice-auto`）の番号ロック機構（プロジェクト直下の `voice-lock.json`）。
 *
 * `@voice-auto` の連番は再生ごとに 1 ずつ進むため、途中に台詞を 1 行追加したり分岐ルートが変わったりすると後続の番号がすべてずれてしまう。
 * 音声収録後は台詞ごとに番号を固定（ロック）して運用する:
 * - 台詞キー（ファイル名、話者、原文［または固定行 ID `#line:ID`］、同一ファイル内での重複出現順）→ 固定番号
 * - `voice-lock.json` が存在する場合、ランタイムはロックされた番号の音声を再生し、未登録の台詞（収録後に追加された行）は再生しない。
 * - `lim voice-lock` でロックファイルを更新する。既存の割り当ては維持し、新規台詞には新番号を採番する（原文を微修正した台詞は類似度判定で旧番号を引き継ぎ、
 *   完全新規の台詞には話者ごとの過去最大番号 + 1 から採番する）。初回生成時は実行順トレースで観測した現行の連番をそのまま記録する。
 */
export interface VoiceLock {
  /** 現在有効な台詞キーからロック情報へのマップ。 */
  lines: Record<string, VoiceLockEntry>;
  /** 現在のシナリオから消えた旧台詞のロック情報（同じ番号を別の新規台詞へ再利用しないため、および台詞を復元した際に番号を戻すために保持）。 */
  retired?: Record<string, VoiceLockEntry>;
}

export interface VoiceLockEntry {
  speaker: string;
  n: number;
  /** 台詞の原文テキスト（人間による確認、および編集前後の類似照合用）。 */
  source: string;
  /**
   * 原文変更前の台詞から番号を引き継いだことを示すフラグ（収録済み音声と現在のテキストが食い違っているため再収録が必要）。
   * 収録用の台本の「要再収録」列に出力され、再収録完了後に `lim voice-lock --clear-rerecord` で解除する。
   */
  rerecord?: true;
}

export interface VoiceLine {
  key: string;
  speaker: string;
  source: string;
  file: string;
  line: number;
  /** 拡張パック（`packs/<フォルダ>`）内の台詞である場合のパックディレクトリ名（`file` はパック内 `scenario` からの相対名。`updateVoiceLock` に `packDirs` を渡した場合のみ設定）。 */
  pack?: string;
}

/** パターン文字列内のプレースホルダ（`{n}` またはゼロ埋め桁数付き `{n:桁}`）を連番 `n` に展開して音声ファイル名を返す。 */
export function voiceFile(pattern: string, n: number): string {
  return pattern.replace(/\{n(?::(\d+))?\}/g, (_m, width: string | undefined) => (width ? String(n).padStart(Number(width), "0") : String(n)));
}

/** シナリオ AST 内のすべての台詞（話者付きの `say` 行、`@if` や `@define` 内部を含む）を記述順にキー付きで抽出する。 */
export function voiceLines(script: Script): VoiceLine[] {
  const out: VoiceLine[] = [];
  const seen = new Map<string, number>();
  const visit = (body: Statement[]) => {
    for (const s of body) {
      if (s.kind === "say" && s.id) {
        // 固定行 ID（#line:ID）を持つ台詞は原文に依存しないキーを生成する（原文を推敲しても同じボイス番号を維持できるようにするため）
        out.push({ key: `${script.file}:v@${s.id}`, speaker: s.speaker, source: printInline(s.content), file: script.file, line: s.line });
      } else if (s.kind === "say") {
        const source = printInline(s.content);
        const base = `${script.file}:v${hash(`${s.speaker}\u0000${source}`)}`;
        const count = (seen.get(base) ?? 0) + 1;
        seen.set(base, count);
        out.push({ key: count === 1 ? base : `${base}-${count}`, speaker: s.speaker, source, file: script.file, line: s.line });
      } else if (s.kind === "if") for (const b of s.branches) visit(b.body);
      else if (s.kind === "define") visit(s.body);
    }
  };
  visit(script.body);
  return out;
}

/** 全シナリオから `@voice-auto` でリテラルの `pattern` が設定されている箇所を話者ごとに収集する。 */
export function voiceAutoSettings(scripts: ReadonlyMap<string, Script>): Map<string, { pattern: string; folder: string; file: string; line: number }[]> {
  const out = new Map<string, { pattern: string; folder: string; file: string; line: number }[]>();
  const visit = (file: string, body: Statement[]) => {
    for (const s of body) {
      if (s.kind === "command" && s.name === "voice-auto") {
        const get = (k: string) => s.args.find((a) => a.key === k) ?? (k === "who" ? s.args.find((a) => a.key === null) : undefined);
        const who = get("who")?.value;
        const pattern = get("pattern")?.value;
        const folder = get("folder")?.value;
        if (who?.kind === "string" && pattern?.kind === "string") {
          const list = out.get(who.value) ?? [];
          list.push({ pattern: pattern.value, folder: folder?.kind === "string" ? folder.value : "voice", file, line: s.line });
          out.set(who.value, list);
        }
      } else if (s.kind === "if") for (const b of s.branches) visit(file, b.body);
      else if (s.kind === "define") visit(file, s.body);
    }
  };
  for (const [file, script] of scripts) visit(file, script.body);
  return out;
}

/** 話者ごとの `@voice-auto` 状態（0: 未設定、1: 設定済み・一時停止中、2: 有効）。 */
type AutoState = 0 | 1 | 2;
interface VoiceFlow {
  /** 話者名 → 到達し得る `AutoState` の集合（未登録の話者は `{0}` 扱い）。 */
  auto: Map<string, Set<AutoState>>;
  /** 直後の台詞に適用される明示 `@voice` が待機中かどうか（到達経路ごとの真偽値集合）。 */
  pending: Set<boolean>;
}

const cloneFlow = (f: VoiceFlow): VoiceFlow => ({ auto: new Map([...f.auto].map(([k, v]) => [k, new Set(v)])), pending: new Set(f.pending) });
function mergeFlow(a: VoiceFlow, b: VoiceFlow): VoiceFlow {
  const out = cloneFlow(a);
  for (const [k, v] of b.auto) {
    const now = out.auto.get(k) ?? new Set<AutoState>([0]);
    for (const x of v) now.add(x);
    out.auto.set(k, now);
  }
  for (const k of out.auto.keys()) if (!b.auto.has(k)) out.auto.get(k)!.add(0);
  for (const x of b.pending) out.pending.add(x);
  return out;
}
const sameFlow = (a: VoiceFlow, b: VoiceFlow) =>
  a.pending.size === b.pending.size && [...a.pending].every((x) => b.pending.has(x)) && a.auto.size === b.auto.size && [...a.auto].every(([k, v]) => b.auto.get(k)?.size === v.size && [...v].every((x) => b.auto.get(k)!.has(x)));

/**
 * 連番ボイス（`@voice-auto`）の再生対象となり得る台詞位置（`"ファイル:行"`）の集合をデータフロー解析で求める。
 * ランタイムと同様、該当話者の `@voice-auto` が有効（状態 2）であり、かつ直前に明示 `@voice` が置かれていない台詞のみを対象とする。
 * - 各ファイルの開始時状態は、そこへ遷移する全箇所（`@jump`, `@call`, 選択肢）の状態の和集合とする（エントリファイル `entry` は初期の未設定状態も含む）。
 * - 静的ジャンプ先としてどこからも到達しないファイル（動的式ジャンプやプラグイン経由でのみ入るファイル）は、設定済み話者が有効であり得るものとして扱う。
 * - `@if` の各分岐は個別に走査して合流させ、マクロ呼び出しはマクロ本体を展開して追跡する（静的に確定できない箇所は番号漏れを防ぐため「再生され得る」側に倒す）。
 */
export function autoVoicedLines(scripts: ReadonlyMap<string, Script>, o: { entry?: string | undefined } = {}): Set<string> {
  const macros = new Map<string, Statement[]>();
  for (const script of scripts.values()) for (const s of script.body) if (s.kind === "define" && s.name !== "") macros.set(s.name, s.body);
  const configured = new Set(voiceAutoSettings(scripts).keys());
  const entries = new Map<string, VoiceFlow>();
  const entryFile = o.entry ? (parseTargetText(o.entry)?.file ?? o.entry.split("#")[0]!) : undefined;
  const fresh = (): VoiceFlow => ({ auto: new Map(), pending: new Set([false]) });
  if (entryFile !== undefined && scripts.has(entryFile)) entries.set(entryFile, fresh());
  const voiced = new Set<string>();

  const argOf = (args: readonly Argument[], key: string, position: number): Argument | undefined => args.find((a) => a.key === key) ?? args.filter((a) => a.key === null)[position];
  const stringOf = (a: Argument | undefined): string | undefined => (a?.value.kind === "string" ? a.value.value : undefined);

  /** 単一ファイルを指定の開始状態 `start` から走査し、遷移先ファイルの開始状態を `reach` で伝播しつつ再生対象台詞を `voiced` に追加する。 */
  const walkFile = (file: string, start: VoiceFlow, reach: (file: string, flow: VoiceFlow) => void) => {
    const toTarget = (target: Target, flow: VoiceFlow) => {
      const texts = target.expr ? (target.candidates ?? []) : [target.file ?? ""];
      for (const t of texts) {
        const f = target.expr ? parseTargetText(t)?.file : target.file;
        if (f && f !== file && scripts.has(f)) reach(f, flow);
      }
    };
    const block = (body: readonly Statement[], flow: VoiceFlow, stack: readonly string[]): VoiceFlow => {
      let now = flow;
      for (const s of body) {
        switch (s.kind) {
          case "say":
            if (now.auto.get(s.speaker)?.has(2) && now.pending.has(false)) voiced.add(`${file}:${s.line}`);
            if (now.pending.has(true)) now = { ...now, pending: new Set([false]) };
            break;
          case "prose":
            if (now.pending.has(true)) now = { ...now, pending: new Set([false]) };
            break;
          case "command":
            now = command(s.name, s.args, now, stack);
            break;
          case "if": {
            if (s.with) {
              const macro = macros.get(s.with.name);
              if (macro && !stack.includes(s.with.name)) now = block(macro, now, [...stack, s.with.name]);
              now = block(s.branches[0]?.body ?? [], now, stack);
              break;
            }
            if (s.loop) {
              now = mergeFlow(now, block(s.branches[0]?.body ?? [], cloneFlow(now), stack));
              break;
            }
            let merged: VoiceFlow | null = null;
            for (const b of s.branches) {
              const out = block(b.body, cloneFlow(now), stack);
              merged = merged ? mergeFlow(merged, out) : out;
            }
            if (!s.branches.some((b) => b.condition === null)) merged = merged ? mergeFlow(merged, now) : now;
            now = merged ?? now;
            break;
          }
          case "jump":
          case "call":
            toTarget(s.target, now);
            break;
          case "choice":
            for (const opt of s.options) toTarget(opt.target, now);
            break;
          default:
            break;
        }
      }
      return now;
    };
    const command = (name: string, args: readonly Argument[], flow: VoiceFlow, stack: readonly string[]): VoiceFlow => {
      const macro = macros.get(name);
      if (macro) return stack.includes(name) ? flow : block(macro, flow, [...stack, name]);
      if (name === "voice") return { ...flow, pending: new Set([true]) };
      if (name !== "voice-auto" && name !== "voice-auto-off") return flow;
      const who = stringOf(argOf(args, "who", 0));
      const next = cloneFlow(flow);
      const targets = who !== undefined ? [who] : [...next.auto.keys()];
      for (const t of targets) {
        const now = next.auto.get(t) ?? new Set<AutoState>([0]);
        let to: Set<AutoState>;
        if (name === "voice-auto-off") to = new Set([...now].map((x) => (x === 2 ? 1 : x)));
        else if (argOf(args, "pattern", -1)) {
          // pattern 付き @voice-auto は設定を登録する（start=false 指定時は一時停止状態 1、それ以外は有効状態 2）
          const start = argOf(args, "start", -1)?.value;
          to = new Set([start?.kind === "bool" && !start.value ? 1 : 2]);
        } else to = new Set([...now].map((x) => (x === 1 ? 2 : x)));
        next.auto.set(t, to);
      }
      return next;
    };
    block(scripts.get(file)!.body, start, []);
  };

  // 各ラウンドの開始時点で入力が変化していたファイルだけを再走査する。
  // 最初に到達した順を保ち、合流や循環でも従来と同じ順で結果を列挙する。
  const order = new Map([...entries.keys()].map((file, i) => [file, i]));
  let dirty = new Map(entries);
  for (let round = 0; dirty.size && round < scripts.size * 4 + 4; round++) {
    const batch = [...dirty].sort(([a], [b]) => order.get(a)! - order.get(b)!);
    dirty = new Map();
    for (const [file, flow] of batch) {
      walkFile(file, flow, (to, f) => {
        const before = entries.get(to);
        const after = before ? mergeFlow(before, f) : cloneFlow(f);
        if (before && sameFlow(before, after)) return;
        if (!before) order.set(to, order.size);
        entries.set(to, after);
        dirty.set(to, after);
      });
    }
  }
  // 静的な遷移元が見つからないファイルは、設定が存在する全話者について有効状態の可能性があるものとして走査する
  const unknown = (): VoiceFlow => ({ auto: new Map([...configured].map((k) => [k, new Set<AutoState>([0, 1, 2])])), pending: new Set([false]) });
  for (const file of scripts.keys()) if (!entries.has(file)) walkFile(file, unknown(), () => undefined);
  return voiced;
}

/** 原文を編集した同一台詞とみなして旧ボイス番号を引き継ぐ類似度の下限しきい値。 */
const NEAR = 0.6;

export interface VoiceLockUpdate {
  lock: VoiceLock;
  /** 既存のロック番号をそのまま維持した台詞数。 */
  kept: number;
  /** 初回ロック作成時に実行トレースの観測番号をそのまま採用した台詞数。 */
  captured: number;
  /** 原文変更前の類似台詞から番号を引き継いだ台詞数。 */
  carried: number;
  /** 原文変更に伴い番号を引き継いだ要再収録の台詞一覧（収録済み音声と現行テキストが異なるもの）。 */
  rerecord: VoiceLine[];
  /** 新規に連番を採番した台詞数。 */
  added: number;
  /** 初回ロック作成時にルートによって番号が変動した、または他台詞と番号が衝突した台詞一覧（未使用の最小番号または新規番号を割り当て済み）。 */
  varied: VoiceLine[];
  /** シナリオを持つパック数が `PACK_COMBINATION_LIMIT` を超えたために省略したパック組み合わせ数（`skippedPlaySets`）。 */
  skippedSets: number;
}

/**
 * 拡張パック（`packs/<id>/scenario`）1 つ分のシナリオマップ（シナリオ名 → AST）。実行時は本体の `voice-lock.json` をパック内の台詞にも適用する。
 */
export type PackScripts = ReadonlyMap<string, Script>;

/**
 * 全組み合わせを網羅走査するシナリオ付きパック数の上限。
 * 組み合わせ総数は `2^パック数` で増加するため、この上限を超える場合は「本体のみ」「本体＋単一パック」「本体＋全パック」のみを走査し、省略した組み合わせ数を `lim voice-lock` や Studio で通知する。
 */
export const PACK_COMBINATION_LIMIT = 8;

/**
 * 同時にプレイされ得るシナリオセットのリストを生成する（`@voice-auto` のフロー解析および初回ロック時のトレースで使用）。
 * プレイヤーが任意のパック組み合わせを導入し得るため、「本体のみ」「パック 1 つ」「パック 2 つ」…の順に組み合わせを展開する
 * （各セット内は `pack.json` の `order` / `id` 順で重ね、同名シナリオは後続パックで上書きする。シナリオを持たないパックは除外し、上限超過時は代表組み合わせのみに絞る）。
 */
export function playSets(scripts: ReadonlyMap<string, Script>, packs: readonly PackScripts[] = []): ReadonlyMap<string, Script>[] {
  const used = packs.filter((p) => p.size > 0);
  return packCombinations(used.length).map((chosen) => (chosen.length === 0 ? scripts : new Map([...scripts, ...chosen.flatMap((i) => [...used[i]!])])));
}

/**
 * `n` 個のパックに対する組み合わせインデックス配列を生成する（`playSets` および初回トレース用）。
 * 要素数の少ない順（空配列 → 1 個 → 2 個 …）、同サイズ内では若いインデックス優先で列挙し、`n > PACK_COMBINATION_LIMIT` の場合は空・単一・全選択のみを返す。
 */
export function packCombinations(n: number): number[][] {
  const all = Array.from({ length: n }, (_, i) => i);
  if (n > PACK_COMBINATION_LIMIT) return [[], ...all.map((i) => [i]), all];
  const combos = Array.from({ length: 2 ** n }, (_, m) => all.filter((i) => (m >> i) & 1));
  const order = (c: readonly number[]) => all.map((i) => (c.includes(i) ? "0" : "1")).join("");
  return combos.sort((a, b) => a.length - b.length || (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
}

/** `playSets` で走査を省略したパック組み合わせ数を返す（シナリオ付きパック数が `PACK_COMBINATION_LIMIT` 以下なら 0）。 */
export function skippedPlaySets(packs: readonly PackScripts[]): number {
  const n = packs.filter((p) => p.size > 0).length;
  return n > PACK_COMBINATION_LIMIT ? 2 ** n - (n + 2) : 0;
}

/**
 * `voice-lock.json` の内容を現在のシナリオ群に合わせて更新する（`lim voice-lock`）。`speakers` は `@voice-auto` 対象の話者一覧。
 * `observed` は初回作成時に実行トレースで観測した「台詞キー → 再生番号集合」（既存ロックがある場合は使用しない）。
 * `packs` には拡張パックのシナリオ群を渡し、任意のパック組み合わせ（`playSets`）で再生され得る台詞にも採番して `retired` 落ちを防ぐ。`packDirs` 指定時はパック由来の台詞に `pack` 名を付与する。
 */
export function updateVoiceLock(
  existing: VoiceLock | null,
  scripts: ReadonlyMap<string, Script>,
  speakers: ReadonlySet<string>,
  observed?: ReadonlyMap<string, ReadonlySet<number>>,
  o: { entry?: string | undefined; packs?: readonly PackScripts[]; packDirs?: readonly string[] } = {},
): VoiceLockUpdate {
  // 採番対象は @voice-auto が有効かつ直前に明示 @voice がない台詞のみ（autoVoicedLines）。
  // 「本体のみ → 単一パック → 複数パック」の順で走査して同一キーは 1 度だけ登録することで、本体の台詞を優先して採番する
  const lines: VoiceLine[] = [];
  const live = new Set<string>();
  const packOf = (name: string, script: Script): string | undefined => {
    if (!o.packDirs || scripts.get(name) === script) return undefined;
    const i = (o.packs ?? []).findIndex((p) => p.get(name) === script);
    return i >= 0 ? o.packDirs[i] : undefined;
  };
  for (const set of playSets(scripts, o.packs)) {
    const voiced = autoVoicedLines(set, o);
    for (const name of [...set.keys()].sort()) {
      const script = set.get(name)!;
      const pack = packOf(name, script);
      for (const l of voiceLines(script)) {
        if (!speakers.has(l.speaker) || !voiced.has(`${l.file}:${l.line}`) || live.has(l.key)) continue;
        live.add(l.key);
        lines.push(pack === undefined ? l : { ...l, pack });
      }
    }
  }
  const old = existing?.lines ?? {};
  const retired = new Map(Object.entries({ ...(existing?.retired ?? {}), ...old }).filter(([k]) => !live.has(k)));
  // 話者ごとの使用済み番号集合（retired に入った旧台詞の番号も他の台詞へ再利用しないよう予約済みとする）
  const used = new Map<string, Set<number>>();
  const highest = new Map<string, number>();
  const use = (speaker: string, n: number) => {
    (used.get(speaker) ?? used.set(speaker, new Set()).get(speaker)!).add(n);
    highest.set(speaker, Math.max(highest.get(speaker) ?? 0, n));
  };
  for (const e of [...Object.values(old), ...retired.values()]) use(e.speaker, e.n);

  const out: Record<string, VoiceLockEntry> = {};
  const r: VoiceLockUpdate = { lock: { lines: out }, kept: 0, captured: 0, carried: 0, added: 0, varied: [], rerecord: [], skippedSets: skippedPlaySets(o.packs ?? []) };
  const pending: VoiceLine[] = [];
  for (const l of lines) {
    const entry = old[l.key] ?? existing?.retired?.[l.key];
    if (entry) {
      // 固定行 ID（#line:ID）付きの台詞はキーが不変でも原文が変更されている場合があるため、前回 source と比較して要再収録フラグを立てる
      const rerecord = entry.rerecord === true || (typeof entry.source === "string" && entry.source !== l.source);
      out[l.key] = { speaker: l.speaker, n: entry.n, source: l.source, ...(rerecord ? { rerecord: true as const } : {}) };
      if (rerecord) r.rerecord.push(l);
      retired.delete(l.key);
      r.kept++;
      continue;
    }
    const seen = existing ? undefined : observed?.get(l.key);
    const free = [...(seen ?? [])].sort((a, b) => a - b).filter((n) => !used.get(l.speaker)?.has(n));
    // ルート分岐で複数の番号が観測された台詞や、観測番号がすでに他台詞と衝突していた台詞は確認対象（varied）として記録する
    if (seen && (seen.size > 1 || free.length === 0)) r.varied.push(l);
    if (free.length > 0) {
      out[l.key] = { speaker: l.speaker, n: free[0]!, source: l.source };
      use(l.speaker, free[0]!);
      r.captured++;
      continue;
    }
    pending.push(l);
  }
  // 旧番号を引き継げるのは同じファイルの同じ話者だけ。候補順は retired と揃える。
  const candidates = new Map<string, Map<string, Set<string>>>();
  if (pending.length) for (const [key, entry] of retired) {
    const file = key.slice(0, key.lastIndexOf(":"));
    let bySpeaker = candidates.get(file);
    if (!bySpeaker) candidates.set(file, bySpeaker = new Map());
    let keys = bySpeaker.get(entry.speaker);
    if (!keys) bySpeaker.set(entry.speaker, keys = new Set());
    keys.add(key);
  }
  for (const l of pending) {
    const keys = candidates.get(l.file)?.get(l.speaker);
    let best: [string, number] | null = null;
    for (const k of keys ?? []) {
      const e = retired.get(k)!;
      const score = similarity(l.source, e.source);
      if (score >= NEAR && (!best || score > best[1])) best = [k, score];
    }
    if (best) {
      // 類似度マッチで旧番号を引き継いだ場合、原文が変化していれば要再収録フラグを立てる（行 ID 付与のみで原文が同一なら不要）
      const was = retired.get(best[0])!;
      const rerecord = was.rerecord === true || was.source !== l.source;
      out[l.key] = { speaker: l.speaker, n: was.n, source: l.source, ...(rerecord ? { rerecord: true as const } : {}) };
      retired.delete(best[0]);
      keys!.delete(best[0]);
      r.carried++;
      if (rerecord) r.rerecord.push(l);
      continue;
    }
    const n = (highest.get(l.speaker) ?? 0) + 1;
    out[l.key] = { speaker: l.speaker, n, source: l.source };
    use(l.speaker, n);
    r.added++;
  }
  if (retired.size > 0) r.lock.retired = Object.fromEntries(retired);
  return r;
}

/**
 * `voice-lock.json` の整合性を検証し、未ロックの台詞（再生されない）、同一話者内の番号重複、および音声ファイルの欠落を診断報告する。
 * - 番号重複は、いずれかのパック組み合わせ（本体のみを含む）で同時に有効になり得るシナリオ間の台詞同士のみを検査する（全組み合わせを展開せず 2 台詞の所属パックのみを含む最小セットで O(1) 判定する）。
 *   すでにシナリオから消えた旧キーや、パック側で同名ファイルを上書き差し替えした旧本体台詞との番号共有は重複とみなさない（不要キーは `voice-lock-outdated` で通知）。
 * - `packs` を渡すことでパック専用のロック番号が `voice-lock-outdated` になるのを防ぐ（未ロック検査 `voice-unlocked` は本体シナリオのみ対象）。
 */
export function checkVoiceLock(lock: VoiceLock, scripts: ReadonlyMap<string, Script>, exists: (folder: string, path: string) => boolean, o: { entry?: string | undefined; packs?: readonly PackScripts[] } = {}): Diagnostic[] {
  const out: Diagnostic[] = [];
  const settings = voiceAutoSettings(scripts);
  const lockFile = "voice-lock.json";
  // @voice-auto の対象外（未有効または明示 @voice 付き）の台詞はロック番号がなくても警告しない
  const voiced = autoVoicedLines(scripts, o);
  for (const [file, script] of scripts) {
    for (const l of voiceLines(script)) {
      if (settings.has(l.speaker) && voiced.has(`${file}:${l.line}`) && !lock.lines[l.key]) out.push({ severity: "warning", code: "voice-unlocked", message: `${l.speaker} のこの台詞はボイスの番号が決まっていないため再生されません`, file, line: l.line, hint: "収録したら lim voice-lock で番号を振ります" });
    }
  }
  // 台詞キー → 出現箇所リスト（version 0 が本体、i + 1 がパック i、name はシナリオ名）
  const versions = [scripts, ...(o.packs ?? [])];
  const where = new Map<string, { version: number; name: string }[]>();
  versions.forEach((set, version) => {
    for (const [name, script] of set) for (const l of voiceLines(script)) (where.get(l.key) ?? where.set(l.key, []).get(l.key)!).push({ version, name });
  });
  const live = new Set(where.keys());
  // 2 つの台詞が同一プレイ環境で共存し得るか判定する。本体と両台詞の所属パックのみを入れた構成で判定すれば十分であり、
  // 後続のパックが先行側のシナリオと同名のシナリオファイルを持っている場合のみ先行側が上書きされて隠れる
  const together = (a: { version: number; name: string }, b: { version: number; name: string }) => {
    if (a.version === b.version) return true;
    const [first, later] = a.version < b.version ? [a, b] : [b, a];
    return !versions[later.version]!.has(first.name);
  };
  const playedTogether = (k1: string, k2: string) => (where.get(k1) ?? []).some((a) => (where.get(k2) ?? []).some((b) => together(a, b)));
  const bySpeaker = new Map<string, Map<number, string[]>>();
  for (const [key, e] of Object.entries(lock.lines)) {
    const m = bySpeaker.get(e.speaker) ?? bySpeaker.set(e.speaker, new Map()).get(e.speaker)!;
    m.set(e.n, [...(m.get(e.n) ?? []), key]);
  }
  for (const [speaker, m] of bySpeaker) {
    // 同一プレイ構成で共存し得る台詞同士が同じ番号を共有している場合のみ重複エラーとする（パックによる同名ファイル差し替えは除外）
    const dup = [...m].filter(([, keys]) => keys.some((k1, i) => keys.slice(i + 1).some((k2) => playedTogether(k1, k2))));
    if (dup.length > 0) out.push({ severity: "error", code: "voice-lock-duplicate", message: `${speaker} の番号 ${dup.map(([n]) => n).join("、")} が複数の台詞に振られています`, file: lockFile, line: 1 });
    const set = settings.get(speaker);
    // @voice-auto の folder と pattern が一意に定まる話者のみ、実ファイル（exists）の存在チェックを行う
    const patterns = new Set(set?.map((s) => `${s.folder}\u0000${s.pattern}`));
    if (patterns.size !== 1) continue;
    const { pattern, folder } = set![0]!;
    const missing = [...m.keys()].sort((a, b) => a - b).map((n) => voiceFile(pattern, n)).filter((p) => !exists(folder, p));
    if (missing.length > 0) out.push({ severity: "warning", code: "missing-voice", message: `${speaker} のボイスが ${missing.length} 件ありません: ${missing.slice(0, 5).join("、")}${missing.length > 5 ? " ほか" : ""}`, file: lockFile, line: 1 });
  }
  const orphan = Object.keys(lock.lines).filter((k) => !live.has(k)).length;
  if (orphan > 0) out.push({ severity: "warning", code: "voice-lock-outdated", message: `今のシナリオにない台詞の番号が ${orphan} 件あります（台詞を書き換えたか削除した）`, file: lockFile, line: 1, hint: "lim voice-lock で合わせます（書き換えた台詞は前の番号を引き継ぎます）" });
  return out;
}
