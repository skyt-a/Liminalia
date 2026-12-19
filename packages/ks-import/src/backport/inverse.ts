import { normalizeBooleanArgs, parseArgs, splitSetOp, type Argument, type Registry } from "@liminalia/lang";
import { convert, type ConvertOptions } from "../convert.ts";
import type { TagMapping } from "../mapping.ts";
import { parseTag } from "../lexer.ts";
import { editTagBody, tagBody, tagName, wrapTag } from "./ks-line.ts";
import { commandKey, literalKey, normalizeLimLine, readLimLines, type LimLine } from "./lim-line.ts";

/**
 * .lim のコマンド行を .ks のタグへ逆変換するモジュール。
 *
 * インポート時の変換処理（組み込み変換、タグマッピング表、プロジェクト別プロファイル）は任意の関数を含むため、代数的に逆算するのではなく、
 * テンプレートとなるタグ（元のタグ、または同じコマンドを生成した近傍のタグ）の属性を段階的に編集してインポート変換に通し、
 * 目標の .lim 行との距離が縮まる編集を探索する（山登り法）。再変換結果が目標の .lim 行と意味的に一致すれば逆変換成功とする。
 * 編集候補の属性名と値は、マッピング表（`mappings` の `params`）、組み込み変換の属性対応表（`BUILTIN_KEYS`）、およびテンプレートタグの既存属性から生成する。
 * 探索だけでは逆変換できないプロジェクト固有の変換については、プロファイルの `backport` ルールで初期テンプレートを供給できる。
 */

/**
 * インポート設定（`TyranoImportProfile`）に定義するカスタム逆変換ルール。
 * インデントを除いた .lim のコマンド行と、元のタグ文字列（変更時のみ、`[…]` の原文）を受け取り、書き戻す .ks タグ文字列を返す（対象外なら null）。
 * 返されたタグはインポート変換に通して検証され、目標行と一致しなければそのタグを初期テンプレートとして属性探索を続行する。
 */
export type BackportRule = (line: string, original: string | null) => string | null;

export interface InverterContext {
  /** 書き戻し対象の .ks ファイルパス（`data/scenario` からの相対パス）。 */
  file: string;
  convertOptions: ConvertOptions;
  registry: Registry;
  mappings: readonly TagMapping[];
  speakers: Iterable<string>;
  /** コマンド名からカスタム逆変換ルールへのマップ。 */
  rules?: Readonly<Record<string, BackportRule>>;
}

/** 組み込み変換（`convert.ts`）における .lim コマンド名と対応する .ks タグ名のマップ。 */
export const BUILTIN_TAGS: Readonly<Record<string, readonly string[]>> = {
  bg: ["bg"],
  chara: ["chara_show", "chara_mod"],
  "chara-hide": ["chara_hide"],
  "chara-hide-all": ["chara_hide_all"],
  clear: ["cm"],
  mask: ["mask"],
  "mask-off": ["mask_off"],
  window: ["tb_show_message_window", "tb_hide_message_window"],
  bgm: ["playbgm"],
  se: ["playse"],
  "stop-bgm": ["stopbgm"],
  "stop-se": ["stopse"],
  wait: ["wait"],
  quake: ["quake"],
  camera: ["camera"],
  "reset-camera": ["reset_camera"],
  "cg-unlock": ["tb_cg"],
  "wait-click": ["p"],
  "text-speed": ["delay"],
  "text-speed-reset": ["resetdelay"],
  stop: ["s"],
  return: ["return"],
  "open-screen": ["showsave", "showload", "showlog", "showmenu"],
  "menu-button": ["showmenubutton", "hidemenubutton"],
  skip: ["skipstart", "skipstop"],
  auto: ["autostart", "autostop"],
  backlog: ["nolog", "endnolog"],
  autosave: ["autosave"],
  autoload: ["autoload"],
  "pause-bgm": ["pausebgm"],
  "resume-bgm": ["resumebgm"],
  "wait-bgm": ["wbgm"],
  "wait-se": ["wse"],
  peek: ["hidemessage"],
};

/** 組み込み変換で特定の .lim パラメータを有効にするために同時指定が必要な .ks 属性（コマンド名 → パラメータ名 → 追加する .ks 属性）。 */
export const BUILTIN_FLAGS: Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, string>>>>>> = {
  bgm: { time: { fadein: "true" } },
  se: { time: { fadein: "true" } },
  "stop-bgm": { time: { fadeout: "true" } },
  "stop-se": { time: { fadeout: "true" } },
};

