import { normalizeBooleanArgs, paramLocalName, parseArgs } from "./args.ts";
import type { Argument, Inline, Script, Statement } from "./ast.ts";
import type { Cast } from "./cast.ts";
import { parseCredits } from "./credits.ts";
import { htmlPosition, scanHtml } from "./html.ts";
import { inlineCommands } from "./line-syntax.ts";
import type { CommandSpec, Registry } from "./registry.ts";

/**
 * シナリオ内で素材を参照する記法の種別。`lim check`、`lim build`、`lim rename asset`、`lim unused`、Studio が
 * すべて `assetReferences` と `dynamicAssetReferences` を通じて同じ基準で収集する。
 * 種別を追加した場合は `packages/cli/test/asset-reference-forms.test.ts` の網羅表にも追加すること（未追加だと型エラーになる）。
 * - `command`: コマンド行の `asset` 型パラメータ（`folder=` 指定時は参照先フォルダが切り替わる）
 * - `macro`: プロジェクト定義マクロ（`@define`）の `asset(フォルダ)` 型パラメータ
 * - `with`: `@with` マクロ呼び出し行の `asset` 型パラメータ
 * - `inline-command`: 本文や選択肢テキスト内のインラインコマンド（`{@se x.wav}` など）の `asset` 型パラメータ
 * - `inline-image`: 本文内のインライン画像（`{img …}`）
 * - `html-image`: `@html` ブロック内の `<img src>`
 * - `staff-roll-image`: `@staff-roll` ブロック内の `{img …}` 行
 * - `choice-image`: 画像選択肢のパラメータ（`image=` と `hover=`）
 */
export const SCRIPT_ASSET_FORMS = ["command", "macro", "with", "inline-command", "inline-image", "html-image", "staff-roll-image", "choice-image"] as const;
export type ScriptAssetForm = (typeof SCRIPT_ASSET_FORMS)[number];

/** シナリオから静的に参照されている素材。`folder` は素材種別フォルダ（`backgrounds`、`characters`、`bgm` など）、`path` はその相対パス。 */
export interface AssetReference {
  folder: string;
  path: string;
  line: number;
  /**
   * 行頭からの列番号（1 始まり、`Argument.column` と同じ基準）。素材名変更時の置換位置として使う。
   * インライン記法（`inline-command`、`inline-image`）および `@staff-roll` 内の `{img …}` は、置換時に `inlineAssetSites` で行文字列から再検索する。
   */
  column: number;
  form: ScriptAssetForm;
}

/** コマンドから抽出した `asset` 型パラメータ。`folder=` が式で指定された場合は参照先フォルダを実行時まで特定できないため、`dynamicFolder` に式の文字列と候補フォルダ一覧を入れる。 */
interface AssetArgument {
  arg: Argument;
  folder: string;
  dynamicFolder?: { source: string; folders: string[] };
}

/** コマンド（コマンド行、インラインコマンド、`@with`）から `asset` 型パラメータを抽出する。 */
function assetArguments(spec: CommandSpec, args: readonly Argument[]): AssetArgument[] {
  const folderArg = args.find((a) => a.key === "folder");
  const fixed = folderArg?.value.kind === "string" ? folderArg.value.value : null;
  const choices = spec.params.folder?.type.kind === "enum" ? spec.params.folder.type.values : [];
  const out: AssetArgument[] = [];
  let pos = 0;
  for (const a of normalizeBooleanArgs(spec, args)) {
    const key = a.key ?? spec.positional[pos++];
    const type = key ? spec.params[key]?.type : undefined;
    if (type?.kind !== "asset") continue;
    if (folderArg?.value.kind === "expr") out.push({ arg: a, folder: type.folder, dynamicFolder: { source: folderArg.value.source, folders: [...new Set([type.folder, ...choices])] } });
    else out.push({ arg: a, folder: fixed ?? type.folder });
  }
  return out;
}

