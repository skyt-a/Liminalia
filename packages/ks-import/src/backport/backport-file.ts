import type { Inline, Registry } from "@liminalia/lang";
import { speakerName, type CharaDefs } from "../chara.ts";
import type { LineOrigin } from "../convert.ts";
import { lex, parseTag } from "../lexer.ts";
import type { RawCommand } from "../types.ts";
import { jsExpression, linesDistance, optionCond, targetEdits, type TagInverter } from "./inverse.ts";
import { editTagBody, guardKsLine, scanKsLine, tagBody, wrapTag } from "./ks-line.ts";
import { diffLines } from "./line-diff.ts";
import { readLimLines, type LimLine } from "./lim-line.ts";
import { endsWithNoclick, inlineToKs, type RubyStyle } from "./text.ts";

/**
 * 単一シナリオファイルの書き戻し処理。ベース（インポート時点）の .lim と現在の .lim の行差分を、
 * ソースマップを介してベースの .ks 上の位置へ反映し、新しい .ks を生成する。
 *
 * 1. ベースの .lim と現在の .lim を行単位で比較し（インデントは無視）、差分を「変更 / 追加 / 削除」に分類する。
 *    同一ハンク内の削除行と追加行のうち、種別が一致し類似度の高いペアを「変更」として対応付ける。
 * 2. ソースマップを使ってベースの .lim 行を .ks の行範囲（Unit）にグループ化する。範囲が重なる行は1つの Unit に統合し、
 *    本文 Unit には直前の話者指定行（`#名前`）も含める。どの Unit にも属さない .ks の行（`[tb_start_text]` などの囲みタグ、
 *    インポート時に出力されないタグ、空行、コメント）はそのまま維持する。
 * 3. .ks を先頭から走査して再構築する。未変更の Unit は原文をそのまま出力し、変更された Unit は本文または該当タグのみを差し替え、
 *    追加行は前後の書式（TyranoBuilder のテキストブロック囲みタグや話者指定行）に合わせて挿入する。
 *    出力中はテキストブロックの開閉状態と現在の話者を追跡し、ベースの .ks がその位置で前提としている状態と食い違う場合は囲みタグや話者指定行を補う。
 */

export interface BackportIssue {
  severity: "error" | "warning" | "info";
  /** 現在の .lim の行番号（1始まり）。 */
  limLine: number | null;
  /** ベースの .ks の行番号（1始まり）。 */
  ksLine: number | null;
  message: string;
}

/** プロジェクト全体の書式スタイル（ファイル内にテンプレートとなる既存記述がない場合のフォールバック）。 */
export interface ProjectStyle {
  ruby: RubyStyle;
  /** 話者名から `#…` 形式の話者指定行へのマップ。空文字キー `""` は地の文へ戻す行を表す。 */
  speakerLines: ReadonlyMap<string, string>;
  /** TyranoBuilder のテキストブロック囲みタグ（未使用の場合は null）。 */
  block: { open: string; close: string } | null;
  /** コマンド名から他ファイルで収集したテンプレートタグ文字列配列へのマップ。 */
  templates: ReadonlyMap<string, readonly string[]>;
}

export interface FileInput {
  /** .ks ファイルの `data/scenario` からの相対パス。 */
  file: string;
  baseKs: string;
  baseLim: string;
  map: readonly (LineOrigin | null)[];
  curLim: string;
  inverter: TagInverter;
  registry: Registry;
  speakers: ReadonlySet<string>;
  charas: CharaDefs;
  project: ProjectStyle;
  /** 差分がない場合も再構築を実行するフラグ（未変更の Unit が原文を一字一句保持できるか検証する用途）。 */
  rewriteAll?: boolean;
}

export interface FileResult {
  ks: string;
  issues: BackportIssue[];
  stats: { modified: number; inserted: number; deleted: number; failed: number };
}

interface Unit {
  /** 直前の話者指定行を含めた先頭の .ks 行番号（1始まり）。 */
  head: number;
  from: number;
  to: number;
  /** 対応するベース .lim の行インデックス配列（0始まり）。 */
  members: number[];
  /** 生成元の .ks タグのインデックス配列（lex が返す commands 配列上の位置）。 */
  tags: number[];
}

type Status = { op: "keep"; cur: number } | { op: "delete" } | { op: "modify"; cur: number };

interface State {
  inBlock: boolean;
  speaker: string;
}