/** 組み込み変換における .lim パラメータ名から .ks 属性名候補への対応表（ハイフンをアンダースコアに置換するだけでは一致しないもの）。 */
export const BUILTIN_KEYS: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  bg: { image: ["storage"], time: ["time"] },
  chara: { who: ["name"], variant: ["face", "storage", "variant"], at: ["position"], time: ["time"], flip: ["reflect"], x: ["left"], y: ["top"], z: ["zindex"] },
  "chara-hide": { who: ["name"], time: ["time"] },
  "chara-hide-all": { time: ["time"] },
  mask: { time: ["time"], method: ["effect"] },
  "mask-off": { time: ["time"], method: ["effect"] },
  bgm: { file: ["storage"], time: ["time"] },
  se: { file: ["storage"], channel: ["buf"], time: ["time"] },
  "stop-bgm": { time: ["time"] },
  "stop-se": { channel: ["buf"], time: ["time"] },
  wait: { time: ["time"] },
  quake: { horizontal: ["hmax"], vertical: ["vmax"] },
  camera: { ease: ["ease_type"] },
  "reset-camera": { ease: ["ease_type"] },
  "cg-unlock": { image: ["storage"] },
  "text-speed": { "per-char": ["speed"] },
};

type Edits = Record<string, string | null>;
interface Proposal {
  edits: Edits;
  /** タグ名自体の変更先（同じコマンドに変換される別タグへの切り替え）。 */
  rename?: string;
}

export class TagInverter {
  private cache = new Map<string, LimLine[]>();
  private speakers: string[];

  constructor(private ctx: InverterContext) {
    this.speakers = [...ctx.speakers];
  }

  /** 単一の .ks タグ文字列（`[…]` または `@…`）をインポート時と同じ設定で変換し、生成された .lim 行配列を返す。 */
  convertPiece(piece: string): LimLine[] {
    const hit = this.cache.get(piece);
    if (hit) return hit;
    let lines: LimLine[];
    try {
      const text = convert(`${piece}\n`, this.ctx.file, this.ctx.convertOptions).text;
      lines = readLimLines(text, this.speakers).filter((l) => l.kind !== "blank" && l.kind !== "use");
    } catch {
      lines = [{ kind: "comment", text: "変換できないタグ" }];
    }
    this.cache.set(piece, lines);
    return lines;
  }

  /**
   * `target`（目標の .lim 行列、通常は1行）へ変換される .ks タグを探索する。
   * `templates` は初期候補とするテンプレートタグ文字列の配列（先頭ほど優先）。見つからなければ null を返す。
   */
  invert(templates: readonly string[], target: readonly LimLine[], original: string | null = null): string | null {
    const first = target.find((l) => l.kind !== "blank" && l.kind !== "comment" && l.kind !== "choice" && l.kind !== "if");
    const tried = new Set<string>();
    const queue: string[] = [];
    const name = first?.kind === "command" ? first.name : first?.kind === "jump" ? first.name : first?.kind === "set" ? "set" : null;
    const rule = name ? this.ctx.rules?.[name] : undefined;
    if (rule && first) {
      const made = rule(lineText(first), original);
      if (made) queue.push(made);
    }
    queue.push(...templates);
    // テンプレートがない場合は、そのコマンドを生成し得る空属性タグを初期候補にする
    if (name) for (const tag of this.tagsFor(name)) queue.push(`[${tag}]`);
    for (const t of queue) {
      if (tried.has(t)) continue;
      tried.add(t);
      if (tried.size > 8) break;
      const found = this.search(t, target);
      if (found !== null) return found;
    }
    return null;
  }

  /** 指定された .lim コマンドを生成し得る .ks タグ名一覧を返す（マッピング表と組み込み変換の和集合）。 */
  tagsFor(command: string): string[] {
    const fromMappings = this.ctx.mappings.filter((m) => m.command === command && !m.defer).flatMap((m) => m.tags);
    return [...new Set([...fromMappings, ...(BUILTIN_TAGS[command] ?? []), ...(command === "set" ? ["eval"] : [])])];
  }

  private distance(piece: string, target: readonly LimLine[]): number {
    return linesDistance(this.convertPiece(piece), target, this.ctx.registry);
  }