/** インライン要素配列からインラインコマンド（`{@…}`）を再帰的に収集する（装飾やテキスト出し分けの内部も含む）。 */
function inlineCommandsIn(nodes: readonly Inline[], out: { name: string; args: Argument[] }[] = []): { name: string; args: Argument[] }[] {
  for (const n of nodes) {
    if (n.kind === "command") out.push(n);
    else if ("children" in n) inlineCommandsIn(n.children, out);
  }
  return out;
}

/**
 * シナリオ内の静的な素材参照をすべて収集する（対象記法は `SCRIPT_ASSET_FORMS`）。
 * `folder=` パラメータを持つコマンドはその値に応じて参照先フォルダを切り替える。式で指定されたパラメータや `folder=` が式のコマンドは除外する（`dynamicAssetReferences` で扱う）。
 * 素材の存在確認（`lim check`、`lim build`、Studio のチェック）やファイル名変更で使用する。`macros` にはプロジェクト内の `@define` 仕様を渡す。
 */
export function assetReferences(script: Script, registry: Registry, macros?: ReadonlyMap<string, CommandSpec>): AssetReference[] {
  const out: AssetReference[] = [];
  const command = (name: string, args: readonly Argument[], line: number, form: "command" | "with" | "inline-command") => {
    // ランタイムの解決順序に合わせ、同名の組み込みコマンドよりマクロ（@define）を優先する
    const macro = macros?.get(name);
    const spec = macro ?? registry.get(name);
    if (!spec) return;
    for (const { arg, folder, dynamicFolder } of assetArguments(spec, args)) {
      if (dynamicFolder || arg.value.kind !== "string") continue;
      out.push({ folder, path: arg.value.value, line, column: arg.column, form: form === "command" && macro ? "macro" : form });
    }
  };
  // 本文内のインライン画像（{img …}）とインラインコマンド（{@…}）
  const inline = (nodes: readonly Inline[], line: number) => {
    for (const n of nodes) {
      if (n.kind === "image") out.push({ folder: "images", path: n.path, line, column: n.column ?? 1, form: "inline-image" });
      else if (n.kind === "command") command(n.name, n.args, line, "inline-command");
      else if ("children" in n) inline(n.children, line);
    }
  };
  const visit = (body: Statement[]) => {
    for (const s of body) {
      if (s.kind === "command") {
        command(s.name, s.args, s.line, "command");
        // @staff-roll ブロック内の {img …} 行（images フォルダ）
        if (s.name === "staff-roll" && s.body) {
          s.body.text.split("\n").forEach((row, n) => {
            // 列番号はパス先頭に合わせる（body の各行はインデント除去済みのため body.indent を加算して元行の列番号を復元する）
            for (const c of parseCredits([row])) if (c.kind === "image") out.push({ folder: "images", path: c.path, line: s.body!.line + n, column: s.body!.indent + 1 + Math.max(0, row.indexOf(c.path)), form: "staff-roll-image" });
          });
        }
        // @html ブロック内の <img src>（{img …} と同じく images フォルダ）
        if (s.name === "html" && s.body) {
          const body = s.body;
          for (const src of scanHtml(body.text).sources) {
            const p = htmlPosition(body.text, src.offset);
            out.push({ folder: "images", path: src.path, line: body.line + p.line, column: body.indent + p.column + 1, form: "html-image" });
          }
        }
      }
      if (s.kind === "prose" || s.kind === "say") inline(s.content, s.line);
      if (s.kind === "choice") {
        for (const o of s.options) inline(o.content, o.line);
        for (const o of s.options) for (const a of o.args) if ((a.key === "image" || a.key === "hover") && a.value.kind === "string") out.push({ folder: "images", path: a.value.value, line: o.line, column: a.column, form: "choice-image" });
      }
      if (s.kind === "if") {
        if (s.with) command(s.with.name, s.with.args, s.line, "with");
        for (const b of s.branches) visit(b.body);
      }
      if (s.kind === "define") visit(s.body);
    }
  };
  visit(script.body);
  return out;
}

