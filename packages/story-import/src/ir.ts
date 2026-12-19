/**
 * Ink および Yarn Spinner 共通の中間表現（IR）と、それを `.lim` 行列へロワリングする処理。
 *
 * 各フロントエンド（`ink.ts` / `yarn.ts`）はノット／ノード単位で `Node` 列を構築する（本文と式はこの時点で `.lim` 記法に変換済み）。
 * このモジュールでは以下の制御フロー変換を行う:
 * - 選択肢の分岐先および合流後の後続処理を、それぞれ独立したラベル付き基本ブロックに分割する
 *   （`.lim` の `@choice` はラベルへのジャンプのみを取り、`@if` ブロック内にはラベルを配置できないため）
 * - 内部に選択肢やラベルを含む条件分岐を、各分岐ブロックへの条件付きジャンプに展開する
 * - Ink の1回限りの選択肢（`*`）について、ループ等で同じ選択肢へ再到達しうる場合にのみ選択済みフラグ変数を導入して非表示化する
 * - 式中で通過回数が参照されるノット／ノードのラベル直後にカウンタ加算コマンドを挿入する
 * - 自動生成ラベルを持ち単一のジャンプのみからなる中継ブロックを、最終ジャンプ先へ短絡解決して除去する
 */
import { SPEECH_CLOSE, speechLine } from "@liminalia/lang";

/** 要素ごとの変換結果区分（TyranoScript インポータのレポート集計と共通）。 */
export type Outcome = "mapped" | "dropped" | "generic" | "manual";

export interface Issue {
  severity: "error" | "warning" | "info";
  code: string;
  message: string;
  file: string;
  /** 入力元ファイル上の行番号（1始まり）。 */
  line: number;
}

/** ジャンプ先指定。`label` は `.lim` 上のラベル名、`file` は別ファイル遷移時のファイル名、`expr` は動的に遷移先を決定する式。 */
export type Target = { label: string; file?: string } | { expr: string; candidates?: string[] };

export type Node =
  /** 本文1行。`text` は `.lim` 形式のテキスト（リテラル中の `{`、`}`、`\` はエスケープ済み）。 */
  | { k: "text"; speaker: string | null; text: string; line: number }
  /** そのまま出力する `.lim` 行（マッピング変換済みのコマンド行など）。 */
  | { k: "raw"; text: string }
  | { k: "comment"; text: string }
  | { k: "set"; target: string; op: "=" | "+=" | "-=" | "*=" | "/="; value: string }
  | { k: "let"; name: string; value: string }
  | { k: "if"; branches: { cond: string | null; body: Node[] }[] }
  | { k: "choice"; options: ChoiceNode[]; fallback: Target | null; line: number }
  /** 後続の処理に付与するラベル境界（Ink のギャザーラベルなど）。 */
  | { k: "label"; name: string }
  | { k: "jump"; target: Target }
  | { k: "call"; target: Target }
  /** サブルーチン／マクロからの復帰。`value` は `@define` マクロの戻り値式（`renderFlat` 内でのみ使用）。 */
  | { k: "return"; value?: string }
  | { k: "end" };

export interface ChoiceNode {
  /** 選択肢の表示テキスト（`.lim` 本文記法）。 */
  text: string;
  /** 選択肢の表示条件式（`.lim` の式、無条件なら `null`）。 */
  cond: string | null;
  /** 1回限り選択可能な選択肢か（Ink の `*`）。 */
  once: boolean;
  /** 選択後の分岐ブロック先頭に付与する明示ラベル名（Ink の `* (名前)` 等）。 */
  label: string | null;
  body: Node[];
  line: number;
}

/** 1つのノットまたはノードに対応するセクション。`label` が `null` の場合はファイル先頭の無名セクションを表す。 */
export interface Section {
  label: string | null;
  body: Node[];
}

/** 明示的なジャンプや終了コマンドを持たない終端ブロックの末尾に出力するコマンド種別。 */
export type EndMode = "title" | "stop" | "return";

export interface LowerOptions {
  file: string;
  end: EndMode;
  /** 通過回数をカウントするラベルと対応するカウンタ変数名のマップ。 */
  counted: ReadonlyMap<string, string>;
  /** 1回限りの選択肢（`once`）の選択済みフラグ用の一意な変数名を生成する。 */
  onceVariable(label: string): string;
  issue(i: Omit<Issue, "file">): void;
  /** 英語シナリオとして整形するか（`englishStory` の判定結果）。`true` の場合、括弧なしの台詞を `「」` ではなく `""` で囲む。 */
  english?: boolean;
}