export function backportFile(input: FileInput): FileResult {
  const issues: BackportIssue[] = [];
  const stats = { modified: 0, inserted: 0, deleted: 0, failed: 0 };
  const B = splitLines(input.baseLim);
  const C = splitLines(input.curLim);
  const key = (l: string) => l.replace(/^[ \t]+/, "").replace(/[ \t\r]+$/, "");
  const ops = diffLines(B.map(key), C.map(key));
  if (ops.every((o) => o.op === "equal") && !input.rewriteAll) return { ks: input.baseKs, issues, stats };
  if (input.map.length !== B.length) {
    issues.push({ severity: "error", limLine: null, ksLine: null, message: "対応表の行数が基準の .lim と合いません（基準の .lim と対応表が同じ取り込みのものか確かめてください）" });
    return { ks: input.baseKs, issues, stats: { ...stats, failed: 1 } };
  }
  const speakers = [...input.speakers];
  const Bl = readLimLines(input.baseLim, speakers);
  const Cl = readLimLines(input.curLim, speakers);

  // ---- ベースの .ks を走査 ----
  const trailingNewline = input.baseKs === "" || input.baseKs.endsWith("\n");
  const K = input.baseKs === "" ? [] : input.baseKs.split("\n");
  if (input.baseKs.endsWith("\n")) K.pop();
  const eol = K.some((l) => l.endsWith("\r")) ? "\r" : "";
  const commands = lex(input.baseKs, input.file).commands;
  const byLine = new Map<number, number[]>();
  commands.forEach((c, i) => {
    const list = byLine.get(c.line) ?? [];
    list.push(i);
    byLine.set(c.line, list);
  });
  /** .ks の k 行目（1始まり）を出力する直前の状態。 */
  const before: State[] = [];
  const speakerRaw = new Map<string, string>();
  let blockOpen: string | null = null;
  let blockClose: string | null = null;
  {
    let s: State = { inBlock: false, speaker: "" };
    for (let k = 1; k <= K.length + 1; k++) {
      before[k] = s;
      s = applyLine(s, k);
    }
  }
  function applyLine(s: State, k: number): State {
    const next = { ...s };
    for (const i of byLine.get(k) ?? []) {
      const c = commands[i]!;
      if (c.name === "chara_ptext") {
        next.speaker = speakerName(c.pm.name?.trim() ?? "", input.charas);
        if (!c.pm.face && !speakerRaw.has(next.speaker)) speakerRaw.set(next.speaker, K[k - 1]!.trim());
      } else if (c.name === "tb_start_text") {
        next.inBlock = true;
        blockOpen ??= K[k - 1]!.trim();
      } else if (c.name === "_tb_end_text") {
        next.inBlock = false;
        blockClose ??= K[k - 1]!.trim();
      }
    }
    return next;
  }
  // テキストブロック囲みタグは、ファイル内で使われていればそれを優先し、本文があるのに未使用なら null、新規ファイルならプロジェクト既定を使う
  const block = blockOpen && blockClose ? { open: blockOpen, close: blockClose } : Bl.some((l) => l.kind === "text") ? null : input.project.block;
  const pageEnd = mostCommon(K.flatMap((l) => l.match(/\[p\s*\]\s*$/)?.[0].trim() ?? [])) ?? "[p]";
  const fileRuby = rubyStyleOf(K.join("\n")) ?? input.project.ruby;

  // ---- 書き換え単位（Unit）の構築 ----
  const units: Unit[] = [];
  const unitOf: (Unit | undefined)[] = [];
  {
    const entries = input.map.flatMap((o, i) => (o ? [{ o, i }] : [])).sort((a, b) => a.o.from - b.o.from || a.i - b.i);
    for (const { o, i } of entries) {
      const last = units.at(-1);
      if (last && o.from <= last.to) {
        last.to = Math.max(last.to, o.to);
        last.members.push(i);
        last.tags.push(...(o.tags ?? []));
      } else units.push({ head: o.from, from: o.from, to: o.to, members: [i], tags: [...(o.tags ?? [])] });
    }
    const covered = new Set<number>();
    for (const u of units) {
      u.members.sort((a, b) => a - b);
      for (let k = u.from; k <= u.to; k++) covered.add(k);
      for (const m of u.members) unitOf[m] = u;
    }
    // 本文のみの Unit には、直前の話者指定行（表情指定のない `#名前`）を含める
    for (const u of units) {
      if (!u.members.every((m) => input.map[m]!.kind === "text")) continue;
      while (u.head > 1 && !covered.has(u.head - 1) && isSpeakerLine(u.head - 1)) {
        u.head--;
        covered.add(u.head);
      }
    }
  }
  function isSpeakerLine(k: number): boolean {
    const list = byLine.get(k) ?? [];
    return list.length === 1 && commands[list[0]!]!.name === "chara_ptext" && !commands[list[0]!]!.pm.face;
  }

  // ---- 行差分を変更 / 追加 / 削除に分類 ----
  const status: Status[] = B.map(() => ({ op: "keep", cur: -1 }) as Status);
  /** 追加行（現在の .lim 行インデックス）を、直前のベース .lim 行インデックス（先頭なら -1）ごとに保持するマップ。 */
  const insertsAfter = new Map<number, number[]>();
  {
    let lastBase = -1;
    const addInsert = (c: number) => {
      const list = insertsAfter.get(lastBase) ?? [];
      list.push(c);
      insertsAfter.set(lastBase, list);
    };
    let i = 0;
    while (i < ops.length) {
      const op = ops[i]!;
      if (op.op === "equal") {
        status[op.a] = { op: "keep", cur: op.b };
        lastBase = op.a;
        i++;
        continue;
      }
      const dels: number[] = [];
      const ins: number[] = [];
      while (i < ops.length && ops[i]!.op !== "equal") {
        const o = ops[i]!;
        if (o.op === "delete") dels.push(o.a);
        else if (o.op === "insert") ins.push(o.b);
        i++;
      }
      const pairs = pairLines(dels, ins);
      let di = 0;
      let ci = 0;
      for (const [d, c] of [...pairs, [Infinity, Infinity] as const]) {
        while (di < dels.length && dels[di]! < d) {
          status[dels[di]!] = { op: "delete" };
          lastBase = dels[di]!;
          di++;
        }
        while (ci < ins.length && ins[ci]! < c) addInsert(ins[ci++]!);
        if (d === Infinity) break;
        status[d] = { op: "modify", cur: c };
        lastBase = d;
        di++;
        ci++;
      }
    }
  }

  function pairLines(dels: number[], ins: number[]): [number, number][] {
    const sim = (d: number, c: number): number => {
      const a = Bl[d]!;
      const b = Cl[c]!;
      if (a.kind !== b.kind) return -1;
      if (a.kind === "blank") return -1;
      if (a.kind === "command" && b.kind === "command") return a.name === b.name ? 1 : -1;
      if (a.kind === "jump" && b.kind === "jump") return a.name === b.name ? 1 : -1;
      if (a.kind === "text" && b.kind === "text") return dice(a.body, b.body);
      if (a.kind === "option" && b.kind === "option") return 0.7 * dice(a.body, b.body) + (a.target === b.target ? 0.3 : 0);
      if (a.kind === "label" && b.kind === "label") return 0.3 + 0.7 * dice(a.name, b.name);
      return 0.6;
    };
    // 順序を保ったペアリングのうち類似度の合計が最大になる組を DP で求める（行数が同じで種別も一致する場合は順番通りに対応付ける）
    const n = dels.length;
    const m = ins.length;
    const score = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
    const threshold = n === m ? 0 : 0.25;
    for (let x = 1; x <= n; x++) {
      for (let y = 1; y <= m; y++) {
        const s = sim(dels[x - 1]!, ins[y - 1]!);
        const diag = s >= threshold && s >= 0 ? score[x - 1]![y - 1]! + 0.5 + s : -Infinity;
        score[x]![y] = Math.max(score[x - 1]![y]!, score[x]![y - 1]!, diag);
      }
    }
    const pairs: [number, number][] = [];
    let x = n;
    let y = m;
    while (x > 0 && y > 0) {
      const s = sim(dels[x - 1]!, ins[y - 1]!);
      if (s >= threshold && s >= 0 && score[x]![y] === score[x - 1]![y - 1]! + 0.5 + s) {
        pairs.push([dels[x - 1]!, ins[y - 1]!]);
        x--;
        y--;
      } else if (score[x]![y] === score[x - 1]![y]) x--;
      else y--;
    }
    return pairs.reverse();
  }

  // ---- 追加行の挿入位置を決定 ----
  /** .ks の k 行目の直前に挿入する追加行グループの配列。 */
  const placed = new Map<number, number[][]>();
  /** 同一 Unit 内の途中行の直後に挿入する追加行マップ（Unit ごと）。 */
  const inside = new Map<Unit, Map<number, number[]>>();
  const sortedUnits = [...units].sort((a, b) => a.head - b.head);
  const place = (k: number, group: number[]) => {
    const list = placed.get(k) ?? [];
    list.push(group);
    placed.set(k, list);
  };
  // ソースマップ対応のあるベース行まで遡ってアンカーを決める。空行だけを挟んで同じアンカーに帰着する追加行グループは1つに統合する
  // （別々に配置すると先頭行が本文かコマンドかで挿入位置が変わり、`[endif]` が `[if]` より前に出るなど順序が逆転するため）
  const anchored: { a: number; group: number[] }[] = [];
  for (const [anchor, group] of insertsAfter) {
    let a = anchor;
    while (a >= 0 && !input.map[a]) a--;
    const last = anchored.at(-1);
    if (last && last.a === a) last.group.push(...group);
    else anchored.push({ a, group: [...group] });
  }
  for (const { a, group } of anchored) {
    if (a < 0) {
      const first = sortedUnits[0];
      place(first ? glueSpot(0, first.head, Cl[group[0]!]!) : K.length + 1, group);
      continue;
    }
    const u = unitOf[a]!;
    const kind = input.map[a]!.kind;
    if (kind === "choice") {
      // @choice の直後（最初の選択肢の前）に挿入する
      const next = input.map.findIndex((o, i) => i > a && o !== null && unitOf[i] !== u);
      place(next >= 0 ? unitOf[next]!.head : u.head, group);
      continue;
    }
    const later = u.members.filter((m) => m > a);
    if (later.length > 0 && !(kind === "choice-end")) {
      const map = inside.get(u) ?? new Map<number, number[]>();
      map.set(a, [...(map.get(a) ?? []), ...group]);
      inside.set(u, map);
      continue;
    }
    const next = sortedUnits[sortedUnits.indexOf(u) + 1];
    place(glueSpot(u.to, next ? next.head : K.length + 1, Cl[group[0]!]!), group);
  }

  /**
   * 直前の Unit 末尾（end 行）と次の Unit 先頭（nextHead 行）の間で、追加行を挿入する .ks 行番号（その行の直前に配置）を返す。
   * 本文はテキストブロック内（直前の本文の直後、または次ブロックの `[tb_start_text]` 直後）、コマンドはブロック外に配置する。
   */
  function glueSpot(end: number, nextHead: number, first: LimLine): number {
    const after = before[end + 1]!;
    const glue: number[] = [];
    for (let k = end + 1; k < nextHead; k++) glue.push(k);
    const opener = glue.find((k) => (byLine.get(k) ?? []).some((i) => commands[i]!.name === "tb_start_text"));
    const closer = glue.find((k) => (byLine.get(k) ?? []).some((i) => commands[i]!.name === "_tb_end_text"));
    if (first.kind === "text") {
      if (after.inBlock) return end + 1;
      if (opener !== undefined) return opener + 1;
      return end + 1;
    }
    if (first.kind === "option") return end + 1;
    if (!after.inBlock) return end + 1;
    if (closer !== undefined) return closer + 1;
    return end + 1;
  }

  // ---- .ks の再構築 ----
  const out: string[] = [];
  const state: State = { inBlock: false, speaker: "" };
  /** ベース .ks の k 行目をそのまま（または text に差し替えて）出力する。出力前にテキストブロックの開閉状態をベース側の前提に合わせる。 */
  const writeBase = (k: number, text: string = K[k - 1]!) => {
    const want = before[k]!;
    const names = (byLine.get(k) ?? []).map((i) => commands[i]!.name);
    if (state.inBlock !== want.inBlock) {
      if (!state.inBlock && names.includes("_tb_end_text")) {
        // すでにブロック外なら閉じタグの出力をスキップする
        state.inBlock = false;
        return;
      }
      if (state.inBlock && names.includes("tb_start_text")) return;
      if (block) {
        pushRaw(want.inBlock ? block.open : block.close);
        state.inBlock = want.inBlock;
      }
    }
    out.push(text);
    const s = applyLine(state, k);
    state.inBlock = s.inBlock;
    state.speaker = s.speaker;
  };
  const pushRaw = (text: string) => out.push(text + eol);
  const speakerLine = (name: string) =>
    speakerRaw.get(name) ?? input.project.speakerLines.get(name) ?? (name === "" ? "#" : `#${[...speakerRaw.values()].some((r) => r.startsWith("# ")) ? " " : ""}${name}`);
  const ensureOutside = () => {
    if (state.inBlock && block) {
      pushRaw(block.close);
      state.inBlock = false;
    }
  };
  const ensureSpeaker = (name: string) => {
    if (state.speaker === name) return;
    pushRaw(speakerLine(name));
    state.speaker = name;
  };

  const pieceOf = (tag: number) => pieceAt(K, commands, byLine, tag);
  const pieceText = (tag: number) => {
    const p = pieceOf(tag);
    return p ? K[p.line - 1]!.slice(p.start, p.end) : null;
  };
  /** Unit を代表する主タグのインデックス（複数タグが統合された場合は末尾のタグ）。 */
  const mainTag = (u: Unit) => u.tags.at(-1);
  const curLineNo = (c: number) => c + 1;
  const issue = (severity: BackportIssue["severity"], message: string, cur: number | null, ks: number | null) =>
    issues.push({ severity, limLine: cur === null ? null : curLineNo(cur), ksLine: ks, message });

  /** 現在の .lim の本文行を .ks の地の文文字列へ変換する。 */
  const ksText = (line: Extract<LimLine, { kind: "text" }>, ruby: RubyStyle, local: readonly string[], cur: number, ks: number | null) => {
    // 単一行のみ表示名を上書きする {name …} は TyranoScript に対応構文がないため、元の話者のまま出力して警告を記録する
    if (line.name !== undefined) issue("warning", `台詞の表示名 {name ${line.name}} は .ks に戻せないため、話者 ${line.speaker} のまま書き戻します`, cur, ks);
    return inlineToKs(line.content, {
      ruby,
      inlineCommand: (node) => invertInline(node, local),
      problem: (m) => issue("error", m, cur, ks),
    });
  };
  const invertInline = (node: Extract<Inline, { kind: "command" }>, local: readonly string[]): string | null => {
    const text = `@${node.name}${node.args.map((a) => ` ${a.key === null ? "" : `${a.key}=`}${printArg(a.value)}`).join("")}`;
    const target = readLimLines(text, []);
    const templates = [...local.filter((p) => sameCommand(p, node.name)), ...templatesFor(node.name, null)];
    const piece = input.inverter.invert(templates, target);
    return piece === null ? null : piece.trim().startsWith("@") ? `[${tagBody(piece)}]` : piece;
  };
  const sameCommand = (piece: string, name: string) => {
    const l = input.inverter.convertPiece(piece).find((x) => x.kind === "command");
    return l?.kind === "command" && l.name === name;
  };
  /** 指定コマンドの逆変換テンプレートとなるタグ一覧を返す（同一ファイル内の近い位置のタグを優先。ks は挿入先の行番号）。 */
  function templatesFor(name: string, ks: number | null): string[] {
    const local: { piece: string; at: number }[] = [];
    for (const u of units) {
      if (u.members.length !== 1) continue;
      const l = Bl[u.members[0]!]!;
      const n = l.kind === "command" ? l.name : l.kind === "jump" ? l.name : l.kind === "set" ? "set" : l.kind === "option" ? "option" : null;
      if (n !== name) continue;
      const tag = mainTag(u);
      const piece = tag === undefined ? null : pieceText(tag);
      if (piece) local.push({ piece, at: u.from });
    }
    if (ks !== null) local.sort((a, b) => Math.abs(a.at - ks) + (a.at > ks ? 0.5 : 0) - (Math.abs(b.at - ks) + (b.at > ks ? 0.5 : 0)));
    return [...new Set([...local.slice(0, 4).map((x) => x.piece), ...(input.project.templates.get(name) ?? [])])].slice(0, 6);
  }

  /** 対象 .ks 行群で使われているルビ記法を返す（検出できなければファイルまたはプロジェクトの既定値）。 */
  const rubyOf = (lines: readonly string[]) => rubyStyleOf(lines.join("\n")) ?? fileRuby;

  /**
   * 変更された本文 Unit の新しい .ks 行配列を生成する（元のインデント、改行分割位置、末尾の `[p]` を維持）。
   * 行末に `{noclick}` があれば `[p]` を省き、ベース行（was）の末尾にあった `{noclick}` が削除された場合は `[p]` を補う。
   */
  const rewriteText = (u: Unit, cur: number, was?: Extract<LimLine, { kind: "text" }>): string[] => {
    const line = Cl[cur] as Extract<LimLine, { kind: "text" }>;
    const original = K.slice(u.from - 1, u.to);
    const local = original.flatMap((raw) => scanKsLine(raw).flatMap((p) => (p.kind === "tag" ? [raw.slice(p.start, p.end)] : [])));
    let body = ksText(line, rubyOf(original), local, cur, u.from);
    // 元の行が TyranoBuilder の `[lr]`（`[l][r]` の短縮タグ）を使っていればそれに合わせる
    if (original.some((l) => l.includes("[lr]"))) body = body.replaceAll("[l][r]", "[lr]");
    const last = original.at(-1)!;
    const lastPieces = scanKsLine(last);
    const tail = lastPieces.at(-1);
    const ended = tail && tail.kind === "tag" && /^\[p\s*\]$/.test(last.slice(tail.start, tail.end)) ? last.slice(tail.start, tail.end) : "";
    const pTag = endsWithNoclick(line.content) ? "" : ended === "" && was && endsWithNoclick(was.content) ? pageEnd : ended;
    const indent = /^[ \t]*/.exec(original[0]!)![0];
    const cr = original[0]!.endsWith("\r") ? "\r" : "";
    // 元の .ks が複数行に分かれている場合（`[r]` などで改行している場合）は同じタグ位置で分割する
    const parts: string[] = [];
    if (original.length > 1) {
      let rest = body;
      for (const raw of original.slice(0, -1)) {
        const pieces = scanKsLine(raw);
        const endTag = pieces.at(-1)?.kind === "tag" ? raw.slice(pieces.at(-1)!.start, pieces.at(-1)!.end) : null;
        const at = endTag ? rest.indexOf(endTag) : -1;
        if (at < 0) break;
        parts.push(rest.slice(0, at + endTag!.length));
        rest = rest.slice(at + endTag!.length);
      }
      if (parts.length === original.length - 1) parts.push(rest);
      else parts.length = 0;
    }
    if (parts.length === 0) parts.push(body);
    return parts.map((p, i) => `${i === 0 ? indent + guardKsLine(p) : guardKsLine(p)}${i === parts.length - 1 ? pTag : ""}${cr}`);
  };

  /** Unit を未変更のまま出力する（本文 Unit の場合は話者指定行を出力したあと現在の話者状態をベース側に合わせる）。 */
  const writeUnitAsIs = (u: Unit) => {
    const isText = u.members.every((m) => input.map[m]!.kind === "text");
    for (let k = u.head; k <= u.to; k++) {
      if (isText && k === u.from) {
        // テキストブロックの開閉状態を先に揃えてから話者を合わせる
        if (state.inBlock !== before[k]!.inBlock && block) {
          pushRaw(before[k]!.inBlock ? block.open : block.close);
          state.inBlock = before[k]!.inBlock;
        }
        ensureSpeaker(before[k]!.speaker);
      }
      writeBase(k);
    }
  };

  /** Unit 内の指定タグを削除して出力する（タグ削除後に行が空になる場合は行ごと省く）。 */
  const removeTags = (u: Unit, tags: readonly number[]) => {
    const cuts = new Map<number, { start: number; end: number }[]>();
    for (const t of tags) {
      const p = pieceOf(t);
      if (!p) continue;
      const list = cuts.get(p.line) ?? [];
      list.push(p);
      cuts.set(p.line, list);
    }
    for (let k = u.head; k <= u.to; k++) {
      const list = cuts.get(k);
      if (!list) {
        if (k >= u.from && u.members.every((m) => input.map[m]!.kind === "text")) continue; // 本文 Unit 全体の削除時は本文行もスキップ
        if (k < u.from) continue; // 本文 Unit に含まれる直前の話者指定行もスキップ
        writeBase(k);
        continue;
      }
      let raw = K[k - 1]!;
      for (const c of [...list].sort((a, b) => b.start - a.start)) raw = raw.slice(0, c.start) + raw.slice(c.end);
      if (raw.trim() === "") continue;
      writeBase(k, raw);
    }
  };

  /** Unit 内の指定タグ tag を piece に差し替えて出力する。 */
  const replaceTag = (u: Unit, tag: number, piece: string) => {
    const p = pieceOf(tag);
    for (let k = u.head; k <= u.to; k++) {
      if (p && k === p.line) {
        const raw = K[k - 1]!;
        writeBase(k, raw.slice(0, p.start) + piece + raw.slice(p.end));
      } else writeBase(k);
    }
  };

  /** 変更行または内部への追加行を含む Unit について、対応する現在の .lim 行インデックス列を返す。 */
  const targetOf = (u: Unit): number[] => {
    const lines: number[] = [];
    const extra = inside.get(u);
    for (const m of u.members) {
      const s = status[m]!;
      if (s.op !== "delete") lines.push(s.cur);
      for (const c of extra?.get(m) ?? []) lines.push(c);
    }
    return lines;
  };

  /** 同一行内の `[link]`〜`[endlink]` で構成される選択肢 Unit であれば、その行番号と文字範囲を返す。 */
  const linkSpan = (u: Unit) => {
    if (u.tags.length !== 2 || commands[u.tags[0]!]!.name !== "link" || commands[u.tags[1]!]!.name !== "endlink") return null;
    const a = pieceOf(u.tags[0]!);
    const b = pieceOf(u.tags[1]!);
    if (!a || !b || a.line !== b.line) return null;
    return { line: a.line, start: a.start, linkEnd: a.end, endStart: b.start, end: b.end };
  };
  /** `[link]` 形式の選択肢行 raw（span は `[link]`〜`[endlink]` の範囲）を、現在の選択肢 option の内容に合わせて書き換える。 */
  const makeLinkOption = (raw: string, span: NonNullable<ReturnType<typeof linkSpan>>, option: Extract<LimLine, { kind: "option" }>, cur: number): string | null => {
    const linkPiece = raw.slice(span.start, span.linkEnd);
    const endPiece = raw.slice(span.endStart, span.end);
    const text = inlineToKs(option.content, { ruby: rubyOf([raw]), inlineCommand: () => null, problem: (m) => issue("error", m, cur, span.line) });
    const pm = parseTag(tagBody(linkPiece), 0).pm;
    // 選択肢の表示条件（if=）は `[link]` タグの cond 属性へ変換する
    const cond = optionCond(option);
    for (const edits of targetEdits(option.target, pm, input.file)) {
      const link = wrapTag(editTagBody(tagBody(linkPiece), { ...edits, cond: cond ?? null }), false);
      const check = input.inverter.convertPiece(`${link}${text}${endPiece}[s]`);
      if (linesDistance(check, [{ kind: "choice" }, option, { kind: "end", closes: "choice" }], input.registry) === 0) {
        return raw.slice(0, span.start) + link + text + endPiece + raw.slice(span.end);
      }
    }
    return null;
  };
  /** 選択肢行から `[link]`〜`[endlink]` 部分を除去した残りの文字列を返す（改行タグのみが残る場合は null）。 */
  const withoutLink = (raw: string, span: NonNullable<ReturnType<typeof linkSpan>>) => {
    const rest = raw.slice(0, span.start) + raw.slice(span.end);
    return /^\s*(\[[lr]\]\s*)*$/.test(rest) ? null : rest;
  };

  const writeUnit = (u: Unit) => {
    const changed = u.members.some((m) => status[m]!.op !== "keep") || inside.has(u);
    if (!changed) {
      writeUnitAsIs(u);
      return;
    }
    const kinds = u.members.map((m) => input.map[m]!.kind);
    const allDeleted = u.members.every((m) => status[m]!.op === "delete") && !inside.has(u);
    if (allDeleted) {
      stats.deleted += u.members.length;
      if (kinds.every((k) => k === "text")) return;
      const span = linkSpan(u);
      if (span) {
        const rest = withoutLink(K[span.line - 1]!, span);
        if (rest !== null) writeBase(span.line, rest);
        return;
      }
      removeTags(u, u.tags);
      return;
    }
    // 単一行の本文 Unit
    if (u.members.length === 1 && kinds[0] === "text") {
      const s = status[u.members[0]!]!;
      if (s.op !== "modify") return writeUnitAsIs(u);
      stats.modified++;
      const was = Bl[u.members[0]!] as Extract<LimLine, { kind: "text" }>;
      const now = Cl[s.cur]!;
      if (now.kind !== "text") return writeUnitAsIs(u);
      const lines = rewriteText(u, s.cur, was);
      if (was.speaker === now.speaker) for (let k = u.head; k < u.from; k++) writeBase(k);
      // テキストブロックの開閉状態をベース側の前提に合わせる
      if (state.inBlock !== before[u.from]!.inBlock && block) {
        pushRaw(before[u.from]!.inBlock ? block.open : block.close);
        state.inBlock = before[u.from]!.inBlock;
      }
      ensureSpeaker(now.speaker);
      out.push(...lines);
      return;
    }
    const target = targetOf(u);
    const targetLines = target.map((c) => Cl[c]!);
    stats.modified += u.members.filter((m) => status[m]!.op === "modify").length;
    stats.deleted += u.members.filter((m) => status[m]!.op === "delete").length;
    stats.inserted += target.length - u.members.filter((m) => status[m]!.op !== "delete").length;
    const fail = (message: string) => {
      stats.failed++;
      issue("error", `${message}（元の .ks のまま残しました）`, target[0] ?? null, u.from);
      writeUnitAsIs(u);
    };
    // ラベル Unit
    if (u.members.length === 1 && kinds[0] === "label") {
      const now = targetLines[0];
      if (targetLines.length !== 1 || now?.kind !== "label") return fail("ラベルの行を書き戻せません");
      const raw = K[u.from - 1]!;
      return writeBase(u.from, raw.replace(/^(\s*\*)[^|\r]*/, `$1${now.name}`));
    }
    // [if] / [elsif] / [ignore] の条件分岐 Unit
    if (u.members.length === 1 && (kinds[0] === "if" || kinds[0] === "elif") && targetLines.length === 1) {
      const now = targetLines[0]!;
      const tag = mainTag(u);
      const piece = tag === undefined ? null : pieceText(tag);
      if (piece && (now.kind === "if" || now.kind === "elif")) {
        const body = tagBody(piece);
        const ignore = /^\s*ignore\b/.test(body);
        const expr = ignore ? /^!\((.*)\)$/.exec(now.expr)?.[1] : now.expr;
        if (expr !== undefined) {
          const made = wrapTag(editTagBody(body, { exp: jsExpression(expr) }), piece.trim().startsWith("@"));
          if (linesDistance(input.inverter.convertPiece(made), [now], input.registry) === 0) return replaceTag(u, tag!, made);
        }
      }
      return fail("条件の式を .ks の式に戻せません");
    }
    // [link]〜[endlink] 形式の選択肢 Unit
    const span = u.members.length === 1 && kinds[0] === "option" ? linkSpan(u) : null;
    if (span) {
      const now = targetLines[0];
      if (targetLines.length !== 1 || now?.kind !== "option") return fail("選択肢を書き戻せません");
      const made = makeLinkOption(K[span.line - 1]!, span, now, target[0]!);
      if (made === null) return fail("[link] の選択肢を書き戻せません");
      for (let k = u.head; k <= u.to; k++) writeBase(k, k === span.line ? made : K[k - 1]!);
      return;
    }
    // 単一の .ks タグから生成された Unit（コマンド、選択肢、cond 付きタグ、連続する @set）
    const ownTags = u.tags.filter((t) => commands[t]!.name !== "chara_ptext" || commands[t]!.pm.face);
    const tag = mainTag(u);
    if (tag !== undefined && new Set(ownTags).size === 1 && !kinds.includes("text") && !kinds.includes("script")) {
      const piece = pieceText(tag);
      if (piece === null) return fail("タグの位置が分かりません");
      if (targetLines.length === 0) return removeTags(u, [tag]);
      // 選択肢タグ（[glink] 等）は単一タグの変換結果が @choice 〜 @end で囲まれるため、比較対象にもブロック枠を補う
      const lines = [...targetLines];
      const firstOption = lines.findIndex((l) => l.kind === "option");
      if (firstOption >= 0 && !lines.some((l) => l.kind === "choice")) {
        lines.splice(firstOption, 0, { kind: "choice" });
        lines.push({ kind: "end", closes: "choice" });
      }
      const made = input.inverter.invert([piece], lines, piece);
      if (made === null) return fail(`${describe(targetLines[0]!)} を .ks のタグに戻せません`);
      return replaceTag(u, tag, made);
    }
    if (u.tags.some((t) => commands[t]!.name === "iscript")) return fail("取り込み設定が [iscript] を置き換えた行の書き換えは書き戻せません");
    return fail("一つの .ks の行から出た複数の行の書き換えは書き戻せません");
  };

  /** 削除された単一行の本文 Unit を保持するマップ。同じ本文が別位置へ移動（追加）された場合に元の .ks 行を再利用する。 */
  const movedText = new Map<string, Unit[]>();
  for (const u of units) {
    const m = u.members[0]!;
    if (u.members.length !== 1 || input.map[m]!.kind !== "text" || status[m]!.op !== "delete") continue;
    // 本文用インラインタグ以外のタグを含まない純粋な本文行のみを対象とする
    if (K.slice(u.from - 1, u.to).some((raw) => scanKsLine(raw).some((p) => p.kind === "tag" && !/^\[(p|l|r|lr|srb|erb|ruby|font|resetfont|mark|endmark)\b/.test(raw.slice(p.start, p.end))))) continue;
    const list = movedText.get(key(B[m]!)) ?? [];
    list.push(u);
    movedText.set(key(B[m]!), list);
  }

  /** .ks の k 行目に最も近い選択肢 Unit を返す（距離が同じ場合は前方にあるものを優先）。 */
  const nearestOption = (k: number) =>
    units
      .filter((u) => u.members.length === 1 && input.map[u.members[0]!]!.kind === "option")
      .sort((a, b) => Math.abs(a.from - k) + (a.from > k ? 0.5 : 0) - (Math.abs(b.from - k) + (b.from > k ? 0.5 : 0)))[0];

  /** 追加された .lim 行グループを .ks 形式に変換して出力する。 */
  const writeGroup = (group: readonly number[], near: number) => {
    for (const c of group) {
      const line = Cl[c]!;
      switch (line.kind) {
        case "blank":
        case "use":
          continue;
        case "comment":
          pushRaw(`;${line.text}`);
          continue;
        case "label":
          ensureOutside();
          pushRaw(`*${line.name}`);
          stats.inserted++;
          continue;
        case "text": {
          if (block && !state.inBlock) {
            pushRaw(block.open);
            state.inBlock = true;
          }
          ensureSpeaker(line.speaker);
          stats.inserted++;
          // 別位置から移動されただけの本文（同一内容の削除行が存在するもの）は、元の .ks 行をそのまま再利用する
          const moved = movedText.get(key(C[c]!))?.shift();
          if (moved) out.push(...K.slice(moved.from - 1, moved.to));
          // 行末に {noclick} がある場合はクリック待ち改ページタグ（[p]）を付けない
          else pushRaw(guardKsLine(ksText(line, fileRuby, [], c, null)) + (endsWithNoclick(line.content) ? "" : pageEnd));
          continue;
        }
        case "if":
        case "elif": {
          ensureOutside();
          const made = `[${line.kind === "if" ? "if" : "elsif"} exp="${jsExpression(line.expr)}"]`;
          if (linesDistance(input.inverter.convertPiece(made), [line], input.registry) !== 0) issue("error", `条件の式 ${line.expr} を .ks の式に戻せません`, c, null);
          pushRaw(made);
          stats.inserted++;
          continue;
        }
        case "else":
          ensureOutside();
          pushRaw("[else]");
          continue;
        case "end":
          ensureOutside();
          if (line.closes === "if") pushRaw("[endif]");
          else if (line.closes === "choice") pushRaw(mostCommon(K.flatMap((l) => l.match(/^\s*\[s\s*\]\s*$/)?.[0].trim() ?? [])) ?? "[s]");
          else if (line.closes === "script") pushRaw("[endscript]");
          else if (line.closes === "html") pushRaw("[endhtml]");
          else if (line.closes === "while" || line.closes === "for" || line.closes === "with" || line.closes === "body") issue("error", `@${line.closes === "body" ? "staff-roll" : line.closes} は TyranoScript に無いため書き戻せません`, c, null);
          else issue("error", "対応するブロックの無い @end を書き戻せません", c, null);
          continue;
        case "choice":
          ensureOutside();
          continue;
        case "script":
          if (line.open) {
            ensureOutside();
            pushRaw("[iscript]");
          } else pushRaw(line.code.replace(/^ {2}/, ""));
          continue;
        case "define":
          issue("error", "@define（マクロ）の追加は書き戻せません", c, null);
          stats.failed++;
          continue;
        case "option":
        case "command":
        case "set":
        case "jump": {
          // 既存の選択肢が [link] 形式なら追加する選択肢も [link] 形式に揃える（[r] で終わる行を優先してテンプレートにする）
          if (line.kind === "option") {
            const neighbor = nearestOption(near);
            const links = neighbor && linkSpan(neighbor) ? units.filter((u) => u.members.length === 1 && input.map[u.members[0]!]!.kind === "option" && linkSpan(u)) : [];
            const model = links.find((u) => /\[r\]\s*$/.test(K[u.from - 1]!) && Math.abs(u.from - neighbor!.from) < 20) ?? neighbor;
            const span = model ? linkSpan(model) : null;
            if (span) {
              stats.inserted++;
              // 直前の選択肢行末に [r] がなく、テンプレート行が [r] で終わっている場合は直前行にも [r] を補う
              const prev = out.at(-1);
              if (prev !== undefined && prev.includes("[endlink]") && !/\[r\]\s*$/.test(prev) && /\[r\]\s*$/.test(K[span.line - 1]!)) out[out.length - 1] = prev.replace(/(\r?)$/, "[r]$1");
              const made = makeLinkOption(K[span.line - 1]!, span, line, c);
              if (made === null) {
                stats.failed++;
                issue("error", "[link] の選択肢を書き戻せません（.ks にはコメントとして残しました）", c, null);
                pushRaw(`; lim backport: ${C[c]!.trim()}`);
              } else pushRaw(made.replace(/\r$/, ""));
              continue;
            }
          }
          ensureOutside();
          if (line.kind === "command" && line.name === "html") {
            // @html 名前 x= y= を [html name= left= top=] に変換する（内部の HTML 行と [endhtml] は後続行の処理で出力される）
            const value = (key: string, position?: number) => {
              const a = line.args.find((x) => x.key === key) ?? (position === undefined ? undefined : line.args.filter((x) => x.key === null)[position]);
              return a && (a.value.kind === "string" || a.value.kind === "number") ? String(a.value.value) : null;
            };
            const attrs = [["name", value("name", 0)], ["left", value("x")], ["top", value("y")]].filter(([, v]) => v !== null).map(([k, v]) => ` ${k}="${v}"`);
            pushRaw(`[html${attrs.join("")}]`);
            stats.inserted++;
            continue;
          }
          const name = line.kind === "command" ? line.name : line.kind === "jump" ? line.name : line.kind === "set" ? "set" : "option";
          // 行末の if=(式) ガードは一旦外してタグへ逆変換し、生成されたタグに cond= を付与する（複数タグになる場合は [if]〜[endif] で囲む）
          const cond = line.kind !== "option" ? line.cond : undefined;
          const plain: LimLine = line.kind !== "option" && cond !== undefined ? (({ cond: _c, ...rest }) => rest as LimLine)(line) : line;
          const target: LimLine[] = plain.kind === "option" ? [{ kind: "choice" }, plain, { kind: "end", closes: "choice" }] : [plain];
          const inverted = input.inverter.invert(templatesFor(name, near), target);
          const made = inverted === null || cond === undefined ? inverted : withCond(inverted, jsExpression(cond));
          stats.inserted++;
          if (made === null) {
            stats.failed++;
            issue("error", `${describe(line)} を .ks のタグに戻せません（.ks にはコメントとして残しました）`, c, null);
            pushRaw(`; lim backport: ${C[c]!.trim()}`);
          } else pushRaw(made);
          continue;
        }
      }
    }
  };

  const flushPlaced = (k: number) => {
    for (const group of placed.get(k) ?? []) writeGroup(group, k);
    placed.delete(k);
  };

  let k = 1;
  for (const u of sortedUnits) {
    while (k < u.head) {
      flushPlaced(k);
      writeBase(k);
      k++;
    }
    flushPlaced(u.head);
    writeUnit(u);
    k = u.to + 1;
  }
  while (k <= K.length) {
    flushPlaced(k);
    writeBase(k);
    k++;
  }
  flushPlaced(K.length + 1);
  for (const [, groups] of placed) for (const g of groups) writeGroup(g, K.length);
  if (state.inBlock && !before[K.length + 1]!.inBlock && block) pushRaw(block.close);

  return { ks: tidy(out).join("\n") + (trailingNewline ? "\n" : ""), issues, stats };

  function describe(l: LimLine): string {
    switch (l.kind) {
      case "command":
        return `@${l.name}`;
      case "jump":
        return `@${l.name}`;
      case "set":
        return "@set";
      case "option":
        return "選択肢";
      default:
        return l.kind;
    }
  }
  /** 再構築の過程で生じた空のテキストブロック（開いた直後に閉じるペア）を除去する。 */
  function tidy(lines: string[]): string[] {
    if (!block) return lines;
    const result: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]!.trim() === block.open && lines[i + 1]?.trim() === block.close && !K.some((l, j) => l.trim() === block.open && K[j + 1]?.trim() === block.close)) {
        i++;
        continue;
      }
      result.push(lines[i]!);
    }
    return result;
  }
}