  private search(template: string, target: readonly LimLine[]): string | null {
    let current = template;
    let d = this.distance(current, target);
    for (let round = 0; round < 12 && d > 0; round++) {
      let best: string | null = null;
      let bestD = d;
      for (const p of this.proposals(current, target)) {
        const cand = applyProposal(current, p);
        if (cand === current) continue;
        const dc = this.distance(cand, target);
        if (dc < bestD) {
          best = cand;
          bestD = dc;
        }
      }
      // 1属性ずつの変更では距離が縮まらない場合（2つの属性を同時に変更して初めて値が出力されるケースなど）は、2件の組み合わせを試す
      if (best === null) {
        const props = this.proposals(current, target).slice(0, 80);
        for (let i = 0; i < props.length && bestD > 0; i++) {
          for (let j = i + 1; j < props.length; j++) {
            const a = props[i]!;
            const b = props[j]!;
            if (Object.keys(a.edits).some((k) => k in b.edits) || (a.rename && b.rename)) continue;
            const cand = applyProposal(applyProposal(current, a), b);
            if (cand === current) continue;
            const dc = this.distance(cand, target);
            if (dc < bestD) {
              best = cand;
              bestD = dc;
            }
          }
        }
      }
      if (best === null) break;
      current = best;
      d = bestD;
    }
    return d === 0 ? current : null;
  }

