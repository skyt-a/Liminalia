import {
  applyCommandDefaults,
  cgMatcher,
  cgShown,
  normalizeBooleanArgs,
  parse,
  parseArgs,
  parseLiteral,
  printInline,
  printLiteral,
  redundantCgUnlocks,
  unlockOf,
  type Argument,
  type CgMatcher,
  type CommandDefaults,
  type CommandSpec,
  type ExtraConfig,
  type Inline,
  type ParamType,
  type Registry,
  type Statement,
} from "@liminalia/lang";
import type { BackportRule } from "./inverse.ts";
import { readLimLines } from "./lim-line.ts";

/**
 * 書き戻しの前処理として、.lim を TyranoScript と同じセマンティクスになる形へ正規化・展開する（元行番号の対応付き）。
 * TyranoScript 側に存在しない Liminalia 固有の暗黙仕様や複合コマンドを、明示的なコマンド行として展開する。
 *
 * - コマンドの既定値（`liminalia.json` の `commandDefaults`）: 省略されたパラメータを明示的に補完する（現在の .lim のみ適用。
 *   ベースの .lim はインポート時の標準既定値のまま扱うため、既定値変更分が差分として検出され .ks に反映される）
 * - 単独表示の `@chara`（`solo=true`）: `@chara-hide-all` と `solo` を外した `@chara` の2行に展開する
 * - シーン転換（`@scene-change`）: TyranoScript に単一タグがないため、同等の `@mask`、`@chara-hide-all`、`@bg`、`@mask-off`
 *   （背景省略時は `@bg` の代わりに暗転維持時間の `@wait`）へ展開する。暗転維持時間（`hold`）はマスク中の `@bg` のフェード時間として表現する
 * - CG 表示に伴う解放: `@bg` 等で登録済み CG を表示すると Liminalia は自動解放するが TyranoScript の `[bg]` は解放しないため、
 *   直後に `@cg-unlock` がなければ補完する（ベースと現在の双方に適用し、`[tb_cg]` に対応する）。
 *   対象は `liminalia.json` の `extra.cg` に明示登録された画像のみ（`extra.cgAuto` の自動収集分は TyranoBuilder 側の CG 登録に存在しないため除外）
 */
export interface LowerOptions {
  registry: Registry;
  speakers: Iterable<string>;
  /** プロジェクトのおまけ設定（`liminalia.json` の `extra`）。`extra.cg` が未設定なら `@cg-unlock` の補完は行わない。 */
  extra?: ExtraConfig | undefined;
  /** プロジェクトのコマンド既定値（`liminalia.json` の `commandDefaults`）。 */
  commandDefaults?: CommandDefaults | undefined;
  /** `@define` マクロの仕様マップ（`@liminalia/lang` の `projectMacros`）。マクロ呼び出しに対しても既定値を展開する。 */
  macros?: ReadonlyMap<string, CommandSpec> | undefined;
  /** コマンド既定値を展開するかどうか（現在の .lim にのみ有効化する）。 */
  defaults?: boolean;
  /** CG 画像表示時の暗黙解放を `@cg-unlock` 行として補完するかどうか。 */
  cgUnlocks?: boolean;
}

export interface Lowered {
  text: string;
  /** 展開後の各行（インデックス = 行番号 - 1）に対応する元の行番号（1始まり）。補完で追加された行は生成元の行番号を指す。 */
  origin: number[];
  /** 展開後の各行が補完によって新規追加された行かどうか。 */
  added: boolean[];
}