/**
 * 書き戻したタグ文字列に条件式 `cond="式"` を付与する（.lim の `if=(式)` に対応）。
 * 単一タグ（`[tag …]` または `@tag …`）なら属性として追加し、複数タグなら `[if exp="式"]`〜`[endif]` で囲む。
 */
export function withCond(made: string, js: string): string {
  const trimmed = made.trim();
  // テンプレートタグの空白スタイル（TyranoBuilder の `  key="v"  ]` など）に合わせて属性を挿入する
  if (/^\[[^\[\]]*\]$/.test(trimmed)) return made.replace(/(\s*)\]\s*$/, (_m, sp: string) => `${sp || " "}cond="${js}"${sp}]`);
  if (/^@\S+/.test(trimmed) && !made.includes("\n")) return `${made.replace(/\s+$/, "")} cond="${js}"`;
  return `[if exp="${js}"]${made}[endif]`;
}

/** lex が返した commands[tag] が占める .ks 行内の文字範囲を返す。`#` / `*` / `@` 行は行全体、特定できなければ null。 */
function pieceAt(K: readonly string[], commands: readonly RawCommand[], byLine: ReadonlyMap<number, number[]>, tag: number): { line: number; start: number; end: number } | null {
  const c = commands[tag];
  if (!c) return null;
  const raw = K[c.line - 1];
  if (raw === undefined) return null;
  const onLine = byLine.get(c.line) ?? [];
  const trimmed = raw.trim();
  if (trimmed.startsWith("#") || trimmed.startsWith("*") || trimmed.startsWith("@")) {
    if (onLine.length !== 1) return null;
    const start = raw.indexOf(trimmed);
    return { line: c.line, start, end: start + trimmed.length };
  }
  const pieces = scanKsLine(raw);
  if (pieces.length !== onLine.length) return null;
  const p = pieces[onLine.indexOf(tag)]!;
  return { line: c.line, start: p.start, end: p.end };
}