type Ref = Target;

type Stmt =
  | { k: "line"; text: string }
  | { k: "if"; branches: { cond: string | null; body: Stmt[] }[] }
  | { k: "choice"; options: { text: string; cond: string | null; once: boolean; target: Ref; line: number }[]; fallback: Ref | null; line: number }
  | { k: "jump"; target: Ref }
  | { k: "call"; target: Ref }
  | { k: "return" }
  | { k: "end" };

interface Block {
  label: string | null;
  /** 元シナリオ由来の明示ラベル（ノット、ノード、ラベル指定）か。短絡除去の対象は自動生成ラベル（`named === false`）のみに限定する。 */
  named: boolean;
  pre: string[];
  stmts: Stmt[];
}

/** ブロック末尾に遷移コマンドを出力せず、`@end` の直後へフォールスルーすることを示すマーカー。 */
const FALL = Symbol("fall");
type Cont = string | null | typeof FALL;

/** `Section` 配列を基本ブロックへ分解・最適化し、`.lim` の行配列に変換する。`used` はファイル内で使用済みのラベル名集合（自動生成ラベルの衝突回避用）。 */
export function lower(sections: readonly Section[], o: LowerOptions, used: Set<string>): string[] {
  const blocks: Block[] = [];
  const counters = new Map<string, number>();
  let hasOnce = false;
  const fresh = (base: string, kind: string): string => {
    const prefix = `${base}-${kind}`;
    for (let n = counters.get(prefix) ?? 1; ; n++) {
      const name = prefix + n;
      if (!used.has(name)) {
        counters.set(prefix, n + 1);
        used.add(name);
        return name;
      }
    }
  };
  const has = (nodes: readonly Node[]): boolean =>
    nodes.some((n) => n.k === "choice" || n.k === "label" || (n.k === "if" && n.branches.some((b) => has(b.body))));

  const begin = (label: string | null, named: boolean): Stmt[] => {
    const stmts: Stmt[] = [];
    blocks.push({ label, named, pre: [], stmts });
    return stmts;
  };

  // 同じ深さで続くラベルや合流先では出力先だけを替える。未処理の本文を
  // 行ごとにコピーせず、再帰は入れ子のブロックだけに使う。
  const compile = (nodes: readonly Node[], cont: Cont, initial: Stmt[], base: string): void => {
    let out = initial;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]!;
      const more = i + 1 < nodes.length;
      switch (n.k) {
        case "text":
          out.push({ k: "line", text: textLine(n.speaker, n.text, o.english === true) });
          break;
        case "raw":
          out.push({ k: "line", text: n.text });
          break;
        case "comment":
          out.push({ k: "line", text: `// ${n.text}` });
          break;
        case "set":
          out.push({ k: "line", text: `@set ${n.target} ${n.op} ${n.value}` });
          break;
        case "let":
          out.push({ k: "line", text: `@let ${n.name} = ${n.value}` });
          break;
        case "call":
          out.push({ k: "call", target: n.target });
          break;
        case "label": {
          if (cont === FALL) throw new Error("条件分岐の中のラベル");
          out.push({ k: "jump", target: { label: n.name } });
          out = begin(n.name, true);
          break;
        }
        case "jump":
        case "return":
        case "end": {
          out.push(n.k === "jump" ? { k: "jump", target: n.target } : { k: n.k });
          // 次のラベルまでの未到達行だけを読み飛ばす。
          let line: number | undefined;
          let dead = false;
          while (++i < nodes.length) {
            const skipped = nodes[i]!;
            if (skipped.k === "label") break;
            if (skipped.k !== "comment") dead = true;
            if ("line" in skipped) line ??= skipped.line;
          }
          if (dead) o.issue({ severity: "info", code: "unreachable", message: "ジャンプや終わりの後ろの行は届かないので書き出しません", line: line ?? 0 });
          const label = nodes[i];
          if (cont === FALL || label?.k !== "label") return;
          out = begin(label.name, true);
          break;
        }
        case "choice": {
          if (cont === FALL) throw new Error("条件分岐の中の選択肢");
          const after = more ? fresh(base, "g") : cont;
          const options = n.options.map((opt) => {
            const label = opt.label ?? fresh(base, "c");
            if (opt.label) used.add(opt.label);
            if (opt.once) hasOnce = true;
            compile(opt.body, after, begin(label, opt.label !== null), base);
            return { text: opt.text, cond: opt.cond, once: opt.once, target: { label } as Ref, line: opt.line };
          });
          out.push({ k: "choice", options, fallback: n.fallback, line: n.line });
          if (!more) return;
          out = begin(after, false);
          break;
        }
        case "if": {
          if (!n.branches.some((b) => has(b.body))) {
            const branches = n.branches.map((b) => {
              const body: Stmt[] = [];
              compile(b.body, FALL, body, base);
              return { cond: b.cond, body };
            });
            out.push({ k: "if", branches });
            break;
          }
          if (cont === FALL) throw new Error("条件分岐の中の条件分岐");
          // 分岐内に選択肢やラベルを含む場合: 各分岐を独立ブロックへ切り出してジャンプさせ、合流先（after）へつなぐ
          const after = more ? fresh(base, "g") : cont;
          const branches = n.branches.map((b) => {
            const label = fresh(base, "b");
            return { cond: b.cond, label, body: b.body };
          });
          out.push({ k: "if", branches: branches.map((b) => ({ cond: b.cond, body: [{ k: "jump", target: { label: b.label } }] })) });
          if (n.branches.at(-1)?.cond !== null) out.push(after === null ? { k: "end" } : { k: "jump", target: { label: after } });
          for (const b of branches) compile(b.body, after, begin(b.label, false), base);
          if (!more) return;
          out = begin(after, false);
          break;
        }
      }
    }
    if (cont === FALL) return;
    out.push(cont === null ? { k: "end" } : { k: "jump", target: { label: cont } });
  };

  for (const s of sections) compile(s.body, null, begin(s.label, s.label !== null), s.label ?? "start");

  // 通過回数カウンタの加算コマンドをブロック先頭に挿入
  for (const b of blocks) {
    const v = b.label === null ? undefined : o.counted.get(b.label);
    if (v) b.pre.push(`@set ${v} += 1`);
  }
  // 1回限りの選択肢（once）: その選択肢を含むブロックへ再到達しうるループ構造の場合のみ選択済みフラグを付与する
  if (hasOnce) {
    const cyclic = cyclicBlocks(blocks);
    const byLabel = new Map(blocks.flatMap((b) => (b.label === null ? [] : [[b.label, b] as const])));
    for (const b of blocks) {
      if (!cyclic.has(b)) continue;
      eachChoice(b.stmts, (c) => {
        for (const opt of c.options) {
          if (!opt.once || !("label" in opt.target)) continue;
          const target = byLabel.get(opt.target.label);
          if (!target) continue;
          const v = o.onceVariable(opt.target.label);
          opt.cond = opt.cond ? `!${v} && (${opt.cond})` : `!${v}`;
          target.pre.unshift(`@set ${v} = true`);
        }
      });
    }
  }
  // 単一のジャンプのみを含む自動生成ラベルの中継ブロックを最終遷移先へ短絡解決する
  const alias = new Map<string, Ref>();
  for (const b of blocks) {
    const only = b.stmts[0];
    if (b.label === null || b.named || b.pre.length > 0 || b.stmts.length !== 1 || !only || only.k !== "jump") continue;
    alias.set(b.label, only.target);
  }
  const resolve = (r: Ref): Ref => {
    let cur = r;
    for (let guard = 0; guard < 100 && "label" in cur && cur.file === undefined && alias.has(cur.label); guard++) cur = alias.get(cur.label)!;
    return cur;
  };
  const kept = blocks.filter((b) => b.label === null || !alias.has(b.label));
  for (const b of kept) mapRefs(b.stmts, resolve);

  // .lim 行列のレンダリング
  const lines: string[] = [];
  const endLine = o.end === "title" ? "@title-screen" : o.end === "stop" ? "@stop" : "@return";
  kept.forEach((b, i) => {
    if (b.label !== null) {
      if (lines.length > 0) lines.push("");
      lines.push(`# ${b.label}`);
    }
    lines.push(...b.pre);
    const stmts = [...b.stmts];
    const last = stmts.at(-1);
    const next = kept[i + 1];
    // 直後のブロックへのジャンプはフォールスルーと同等のため省略する
    if (last?.k === "jump" && "label" in last.target && last.target.file === undefined && next?.label === last.target.label) stmts.pop();
    render(stmts, "", lines, endLine);
  });
  return lines;
}