  /** 現在のタグの変換結果と目標の .lim 行との差分から、試すべき属性編集候補を生成する。 */
  private proposals(piece: string, target: readonly LimLine[]): Proposal[] {
    const body = tagBody(piece);
    const tag = tagName(body);
    const pm = parseTag(body, 0).pm;
    const out = this.convertPiece(piece);
    const props: Proposal[] = [];
    const add = (edits: Edits, rename?: string) => props.push(rename ? { edits, rename } : { edits });
    const templateKeys = Object.keys(pm).filter((k) => k !== "cond");
    const frame = (l: LimLine) => l.kind === "if" || l.kind === "end" || l.kind === "choice" || l.kind === "blank" || l.kind === "comment";
    const targetBody = target.filter((l) => !frame(l));
    const outBody = out.filter((l) => !frame(l));

    // 条件付き実行（cond 属性は変換時に前後の @if 〜 @end ブロックになる）
    const wrap = target[0]?.kind === "if" ? target[0] : null;
    if (wrap?.kind === "if") add({ cond: jsExpression(wrap.expr) });
    else if (out[0]?.kind === "if") add({ cond: null });

    // 生成されるコマンド名が異なる場合は、目標コマンドに対応する別のタグ名への変更候補を追加する
    const t0 = targetBody[0];
    const o0 = outBody[0];
    const commandName = (l: LimLine | undefined) => (l?.kind === "command" ? l.name : l?.kind === "jump" ? l.name : l?.kind === "set" ? "set" : l?.kind ?? "");
    if (t0 && commandName(t0) !== commandName(o0)) {
      for (const other of this.tagsFor(commandName(t0))) if (other !== tag) add({}, other);
    }

    if (t0?.kind === "set") {
      const sets = targetBody.filter((l): l is Extract<LimLine, { kind: "set" }> => l.kind === "set");
      const js = sets.map((s) => jsAssignment(s.rest)).filter((s): s is string => s !== null);
      if (js.length === sets.length) {
        // TyranoBuilder の [tb_eval] はエディタ表示用の属性（name, val）も式と一致させておく（優先候補として先に追加）
        const simple = sets.length === 1 ? /^f\.([\p{L}\p{N}_$]+)=(?:'((?:[^'\\]|\\.)*)'|(-?\d+(?:\.\d+)?|true|false))$/u.exec(js[0]!) : null;
        if (simple && pm.name !== undefined && pm.val !== undefined) {
          const val = simple[2] ?? simple[3]!;
          // val はエディタ用の非クォート値。バックスラッシュを含む値は .ks 属性内で閉じ引用符を壊すため書けない。
          // 書けない場合は exp と食い違う古い val が残らないよう削除（null）する
          add({ exp: js[0]!, name: simple[1]!, val: val.includes("\\") ? null : val });
        } else if (sets.length === 1 && pm.name !== undefined && pm.val !== undefined) {
          // リテラル欄に収まらない代入式（ダブルクォート文字列や String.fromCodePoint など）でも、古い name / val が残らないよう更新する
          const name = /^f\.([\p{L}\p{N}_$]+)=/u.exec(js[0]!)?.[1];
          if (name !== undefined) add({ exp: js[0]!, name, val: null });
        }
        add({ exp: js.join(";") });
      }
    }
    if (t0?.kind === "jump") for (const edits of targetEdits(t0.target, pm, this.ctx.file)) add(edits);
    if (t0?.kind === "option") {
      const plain = optionText(t0);
      if (plain !== null) for (const key of ["text", "hint"]) if (key in pm || key === "text") add({ [key]: plain });
      for (const edits of targetEdits(t0.target, pm, this.ctx.file)) add(edits);
      const o = o0?.kind === "option" ? o0 : null;
      // 選択肢の表示条件（if=）はタグの cond 属性に対応する
      const cond = optionCond(t0);
      if (cond !== undefined) add({ cond });
      else if (o && optionCond(o) !== undefined) add({ cond: null });
      const optionKeys: Record<string, string[]> = { image: ["graphic"], hover: ["enterimg"], x: ["x"], y: ["y"], width: ["width"], height: ["height"] };
      const look = (args: readonly Argument[]) => args.filter((a) => a.key !== "if");
      this.argProposals(add, look(t0.args), look(o?.args ?? []), undefined, (k) => optionKeys[k] ?? [k], templateKeys);
    }
    if (t0?.kind === "command") {
      const spec = this.ctx.registry.get(t0.name);
      const mapping = this.ctx.mappings.findLast((m) => m.command === t0.name && m.tags.includes(tag));
      const keysFor = (limKey: string) => {
        const mapped = mapping?.params?.[limKey];
        return [...(mapped ? [mapped] : []), ...(BUILTIN_KEYS[t0.name]?.[limKey] ?? []), limKey.replace(/-/g, "_")];
      };
      const o = o0?.kind === "command" && o0.name === t0.name ? o0 : null;
      const targetArgs = spec ? normalizeBooleanArgs(spec, t0.args) : t0.args;
      const originalArgs = spec ? normalizeBooleanArgs(spec, o?.args ?? []) : (o?.args ?? []);
      this.argProposals(add, targetArgs, originalArgs, spec?.positional, keysFor, templateKeys, spec ? (k) => spec.params[k]?.default : undefined);
      for (const [limKey, flags] of Object.entries(BUILTIN_FLAGS[t0.name] ?? {})) {
        const given = targetArgs.some((a) => a.key === limKey);
        for (const [k, v] of Object.entries(flags)) add({ [k]: given ? v : null });
      }
    }
    return props;
  }

  private argProposals(
    add: (edits: Edits) => void,
    target: readonly Argument[],
    out: readonly Argument[],
    positionalNames: readonly string[] | undefined,
    keysFor: (limKey: string) => string[],
    templateKeys: readonly string[],
    defaultOf?: (limKey: string) => string | undefined,
  ): void {
    const tPos = target.filter((a) => a.key === null);
    const oPos = out.filter((a) => a.key === null);
    const keyOf = (i: number) => positionalNames?.[i];
    const candidates = (limKey: string | undefined) => [...new Set([...(limKey ? keysFor(limKey) : []), ...templateKeys])];
    for (let i = 0; i < Math.max(tPos.length, oPos.length); i++) {
      const t = tPos[i];
      const o = oPos[i];
      if (t && o && literalKey(t.value) === literalKey(o.value)) continue;
      for (const key of candidates(keyOf(i))) {
        if (t) for (const v of ksValues(printValue(t))) add({ [key]: v });
        else {
          add({ [key]: null });
          add({ [key]: "" });
        }
      }
    }
    const tNamed = new Map(target.filter((a) => a.key !== null).map((a) => [a.key!, a]));
    const oNamed = new Map(out.filter((a) => a.key !== null).map((a) => [a.key!, a]));
    for (const key of new Set([...tNamed.keys(), ...oNamed.keys()])) {
      const t = tNamed.get(key);
      const o = oNamed.get(key);
      if (t && o && literalKey(t.value) === literalKey(o.value)) continue;
      for (const ks of candidates(key)) {
        if (t) {
          for (const v of ksValues(printValue(t))) add({ [ks]: v });
        } else {
          add({ [ks]: null });
          const def = defaultOf?.(key);
          if (def !== undefined) for (const v of ksValues(def)) add({ [ks]: v });
          add({ [ks]: "" });
        }
      }
    }
  }
}