/**
 * ベースファイルからコマンドごとのテンプレートタグ（単一タグから1行のコマンドに変換されたもの）を収集する。
 * 他ファイルで同じコマンドが新規追加された際の逆変換テンプレートとして使用する。
 */
export function collectTemplates(file: string, baseKs: string, baseLim: string, map: readonly (LineOrigin | null)[], speakers: Iterable<string>, into: Map<string, string[]>, limit = 3): void {
  const K = baseKs.split("\n");
  const commands = lex(baseKs, file).commands;
  const byLine = new Map<number, number[]>();
  commands.forEach((c, i) => byLine.set(c.line, [...(byLine.get(c.line) ?? []), i]));
  const lines = readLimLines(baseLim, speakers);
  map.forEach((o, i) => {
    if (!o?.tags || o.tags.length !== 1 || (o.kind !== "command" && o.kind !== "option")) return;
    const l = lines[i];
    const name = l?.kind === "command" ? l.name : l?.kind === "jump" ? l.name : l?.kind === "set" ? "set" : l?.kind === "option" ? "option" : null;
    if (!name) return;
    const list = into.get(name) ?? [];
    if (list.length >= limit) return;
    const p = pieceAt(K, commands, byLine, o.tags[0]!);
    if (!p) return;
    const piece = K[p.line - 1]!.slice(p.start, p.end);
    if (!list.includes(piece)) list.push(piece);
    into.set(name, list);
  });
}