function eachChoice(stmts: readonly Stmt[], f: (c: Extract<Stmt, { k: "choice" }>) => void): void {
  for (const s of stmts) {
    if (s.k === "choice") f(s);
    else if (s.k === "if") for (const b of s.branches) eachChoice(b.body, f);
  }
}

function mapRefs(stmts: Stmt[], f: (r: Ref) => Ref): void {
  for (const s of stmts) {
    if (s.k === "jump" || s.k === "call") s.target = f(s.target);
    else if (s.k === "choice") {
      for (const o of s.options) o.target = f(o.target);
      if (s.fallback) s.fallback = f(s.fallback);
    } else if (s.k === "if") for (const b of s.branches) mapRefs(b.body, f);
  }
}

function refsOf(stmts: readonly Stmt[], out: Ref[] = []): Ref[] {
  for (const s of stmts) {
    if (s.k === "jump" || s.k === "call") out.push(s.target);
    else if (s.k === "choice") {
      for (const o of s.options) out.push(o.target);
      if (s.fallback) out.push(s.fallback);
    } else if (s.k === "if") for (const b of s.branches) refsOf(b.body, out);
  }
  return out;
}

/** 自身へ再到達可能なブロック（要素数2以上の強連結成分に属するか自己ループを持つブロック）の集合を求める。 */
function cyclicBlocks(blocks: readonly Block[]): Set<Block> {
  const index = new Map(blocks.flatMap((b, i) => (b.label === null ? [] : [[b.label, i] as const])));
  const edges = blocks.map((b) => refsOf(b.stmts).flatMap((r) => ("label" in r && r.file === undefined && index.has(r.label) ? [index.get(r.label)!] : [])));
  const out = new Set<Block>();
  // Tarjan 法の再帰スタックを配列に置き換える。節が一直線に続く長編でも
  // JavaScript のコールスタック上限に依存しない。
  let counter = 0;
  const num = new Int32Array(blocks.length).fill(-1);
  const low = new Int32Array(blocks.length);
  const onStack = new Uint8Array(blocks.length);
  const stack: number[] = [];
  const path: { v: number; edge: number }[] = [];
  function enter(v: number) {
    num[v] = low[v] = counter++;
    stack.push(v);
    onStack[v] = 1;
    path.push({ v, edge: 0 });
  }
  for (let root = 0; root < blocks.length; root++) {
    if (num[root] !== -1) continue;
    enter(root);
    while (path.length) {
      const frame = path.at(-1)!;
      const v = frame.v;
      const w = edges[v]![frame.edge++];
      if (w !== undefined) {
        if (num[w] === -1) enter(w);
        else if (onStack[w]) low[v] = Math.min(low[v]!, num[w]!);
        continue;
      }
      path.pop();
      const parent = path.at(-1);
      if (parent) low[parent.v] = Math.min(low[parent.v]!, low[v]!);
      if (low[v] !== num[v]) continue;
      const cyclic = stack.at(-1) !== v || edges[v]!.includes(v);
      for (;;) {
        const node = stack.pop()!;
        onStack[node] = 0;
        if (cyclic) out.add(blocks[node]!);
        if (node === v) break;
      }
    }
  }
  return out;
}