/** 文字列値を .lim のリテラル表記に整形する（空白や `"` を含む場合や他型と誤認される値は `"…"` で囲む）。 */
export function printValue(value: string): string {
  const plain = parseLiteral(value);
  return plain.kind === "string" && value !== "" && !/[\s"\\]/.test(value) && !value.startsWith("(") ? value : JSON.stringify(value);
}

/** パラメータ既定値を .lim の表記に整形する。文字列系型は他型に誤認されないようクォートし、それ以外は空白や `"` を含む場合のみクォートする。 */
function printDefault(value: string, type: ParamType): string {
  const text = ["string", "asset", "cast", "appearance", "variant", "position", "enum", "target", "variable"].includes(type.kind);
  return text ? printValue(value) : /[\s"]/.test(value) ? JSON.stringify(value) : value;
}

export function lowerLim(text: string, file: string, o: LowerOptions): Lowered {
  let doc: Lowered = { text, origin: text.split("\n").map((_, i) => i + 1), added: text.split("\n").map(() => false) };
  if (o.defaults && o.commandDefaults) doc = withDefaults(doc, o.registry, o.speakers, o.commandDefaults, o.macros);
  doc = expandScenes(doc, o.registry, o.speakers);
  doc = expandLines(doc, o.speakers, "chara", (args) => expandSolo(args, o.registry));
  const match = o.cgUnlocks ? cgMatcher({ cg: o.extra?.cg ?? [] }) : null;
  if (match) {
    const script = parse(doc.text, file, { speakers: o.speakers });
    doc = insertAfter(doc, implicitUnlocks(script.body, match, o.registry));
    doc = inlineUnlocks(doc, match, o.registry);
  }
  return doc;
}

/**
 * 本文内のインラインコマンド（`{@bg …}` など）で登録済み CG を表示しており、同一行内に同じ画像の `{@cg-unlock …}` がない場合、
 * その直後に `{@cg-unlock …}` を補う（行数は変えない。ベースと現在の双方に同じ規則で補うため、冗長な `{@cg-unlock}` を削除しても .ks の `[tb_cg]` は維持される）。
 */
function inlineUnlocks(doc: Lowered, match: CgMatcher, registry: Registry): Lowered {
  const rows = doc.text.split("\n").map((row) => {
    const head = row.trimStart();
    if (head === "" || head.startsWith("@") || head.startsWith("#") || head.startsWith("//") || !row.includes("{@")) return row;
    let next = row;
    for (const m of row.matchAll(/\{@([\w-]+)([^{}]*)\}/g)) {
      if (m[1] === "cg-unlock") continue;
      for (const shown of cgShown(registry.get(m[1]!), parseArgs(m[2]!.trim(), 1).args).shown) {
        if (!match(shown.folder, shown.image)) continue;
        const image = printValue(shown.image);
        if (next.includes(`{@cg-unlock ${image}`)) continue;
        next = next.replace(m[0], `${m[0]}{@cg-unlock ${image}${shown.folder === "backgrounds" ? "" : ` folder=${shown.folder}`}}`);
      }
    }
    return next;
  });
  return { ...doc, text: rows.join("\n") };
}

/** 指定された行番号の直後に新しい行を挿入する（インデントは基準行に合わせる）。 */
function insertAfter(doc: Lowered, after: ReadonlyMap<number, readonly string[]>): Lowered {
  if (after.size === 0) return doc;
  const out: Lowered = { text: "", origin: [], added: [] };
  const rows: string[] = [];
  doc.text.split("\n").forEach((row, i) => {
    rows.push(row);
    out.origin.push(doc.origin[i]!);
    out.added.push(doc.added[i]!);
    const extra = after.get(i + 1);
    if (!extra) return;
    const indent = /^[ \t]*/.exec(row)![0];
    for (const line of extra) {
      rows.push(`${indent}${line}`);
      out.origin.push(doc.origin[i]!);
      out.added.push(true);
    }
  });
  out.text = rows.join("\n");
  return out;
}

/** 未指定のパラメータ名一覧を返す（名前なしのパラメータで渡された分も指定済みとして扱う）。 */
function missing(args: readonly Argument[], positional: readonly string[], names: readonly string[]): string[] {
  const given = new Set<string>();
  let pos = 0;
  for (const a of args) {
    const key = a.key ?? positional[pos++];
    if (key) given.add(key);
  }
  return names.filter((n) => !given.has(n));
}

/** コマンド行および本文内のインラインコマンドに対し、プロジェクトの `commandDefaults` で設定された既定値を補完する（行数は不変）。 */
function withDefaults(doc: Lowered, registry: Registry, speakers: Iterable<string>, defaults: CommandDefaults, macros?: ReadonlyMap<string, CommandSpec>): Lowered {
  const specOf = (name: string) => registry.get(name) ?? macros?.get(name);
  /** コマンドごとに `commandDefaults` で上書きされたパラメータ一覧（パラメータ名と .lim 表記値のペア）をキャッシュするマップ。 */
  const own = new Map<string, [string, string][]>();
  const ownOf = (name: string): [string, string][] => {
    let hit = own.get(name);
    if (hit) return hit;
    const spec = specOf(name);
    const applied = spec ? applyCommandDefaults(spec, defaults) : null;
    hit = applied ? Object.entries(applied.params).flatMap(([n, p]) => (p.projectDefault && p.default !== undefined ? [[n, p.default] as [string, string]] : [])) : [];
    own.set(name, hit);
    return hit;
  };
  /** 指定コマンドの呼び出しに対して補完すべきパラメータ（名前と .lim 表記値のペア）を返す。 */
  const extra = (name: string, args: readonly Argument[]): [string, string][] => {
    const values = ownOf(name);
    if (values.length === 0) return [];
    const spec = specOf(name)!;
    const normalized = normalizeBooleanArgs(spec, args);
    const lacking = new Set(missing(normalized, spec.positional, values.map(([n]) => n)));
    return values.flatMap(([n, v]) => {
      if (!lacking.has(n) || (name === "scene-change" && n === "hide-at" && args.some((a) => a.key === "hide-chara-at"))) return [];
      // @layer-text overwrite=true 時の x など、省略時と明示指定時で挙動が変わる条件付きパラメータは補完しない
      const param = spec.params[n]!;
      const sig = param.significantIf;
      if (sig !== undefined) {
        const value = normalized.find((a) => a.key === sig)?.value;
        const fallback = values.find(([key]) => key === sig)?.[1] ?? spec.params[sig]?.default;
        if (value ? value.kind !== "bool" || value.value : fallback === "true") return [];
      }
      return [[n, printDefault(v, param.type)]];
    });
  };
  const rows = doc.text.split("\n");
  const lines = readLimLines(doc.text, speakers);
  lines.forEach((line, i) => {
    if (line.kind === "command") {
      const add = extra(line.name, line.args);
      if (add.length > 0) rows[i] = `${rows[i]!.replace(/[ \t]+$/, "")}${add.map(([n, v]) => ` ${n}=${v}`).join("")}`;
      return;
    }
    if (line.kind !== "text") return;
    let changed = false;
    const visit = (nodes: Inline[]) => {
      for (const n of nodes) {
        if (n.kind === "command") {
          const add = extra(n.name, n.args);
          if (add.length > 0) {
            n.args = [...n.args, ...add.map(([key, v]): Argument => ({ key, value: parseArgs(v, 1).args[0]!.value, column: 0 }))];
            changed = true;
          }
        } else if ("children" in n) visit(n.children);
      }
    };
    visit(line.content);
    if (changed) rows[i] = `${/^[ \t]*/.exec(rows[i]!)![0]}${line.speaker}${printInline(line.content)}`;
  });
  return { text: rows.join("\n"), origin: doc.origin, added: doc.added };
}

/** パラメータ配列を名前引きの Map に変換する（名前なしのパラメータも仕様の positional 定義に従って名前を割り当てる）。 */
function named(args: readonly Argument[], positional: readonly string[]): Map<string, Argument> {
  const out = new Map<string, Argument>();
  let pos = 0;
  for (const a of args) {
    const key = a.key ?? positional[pos++];
    if (key) out.set(key, a);
  }
  return out;
}

/**
 * `@scene-change` を同等の挙動を持つ基本コマンド列へ展開する（未指定パラメータは `@scene-change` 仕様の標準既定値を使用。プロジェクト既定値は前段で補完済み）。
 * 展開後のコマンド名とパラメータ文字列の配列を返す。
 */
export function expandScene(args: readonly Argument[], registry: Registry): { name: string; args: string }[] | null {
  const spec = registry.get("scene-change");
  const given = named(spec ? normalizeBooleanArgs(spec, args) : args, spec?.positional ?? ["image"]);
  /** パラメータの文字列表記を返す（未指定ならコマンド仕様の標準既定値）。 */
  const text = (name: string): string | null => {
    const a = given.get(name);
    if (a) return printLiteral(a.value);
    return spec?.params[name]?.default ?? null;
  };
  const isZero = (v: string | null) => v === null || /^0+(\.0+)?(ms|s)$/.test(v);
  const time = text("time") ?? "1s";
  const out = text("fade-out") ?? time;
  const into = text("fade-in") ?? time;
  const hold = text("hold");
  const color = text("color");
  const image = given.get("image");
  const hideChara = text("hide-chara") ?? "true";
  const hideWindow = text("hide-window") ?? "true";
  const windowAt = text("hide-window-at") ?? "start";
  if ((hideChara !== "true" && hideChara !== "false") || (hideWindow !== "true" && hideWindow !== "false")) return null;
  if (hideWindow === "true" && windowAt !== "covered" && given.has("hide-window-at")) return null;
  const hideAt = text("hide-at") ?? text("hide-chara-at") ?? "covered";
  if (hideAt !== "start" && hideAt !== "covered") return null;
  const hideWho = text("hide-who");
  const hideFade = text("hide-fade");
  const hide = { name: hideWho === null ? "chara-hide-all" : "chara-hide", args: `${hideWho ?? ""}${isZero(hideFade) ? "" : ` time=${hideFade}`}`.trim() };
  const lines: { name: string; args: string }[] = [];
  if (hideChara === "true" && hideAt === "start") lines.push(hide);
  lines.push({ name: "mask", args: `time=${out}${color && color.toLowerCase() !== "#000000" && color.toLowerCase() !== "#000" ? ` color=${color}` : ""}` });
  // 暗転後の BGM 切り替え（bgm 指定時は再生、stop-bgm=true 時は停止）
  const bgm = given.get("bgm");
  const bgmFade = text("bgm-fade");
  const withFade = isZero(bgmFade) ? "" : ` time=${bgmFade}`;
  const bgmVolume = text("bgm-volume");
  const withVolume = bgmVolume === null || bgmVolume === "100" ? "" : ` volume=${bgmVolume}`;
  if (bgm) lines.push({ name: "bgm", args: `${printLiteral(bgm.value)}${withVolume}${withFade}` });
  else if (text("stop-bgm") === "true") lines.push({ name: "stop-bgm", args: withFade.trim() });
  if (hideChara === "true" && hideAt === "covered") lines.push(hide);
  if (image) lines.push({ name: "bg", args: `${printLiteral(image.value)}${isZero(hold) ? "" : ` time=${hold}`}` });
  else if (!isZero(hold)) lines.push({ name: "wait", args: hold! });
  lines.push({ name: "mask-off", args: `time=${into}` });
  return lines;
}

/**
 * `solo=true` の `@chara` を、`@chara-hide-all` と `solo` を除いた `@chara` の2コマンドに展開する（TyranoScript でも他の立ち絵を消してから表示するため）。
 * .ks 側では対象キャラクター自身も一旦非表示になってから再表示される。`solo` が未指定または false の場合は null を返す。
 */
export function expandSolo(args: readonly Argument[], registry: Registry): { name: string; args: string }[] | null {
  const spec = registry.get("chara");
  const resolved = spec ? normalizeBooleanArgs(spec, args) : args;
  const solo = resolved.find((a) => a.key === "solo");
  const clear = resolved.find((a) => a.key === "clear");
  if (!clear && (!solo || solo.value.kind !== "bool" || !solo.value.value)) return null;
  const rest = resolved.filter((a) => a !== solo && a !== clear);
  const time = named(rest, spec?.positional ?? ["who", "variant"]).get("time");
  return [
    { name: "chara-hide-all", args: clear ? `time=${printLiteral(clear.value)}` : time ? `time=${printLiteral(time.value)}` : "" },
    { name: "chara", args: rest.map((a) => `${a.key === null ? "" : `${a.key}=`}${printLiteral(a.value)}`).join(" ") },
  ];
}

/** `@scene-change` 行（および本文内のインライン `@scene-change`）を基本コマンド列へ展開する。展開後の各行の `origin` は元の行番号を引き継ぐ。 */
function expandScenes(doc: Lowered, registry: Registry, speakers: Iterable<string>): Lowered {
  return expandLines(doc, speakers, "scene-change", (args) => expandScene(args, registry));
}

/** 指定コマンド `name` の行（およびインラインコマンド）を `expand` の結果で展開する（null なら維持）。展開後の行は元の行番号を引き継ぐ。 */
function expandLines(doc: Lowered, speakers: Iterable<string>, name: string, expand: (args: readonly Argument[]) => { name: string; args: string }[] | null): Lowered {
  if (!new RegExp(`@${name}\\b`).test(doc.text)) return doc;
  const rows = doc.text.split("\n");
  const lines = readLimLines(doc.text, speakers);
  const out: Lowered = { text: "", origin: [], added: [] };
  const result: string[] = [];
  rows.forEach((row, i) => {
    const line = lines[i];
    const push = (text: string) => {
      result.push(text);
      out.origin.push(doc.origin[i]!);
      out.added.push(doc.added[i]!);
    };
    const indent = /^[ \t]*/.exec(row)![0];
    const expanded = line?.kind === "command" && line.name === name ? expand(line.args) : null;
    if (expanded) {
      // 行末の if=(式) ガードは展開後のすべてのコマンド行に付与する（.ks では各タグの cond= になる）
      const cond = line?.kind === "command" && line.cond !== undefined ? ` if=(${line.cond})` : "";
      for (const c of expanded) push(`${indent}@${c.name}${c.args ? ` ${c.args}` : ""}${cond}`);
      return;
    }
    if (line?.kind === "text" && row.includes(`@${name}`)) {
      let changed = false;
      const visit = (nodes: Inline[]): Inline[] =>
        nodes.flatMap((n): Inline[] => {
          const parts = n.kind === "command" && n.name === name ? expand(n.args) : null;
          if (parts) {
            changed = true;
            return parts.map((c) => ({ kind: "command", name: c.name, args: parseArgs(c.args, 1).args }));
          }
          if ("children" in n) return [{ ...n, children: visit(n.children) } as Inline];
          return [n];
        });
      const content = visit(line.content);
      if (changed) return push(`${indent}${line.speaker}${printInline(content)}`);
    }
    push(row);
  });
  out.text = result.join("\n");
  return out;
}

/**
 * 登録済み CG を表示しているにもかかわらず、連続するコマンド列の中に同じ画像の `@cg-unlock` がない箇所を検出する。
 * 表示行の行番号から直後に補完すべき `@cg-unlock` 行配列へのマップを返す。
 */
function implicitUnlocks(body: readonly Statement[], match: CgMatcher, registry: Registry): Map<number, string[]> {
  const out = new Map<number, string[]>();
  const visit = (list: readonly Statement[]) => {
    let run: Extract<Statement, { kind: "command" }>[] = [];
    const flush = () => {
      const present = new Set<string>();
      for (const s of run) {
        if (s.name !== "cg-unlock") continue;
        const u = unlockOf(s.args);
        if (u && u !== "dynamic") present.add(`${u.folder}/${u.image}`);
      }
      for (const s of run) {
        for (const shown of cgShown(registry.get(s.name), s.args).shown) {
          const key = `${shown.folder}/${shown.image}`;
          if (present.has(key) || !match(shown.folder, shown.image)) continue;
          present.add(key);
          const line = `@cg-unlock ${printValue(shown.image)}${shown.folder === "backgrounds" ? "" : ` folder=${shown.folder}`}`;
          out.set(s.line, [...(out.get(s.line) ?? []), line]);
        }
      }
      run = [];
    };
    for (const s of list) {
      if (s.kind === "command") {
        run.push(s);
        continue;
      }
      flush();
      if (s.kind === "if") for (const b of s.branches) visit(b.body);
      if (s.kind === "define") visit(s.body);
    }
    flush();
  };
  visit(body);
  return out;
}

/**
 * 再インポート比較時に無視すべき行番号の集合を返す。画像表示時に自動解放されるため冗長となった `@cg-unlock` 行は
 * インポート時に出力されないため、現在の .lim に残っていても再インポート結果と同一とみなす。
 */
export function ignoredLines(text: string, file: string, o: Pick<LowerOptions, "registry" | "speakers" | "extra">): Set<number> {
  if (!cgMatcher(o.extra)) return new Set();
  const script = parse(text, file, { speakers: o.speakers });
  // 本文中のインライン {@cg-unlock …}（行削除の修正案 fix を持たない診断）は行単位で除外できないため対象外にする
  return new Set(redundantCgUnlocks([[file, script]], o.extra, o.registry).flatMap((d) => (d.fix ? [d.line] : [])));
}

/**
 * 新規追加（または自動補完）された `@cg-unlock` を `[tb_cg]` に変換する逆変換ルール。
 * `id` 属性には `extra.cg` に記録されたその画像の ID（TyranoBuilder の CG 登録 ID）を設定する（インポート時は `id` を参照しないため、
 * 近傍タグのテンプレートから `id` を流用すると別の CG を解放してしまう）。既存タグの編集時や ID 不明の画像は汎用テンプレート探索に委ねる（null）。
 */
export function tbCgRule(extra: ExtraConfig | undefined): BackportRule {
  return (line, original) => {
    if (original !== null) return null;
    const u = unlockOf(parseArgs(line.replace(/^@cg-unlock\s*/, ""), 1).args);
    if (!u || u === "dynamic") return null;
    const entry = (extra?.cg ?? []).find((c) => (c.folder ?? "backgrounds") === u.folder && Array.isArray(c.images) && c.images.includes(u.image));
    return entry ? `[tb_cg  id="${entry.id}"  storage="${u.image}"  ]` : null;
  };
}