/** ベースの .ks から、話者名と最初に出現した表情指定なし `#…` 行の対応を収集する。 */
export function collectSpeakerLines(file: string, baseKs: string, charas: CharaDefs, into: Map<string, string>): void {
  const K = baseKs.split("\n");
  for (const c of lex(baseKs, file).commands) {
    if (c.name !== "chara_ptext" || c.pm.face) continue;
    const name = speakerName(c.pm.name?.trim() ?? "", charas);
    if (!into.has(name)) into.set(name, K[c.line - 1]!.trim());
  }
}

function printArg(v: import("@liminalia/lang").Literal): string {
  switch (v.kind) {
    case "string":
      return v.quoted ? JSON.stringify(v.value) : v.value;
    case "number":
      return String(v.value);
    case "duration":
      return v.source;
    case "bool":
      return String(v.value);
    case "color":
      return v.value;
    case "expr":
      return `(${v.source})`;
  }
}

function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (text.endsWith("\n")) lines.pop();
  return lines;
}

function mostCommon(items: readonly string[]): string | null {
  const counts = new Map<string, number>();
  for (const i of items) counts.set(i, (counts.get(i) ?? 0) + 1);
  let best: string | null = null;
  let n = 0;
  for (const [i, c] of counts) if (c > n) [best, n] = [i, c];
  return best;
}