function refText(r: Ref): string {
  if ("expr" in r) return `(${r.expr})${r.candidates?.length ? ` to=${r.candidates.join(",")}` : ""}`;
  return r.file === undefined ? `#${r.label}` : `${r.file}#${r.label}`;
}

function render(stmts: readonly Stmt[], indent: string, lines: string[], endLine: string): void {
  for (const s of stmts) {
    switch (s.k) {
      case "line":
        lines.push(indent + s.text);
        break;
      case "jump":
        lines.push(`${indent}@jump ${refText(s.target)}`);
        break;
      case "call":
        lines.push(`${indent}@call ${refText(s.target)}`);
        break;
      case "return":
        lines.push(`${indent}@return`);
        break;
      case "end":
        lines.push(indent + endLine);
        break;
      case "if": {
        s.branches.forEach((b, i) => {
          lines.push(`${indent}${i === 0 ? `@if ${b.cond}` : b.cond === null ? "@else" : `@elif ${b.cond}`}`);
          render(b.body, `${indent}  `, lines, endLine);
        });
        lines.push(`${indent}@end`);
        break;
      }
      case "choice": {
        if (s.options.length === 0) {
          if (s.fallback) lines.push(`${indent}@jump ${refText(s.fallback)}`);
          else lines.push(indent + endLine);
          break;
        }
        if (s.fallback) {
          // 表示可能な選択肢が1つもない場合の遷移先（Ink のフォールバック選択肢）
          const avail = s.options.map((o) => o.cond);
          if (avail.every((c) => c !== null)) {
            lines.push(`${indent}@if ${avail.map((c) => `!(${c})`).join(" && ")}`);
            lines.push(`${indent}  @jump ${refText(s.fallback)}`);
            lines.push(`${indent}@end`);
          }
        }
        lines.push(`${indent}@choice`);
        for (const o of s.options) lines.push(`${indent}  - ${o.text} -> ${refText(o.target)}${o.cond ? ` if=(${o.cond})` : ""}`);
        lines.push(`${indent}@end`);
        break;
      }
    }
  }
}