/** 1 行の文字列内における素材パスの出現範囲（0 始まり、`end` は排他。`"…"` でクォートされている場合はクォートも含む）。 */
export interface InlineAssetSite {
  folder: string;
  path: string;
  start: number;
  end: number;
  form: "inline-command" | "inline-image";
}

/**
 * 1 行のテキストから、インラインコマンド（`{@…}`）の文字列リテラル素材パラメータとインライン画像（`{img …}`）の出現範囲を検出する。
 * 素材名の変更時に行テキスト上の正確な置換範囲を特定するために使う（パラメータの解釈規則は `assetReferences` と共通）。
 */
export function inlineAssetSites(line: string, registry: Registry, macros?: ReadonlyMap<string, CommandSpec>): InlineAssetSite[] {
  const out: InlineAssetSite[] = [];
  for (const site of inlineCommands(line)) {
    const spec = macros?.get(site.name) ?? registry.get(site.name);
    if (!spec) continue;
    const { args } = parseArgs(line.slice(site.argsStart, site.end), site.argsStart + 1);
    for (const { arg, folder, dynamicFolder } of assetArguments(spec, args)) {
      if (dynamicFolder || arg.value.kind !== "string") continue;
      const token = site.args.find((t) => t.start === arg.column - 1);
      if (token) out.push({ folder, path: arg.value.value, start: token.valueStart, end: token.end, form: "inline-command" });
    }
  }
  for (const m of line.matchAll(/(?<!\\)\{img ([^\s{}]+)(?: \d+(?:\.\d+)?)?\}/g)) {
    const start = m.index + "{img ".length;
    out.push({ folder: "images", path: m[1]!, start, end: start + m[1]!.length, form: "inline-image" });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** 式で指定された動的な素材参照（パスを実行時に組み立てるため、シナリオの静的解析では対象ファイルを特定できないもの）。 */
export interface DynamicAssetReference {
  folder: string;
  line: number;
  column: number;
  /** 記述された式のソース文字列（`("bg_" + n)` の括弧内など）。`folder=` が式の場合はその式文字列。 */
  source: string;
  form: ScriptAssetForm;
}

/**
 * `asset` 型パラメータや `folder=` が式で指定されている動的素材参照を収集する（`lim build` の未使用素材除外で該当フォルダを保護するために使用）。
 * - `folder=` が式の場合は、`folder` パラメータの候補フォルダをすべて記録する。
 * - `@define` 内で `asset(フォルダ)` 型パラメータをそのまま `(<パラメータ名>)` として転送している箇所は除外し、マクロ呼び出し側の実引数で判定する（他型のパラメータを渡している場合は動的参照として記録する）。
 * - ブロック（`@if`、`@while`、`@for`、`@with`、選択肢など）の内部や、本文・選択肢テキスト内のインラインコマンド（`{@…}`）も再帰的に走査する。
 */
export function dynamicAssetReferences(script: Script, registry: Registry, macros?: ReadonlyMap<string, CommandSpec>): DynamicAssetReference[] {
  const out: DynamicAssetReference[] = [];
  const check = (name: string, args: readonly Argument[], line: number, assetParams: ReadonlySet<string>, form: "command" | "with" | "inline-command") => {
    const macro = macros?.get(name);
    const spec = macro ?? registry.get(name);
    if (!spec) return;
    const as: ScriptAssetForm = form === "command" && macro ? "macro" : form;
    for (const { arg: a, folder, dynamicFolder } of assetArguments(spec, args)) {
      const column = a.column;
      if (dynamicFolder) {
        for (const f of dynamicFolder.folders) out.push({ folder: f, line, column, source: dynamicFolder.source, form: as });
        continue;
      }
      if (a.value.kind !== "expr") continue;
      if (a.value.expr.kind === "name" && assetParams.has(a.value.expr.name)) continue;
      out.push({ folder, line, column, source: a.value.source, form: as });
    }
  };
  /** 文の内部にある入れ子の文（ブロック本体）を再帰的に走査する。ノード種別を固定せず、`kind` プロパティを持つオブジェクトを辿る。 */
  const walk = (node: unknown, params: ReadonlySet<string>, line: number): void => {
    if (Array.isArray(node)) {
      for (const n of node) walk(n, params, line);
      return;
    }
    if (!node || typeof node !== "object") return;
    const s = node as Record<string, unknown>;
    const here = typeof s.line === "number" ? s.line : line;
    if (s.kind === "command") {
      const c = s as unknown as Extract<Statement, { kind: "command" }>;
      check(c.name, c.args, c.line, params, "command");
    }
    if (s.kind === "if") {
      const w = (s as unknown as Extract<Statement, { kind: "if" }>).with;
      if (w) check(w.name, w.args, here, params, "with");
    }
    // 画像選択肢（image= / hover=）が式で指定されている場合
    if (s.kind === "choice") {
      for (const o of (s as unknown as Extract<Statement, { kind: "choice" }>).options) {
        for (const a of o.args) if ((a.key === "image" || a.key === "hover") && a.value.kind === "expr") out.push({ folder: "images", line: o.line, column: a.column, source: a.value.source, form: "choice-image" });
      }
    }
    // asset 型パラメータ名だけを転送除外対象に登録する（実引数はマクロ呼び出し箇所で静的・動的それぞれ判定される）
    const inner = s.kind === "define" ? new Set([...params, ...(s as unknown as Extract<Statement, { kind: "define" }>).params.filter((p) => p.type.startsWith("asset")).map((p) => paramLocalName(p.name))]) : params;
    for (const [k, v] of Object.entries(s)) {
      // 本文および選択肢テキスト内のインラインコマンド（例: {@se ("a_" + n + ".wav")}）
      if (k === "content" && Array.isArray(v)) {
        for (const c of inlineCommandsIn(v as Inline[])) check(c.name, c.args, here, inner, "inline-command");
        continue;
      }
      // パラメータや式の AST ノード内には Statement が含まれないためスキップする
      if (k === "args" || k === "value" || k === "expr" || k === "with") continue;
      if (v && typeof v === "object") walk(v, inner, here);
    }
  };
  walk(script.body, new Set(), 0);
  return out;
}

/**
 * `cast.json` のキャラクター定義が参照する立ち絵素材（`characters` フォルダ）および名前欄・メッセージウィンドウ画像（`nameImage`、`windowImage`、`images` フォルダ）を収集する。
 * 戻り値の `folder` 省略時は `characters` を表す。不正な形式のエントリはスキップする。
 */
export function castAssetReferences(cast: Readonly<Record<string, unknown>>): { who: string; path: string; folder?: "images" }[] {
  const out: { who: string; path: string; folder?: "images" }[] = [];
  for (const [who, c] of Object.entries(cast as Cast)) {
    for (const k of ["nameImage", "windowImage"] as const) {
      const path = (c as Partial<Cast[string]> | null)?.[k];
      if (typeof path === "string" && path !== "") out.push({ who, path, folder: "images" });
    }
    const appearances = (c as Partial<Cast[string]> | null)?.appearances ?? {};
    for (const a of Object.values(appearances)) {
      // パーツ合成レイヤーの画像
      for (const l of Array.isArray(a?.layers) ? a.layers : []) {
        for (const p of Object.values(l?.options ?? {})) {
          const path = typeof p === "string" ? p : (p && typeof p === "object" && typeof (p as { image?: unknown }).image === "string" ? (p as { image: string }).image : "");
          if (path !== "") out.push({ who, path });
        }
      }
      for (const v of Object.values(a?.variants ?? {})) {
        if (v?.image) out.push({ who, path: v.image });
        if (typeof v?.face === "string" && v.face !== "") out.push({ who, path: v.face });
        // 口パクとまばたきの差分レイヤー画像
        for (const part of [...(Array.isArray(v?.lip) ? v.lip : []), ...(Array.isArray(v?.blink) ? v.blink : [])]) if (typeof part === "string" && part !== "") out.push({ who, path: part });
      }
    }
  }
  return out;
}