/** .ks テキスト内で最も多く使われているルビ記法を判定する。ルビが存在しなければ null を返す。 */
export function rubyStyleOf(text: string): RubyStyle | null {
  const auto = text.match(/[｜|][^《》\n[\]]+《[^》\n]+》/g) ?? [];
  const srb = (text.match(/\[srb\b/g) ?? []).length;
  const ruby = (text.match(/\[ruby\b/g) ?? []).length;
  if (auto.length === 0 && srb === 0 && ruby === 0) return null;
  if (auto.length >= srb && auto.length >= ruby) return { kind: "auto", bar: auto.filter((a) => a.startsWith("|")).length > auto.length / 2 ? "|" : "｜" };
  return srb >= ruby ? { kind: "srb", bar: "｜" } : { kind: "ruby", bar: "｜" };
}

/** 文字列のバイグラム Dice 係数（0〜1）を返す。削除行と追加行の類似度判定に使用する。 */
function dice(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const grams = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const g = a.slice(i, i + 2);
    grams.set(g, (grams.get(g) ?? 0) + 1);
  }
  let hit = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const g = b.slice(i, i + 2);
    const n = grams.get(g) ?? 0;
    if (n > 0) {
      hit++;
      grams.set(g, n - 1);
    }
  }
  return (2 * hit) / (a.length + b.length - 2);
}

export type { RawCommand };