/**
 * `@define` マクロ本体など、ラベル・選択肢・ジャンプを含まないフラットな `Node` 列を `.lim` の行配列に変換する。
 * マクロ内に記述できない要素（選択肢、ラベル、ジャンプ、終端）は `unsupported` に通知したうえでコメントとして出力する。
 */
export function renderFlat(nodes: readonly Node[], indent: string, unsupported: (what: string) => void, english = false): string[] {
  const out: string[] = [];
  for (const n of nodes) {
    switch (n.k) {
      case "text":
        out.push(indent + textLine(n.speaker, n.text, english));
        break;
      case "raw":
        out.push(indent + n.text);
        break;
      case "comment":
        out.push(`${indent}// ${n.text}`);
        break;
      case "set":
        out.push(`${indent}@set ${n.target} ${n.op} ${n.value}`);
        break;
      case "let":
        out.push(`${indent}@let ${n.name} = ${n.value}`);
        break;
      case "return":
        out.push(n.value === undefined ? `${indent}@return` : `${indent}@return (${n.value})`);
        break;
      case "if":
        n.branches.forEach((b, i) => {
          out.push(`${indent}${i === 0 ? `@if ${b.cond}` : b.cond === null ? "@else" : `@elif ${b.cond}`}`);
          out.push(...renderFlat(b.body, `${indent}  `, unsupported, english));
        });
        out.push(`${indent}@end`);
        break;
      default: {
        const what = n.k === "choice" ? "選択肢" : n.k === "label" ? "ラベル" : n.k === "end" ? "終わり" : "ジャンプ";
        unsupported(what);
        out.push(`${indent}// （${what}は関数の中に書けません）`);
      }
    }
  }
  return out;
}

/**
 * 英語シナリオかどうかを判定する（入力ソース群にひらがな・カタカナが1文字も含まれなければ `true`）。
 * 英語シナリオでは括弧なしの台詞を `「」` ではなく英語の引用符で囲み（Ren'Py の `e "..."` や Ink の `Name: ...` が `「...」` にならないようにする）、
 * 1回のインポート単位で表記を統一する。
 */
export function englishStory(...sources: readonly string[]): boolean {
  return !sources.some((t) => /[\u3040-\u30ff]/.test(t));
}

/**
 * 本文1行を `.lim` 形式に整形する。話者指定があれば台詞行、無ければ地の文（行頭の予約記号はエスケープ）として出力する。
 * 台詞が既に括弧や引用符で囲まれていれば維持し（引用符の場合は話者名との間に半角スペースを挿入）、
 * 囲まれていなければ日本語では `「」`、`english=true` では `""`（本文中に `"` を含む場合は `“”`）で囲む。
 */
export function textLine(speaker: string | null, text: string, english = false): string {
  if (speaker !== null) {
    // 行末の {noclick} は閉じ括弧の外側に配置する
    const tail = text.endsWith("{noclick}") ? "{noclick}" : "";
    const body = tail ? text.slice(0, -tail.length) : text;
    const close = SPEECH_CLOSE[body[0] ?? ""];
    if (close && body.endsWith(close) && body.length >= 2) return `${speechLine(speaker, body)}${tail}`;
    if (!english) return `${speaker}「${body}」${tail}`;
    return body.includes('"') ? `${speaker} “${body}”${tail}` : `${speaker} "${body}"${tail}`;
  }
  return /^(@|#|\/\/)/.test(text) ? `\\${text}` : text;
}

/** 本文テキスト中の `{`、`}`、`\` をバックスラッシュでエスケープする。 */
export const escapeText = (text: string): string => text.replace(/[\\{}]/g, (c) => `\\${c}`);

/** 文字列を `.lim` の式内で使えるダブルクォート文字列リテラルにエスケープする。 */
export const quote = (text: string): string => `"${text.replace(/[\\"\n\r]/g, (c) => `\\${c === "\n" || c === "\r" ? "n" : c}`)}"`;