function printValue(a: Argument): string {
  const v = a.value;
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

function applyProposal(piece: string, p: Proposal): string {
  const at = piece.trim().startsWith("@");
  let body = tagBody(piece);
  if (p.rename) body = body.replace(/^(\s*)\S+/, `$1${p.rename}`);
  return wrapTag(editTagBody(body, p.edits), at);
}

/** .lim のリテラルまたは式文字列から、対応する .ks 属性値の候補一覧を生成する。 */
export function ksValues(text: string): string[] {
  const out: string[] = [];
  if (text.startsWith("(") && text.endsWith(")")) {
    out.push(`&${jsExpression(text.slice(1, -1))}`);
    return out;
  }
  const lit = parseArgs(text, 1).args[0]?.value;
  if (lit?.kind === "string") out.push(lit.value);
  if (lit?.kind === "duration") out.push(String(lit.ms));
  if (lit?.kind === "color") out.push(`0x${lit.value.slice(1)}`, lit.value);
  const layer = /^fg(\d+)$/.exec(text);
  if (layer) out.push(layer[1]!);
  out.push(text);
  return [...new Set(out)];
}

/** .lim のジャンプ先指定（`ファイル#ラベル`）を .ks の `storage` / `target` 属性へ変換する編集候補を返す（`.ks` 拡張子の有無は既存属性に合わせる）。 */
export function targetEdits(target: string, pm: Record<string, string>, file: string): Edits[] {
  const m = /^([^#]*)(?:#(.*))?$/.exec(target.trim());
  if (!m) return [];
  const f = m[1]!;
  const label = m[2];
  const withKs = pm.storage === undefined || pm.storage === "" || pm.storage.endsWith(".ks");
  // テンプレートタグに元々存在する属性は空文字になっても削除せず残す（TyranoBuilder は空の storage / target も常に出力するため）
  const storage = f === "" ? (pm.storage !== undefined ? "" : null) : withKs ? `${f}.ks` : f;
  const t = label === undefined ? (pm.target !== undefined ? "" : null) : `*${label}`;
  const self = file.replace(/\.ks$/, "");
  const out: Edits[] = [{ storage, target: t }];
  if (f === self && !pm.storage) out.push({ storage: null, target: t });
  return out;
}

/** 選択肢行の表示条件パラメータ `if=(式)` を .ks の `cond` 属性用の JS 式に変換する（条件がなければ undefined）。 */
export function optionCond(line: Extract<LimLine, { kind: "option" }>): string | undefined {
  const cond = line.args.find((a) => a.key === "if");
  if (!cond) return undefined;
  return cond.value.kind === "expr" ? jsExpression(cond.value.source) : printValue(cond);
}

/** 選択肢ラベルのプレーンテキストを返す（ルビやインラインコマンドを含む場合は .ks の text 属性に戻せないため null）。 */
function optionText(line: Extract<LimLine, { kind: "option" }>): string | null {
  if (!line.content.every((n) => n.kind === "text")) return null;
  return line.content.map((n) => (n.kind === "text" ? n.text : "")).join("");
}

const ROOTS: Record<string, string> = { game: "f", system: "sf", temp: "tf" };

/**
 * .lim の式を TyranoScript の JS 式へ逆変換する（`convertJsExpression` の逆処理）。
 * 変数スコープ `game` / `system` / `temp` を `f` / `sf` / `tf` に戻し、文字列リテラルは原則シングルクォート `'…'` にする（.ks の属性値が `"…"` で囲まれるため）。
 */
export function jsExpression(expr: string): string {
  let out = "";
  let i = 0;
  while (i < expr.length) {
    const c = expr[i]!;
    if (c === '"') {
      let value = "";
      let j = i + 1;
      for (; j < expr.length && expr[j] !== '"'; j++) {
        if (expr[j] === "\\") {
          const e = expr[j + 1] ?? "";
          value += e === "n" ? "\n" : e; // .lim 文字列のエスケープ仕様（\n は改行、その他は直後の文字そのもの）に従ってデコードする
          j++;
        } else value += expr[j];
      }
      // クォートや角括弧（' " ` [ ]）と要エスケープ文字（' " \ 改行）を同時に含む文字列は String.fromCodePoint(...) で表現する。
      // タグ外側の字句解析（lex）はバックスラッシュエスケープを解釈せずクォートの開閉だけを数えるため、"…" 内の ' や ] でタグ境界が壊れたり、
      // 内部の \" でダブルクォート数がずれて文字列が閉じなくなったりする。fromCodePoint ならクォートも \ も含まないため安全にパースできる。
      if (/['"`\[\]]/.test(value) && /[\\'"\n]/.test(value)) {
        const call = `String.fromCodePoint(${[...value].map((ch) => ch.codePointAt(0)).join(",")})`;
        // オブジェクトリテラルのキー位置（`{ 'x': 1 }` や `, 'x': 1`）では関数呼び出しを直接置けないため算出プロパティ名 `[…]` で囲む
        const prev = out.trimEnd().at(-1);
        const isKey = (prev === "{" || prev === ",") && /^\s*:/.test(expr.slice(j + 1));
        out += isKey ? `[${call}]` : call;
      } else if (/[\\'"\n]/.test(value)) {
        // エスケープが必要な文字を含む場合は `"…"` 形式にする（`'…'` 形式だと `\'` が .ks 属性パーサのエスケープ処理と干渉して属性を閉じられなくなるため）
        const js = value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
        out += `"${js}"`;
      } else out += `'${value}'`;
      i = j + 1;
      continue;
    }
    const id = /^[A-Za-z_$][\w$]*/.exec(expr.slice(i))?.[0];
    if (id) {
      const prev = out.trimEnd().at(-1);
      out += ROOTS[id] !== undefined && prev !== "." && expr[i + id.length] === "." ? ROOTS[id] : id;
      i += id.length;
      continue;
    }
    out += c;
    i++;
  }
  return attrEscape(out.trim());
}

/**
 * 文字列を .ks タグのダブルクォート属性値（`key="…"` の中身）に埋め込める形式へエスケープする。
 * TyranoScript のタグパーサは `\` の位置から次の `"` までをエスケープ区間としてそのまま読み取る（`"` を読んだ時点でエスケープ解除）ため、
 * `\` を `\\`、`"` を `\"` に変換すれば意図通りに復元される。ただし末尾が未解除のエスケープ状態（末尾が `\`、または `"` を含まない `'…'` 内の `\`）で終わると
 * 属性の閉じ `"` まで値に吸収されてしまうため、jsExpression 側でエスケープを含む文字列は `"…"` 形式にしている。
 */
export function attrEscape(v: string): string {
  let t = "";
  let escaped = false;
  for (const c of v) {
    if (escaped) {
      t += c;
      if (c === '"') escaped = false;
    } else if (c === "\\") {
      t += "\\\\";
      escaped = true;
    } else if (c === '"') {
      t += '\\"';
    } else {
      t += c;
    }
  }
  return t;
}

/** `@set` のパラメータ文字列（例: `game.x = "a"`）を TyranoScript の JS 代入式（例: `f.x='a'`）へ変換する。 */
export function jsAssignment(rest: string): string | null {
  const s = splitSetOp(rest);
  if (!s) return null;
  return `${jsExpression(s.target)}${s.op}${jsExpression(s.value)}`;
}

/** `LimLine` をインデントなしの .lim 行文字列へ整形する。 */
export function lineText(l: LimLine): string {
  switch (l.kind) {
    case "command":
      return `@${l.name}${l.rest ? ` ${l.rest}` : ""}`;
    case "set":
      return `@set ${l.rest}`;
    case "jump":
      return `@${l.name} ${l.target}`;
    default:
      return "";
  }
}

/** 2つの `LimLine` 列の意味的な距離を返す（完全に同等なら 0）。 */
export function linesDistance(a: readonly LimLine[], b: readonly LimLine[], registry?: Registry): number {
  let d = Math.abs(a.length - b.length) * 100;
  for (let i = 0; i < Math.min(a.length, b.length); i++) d += lineDistance(a[i]!, b[i]!, registry);
  return d;
}

function lineDistance(a: LimLine, b: LimLine, registry?: Registry): number {
  if (a.kind === "command" && b.kind === "command") {
    if (a.name !== b.name) return 20;
    return argsDistance(commandKey(a.name, a.args, registry), commandKey(b.name, b.args, registry));
  }
  if (a.kind === "option" && b.kind === "option") {
    return (
      (normalizeLimLine({ ...a, target: "", args: [] }) === normalizeLimLine({ ...b, target: "", args: [] }) ? 0 : 1) +
      (a.target === b.target ? 0 : 1) +
      argsDistance(commandKey("", a.args), commandKey("", b.args))
    );
  }
  const na = normalizeLimLine(a, registry);
  const nb = normalizeLimLine(b, registry);
  if (na === nb) return 0;
  return a.kind === b.kind ? 5 : 20;
}

function argsDistance(a: ReturnType<typeof commandKey>, b: ReturnType<typeof commandKey>): number {
  let d = Math.abs(a.positional.length - b.positional.length);
  for (let i = 0; i < Math.min(a.positional.length, b.positional.length); i++) if (a.positional[i] !== b.positional[i]) d++;
  for (const key of new Set([...a.named.keys(), ...b.named.keys()])) if (a.named.get(key) !== b.named.get(key)) d++;
  return d;
}
