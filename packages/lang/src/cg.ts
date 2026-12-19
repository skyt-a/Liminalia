import { normalizeBooleanArgs } from "./args.ts";
import type { Argument, Diagnostic, Inline, Script, Statement } from "./ast.ts";
import type { ExtraConfig } from "./extra.ts";
import { printLiteral } from "./args.ts";
import { CORE_COMMANDS, createRegistry, type CommandSpec, type Registry } from "./registry.ts";

/**
 * おまけ画面（CG ギャラリー）の CG 解放判定と静的チェック。
 * CG 画像は `@cg-unlock` で明示的に解放するほか、`cg: true` フラグを持つ `asset` 型パラメータ（`@bg`、`@bg-place` やプラグイン定義コマンド）で
 * 表示した際にもランタイム（`Runtime` の `options.cg`）が自動解放する。
 * このモジュールでは解放対象画像の判定と、冗長な `@cg-unlock` および解放箇所のない未表示 CG の構文チェックを提供する。
 */

/** 指定された素材（`folder` は素材フォルダ名、`image` はその相対パス）が CG 解放対象か判定する関数。 */
export type CgMatcher = (folder: string, image: string) => boolean;

/** `extra.cgAuto` で自動登録対象となる `backgrounds` 内のフォルダ接頭辞（末尾 `/` 付き）。未設定時は `null`。 */
function autoPrefix(extra: ExtraConfig | undefined): string | null {
  const folder = extra?.cgAuto?.folder;
  return typeof folder === "string" && folder !== "" ? `${folder.replace(/\/+$/, "")}/` : null;
}

/**
 * CG 解放対象かを判定するマッチャ関数を生成する。`liminalia.json` の `extra.cg` に登録された `images`（`folder` ごと）と、
 * `extra.cgAuto` 指定フォルダ配下の背景画像（`backgrounds`）を対象とする。CG 設定が 1 件もない場合は `null` を返す。
 */
export function cgMatcher(extra: ExtraConfig | undefined): CgMatcher | null {
  const images = new Set<string>();
  for (const c of Array.isArray(extra?.cg) ? extra.cg : []) {
    for (const image of Array.isArray(c?.images) ? c.images : []) if (typeof image === "string") images.add(`${c.folder ?? "backgrounds"}/${image}`);
  }
  const prefix = autoPrefix(extra);
  if (images.size === 0 && prefix === null) return null;
  return (folder, image) => images.has(`${folder}/${image}`) || (prefix !== null && folder === "backgrounds" && image.startsWith(prefix));
}

/** コマンド仕様から、表示時に CG 解放対象となるパラメータ名（`cg: true` が設定された `asset` 型）の一覧を返す。 */
export function cgParams(spec: CommandSpec): string[] {
  return Object.keys(spec.params).filter((name) => {
    const type = spec.params[name]!.type;
    return type.kind === "asset" && type.cg === true;
  });
}

/** CG 判定対象となる素材のフォルダ名とパス。 */
export interface CgImage {
  folder: string;
  image: string;
}

/**
 * コマンド呼び出しが CG として表示する素材一覧（`cg: true` パラメータに文字列リテラルで指定された素材。`folder=` 指定時はそのフォルダ）と、
 * 式指定のため静的に特定できない参照（`dynamic`）の有無を返す。`@cg-unlock` は表示コマンドではないため `unlockOf` で扱う。
 */
export function cgShown(spec: CommandSpec | undefined, args: readonly Argument[]): { shown: CgImage[]; dynamic: boolean } {
  const out: { shown: CgImage[]; dynamic: boolean } = { shown: [], dynamic: false };
  if (!spec) return out;
  const names = new Set(cgParams(spec));
  if (names.size === 0) return out;
  const folderArg = args.find((a) => a.key === "folder");
  const override = folderArg?.value.kind === "string" ? folderArg.value.value : null;
  let pos = 0;
  for (const a of normalizeBooleanArgs(spec, args)) {
    const key = a.key ?? spec.positional[pos++];
    if (key === undefined || !names.has(key)) continue;
    const type = spec.params[key]!.type as { kind: "asset"; folder: string };
    if (a.value.kind === "string" && a.value.value !== "") out.shown.push({ folder: override ?? type.folder, image: a.value.value });
    else if (a.value.kind === "expr") out.dynamic = true;
  }
  return out;
}

/** `@cg-unlock` が解放する対象画像を抽出する（文字列指定時は `CgImage`、式指定時は `"dynamic"`、未指定時は `null`）。 */
export function unlockOf(args: readonly Argument[]): CgImage | "dynamic" | null {
  const image = args.find((a) => a.key === "image") ?? args.find((a) => a.key === null);
  if (!image) return null;
  if (image.value.kind === "expr") return "dynamic";
  if (image.value.kind !== "string" || image.value.value === "") return null;
  const folder = args.find((a) => a.key === "folder");
  return { folder: folder?.value.kind === "string" ? folder.value.value : "backgrounds", image: image.value.value };
}

const keyOf = (c: CgImage) => `${c.folder}/${c.image}`;

/** コマンド行を正規化したテキスト（単一スペース区切り。`DiagnosticFix` の `delete-line` 照合用 `text`）。 */
export function commandText(name: string, args: readonly Argument[]): string {
  return `@${name}${args.map((a) => ` ${a.key === null ? "" : `${a.key}=`}${printLiteral(a.value)}`).join("")}`;
}

/** シナリオ内の全コマンド（コマンド行、および本文・選択肢内のインラインコマンド）を行番号付きで列挙する（`@if` や `@define` の内部も含む）。 */
function* allCommands(body: readonly Statement[]): Generator<{ name: string; args: Argument[]; line: number }> {
  const inline = function* (nodes: readonly Inline[], line: number): Generator<{ name: string; args: Argument[]; line: number }> {
    for (const n of nodes) {
      if (n.kind === "command") yield { name: n.name, args: n.args, line };
      else if ("children" in n) yield* inline(n.children, line);
    }
  };
  for (const s of body) {
    if (s.kind === "command") yield { name: s.name, args: s.args, line: s.line };
    if (s.kind === "say" || s.kind === "prose") yield* inline(s.content, s.line);
    if (s.kind === "choice") for (const o of s.options) yield* inline(o.content, o.line);
    if (s.kind === "if") for (const b of s.branches) yield* allCommands(b.body);
    if (s.kind === "define") yield* allCommands(s.body);
  }
}

/**
 * 全シナリオ内で CG として表示または `@cg-unlock` で解放されている画像キー（`フォルダ/パス`）の集合を集計する。
 * `dynamic` は式指定により静的に特定できない画像がある場合に `true` となる。
 */
export function cgReferences(scripts: Iterable<readonly [string, Script]>, registry: Registry = createRegistry(CORE_COMMANDS)): { images: Set<string>; dynamic: boolean } {
  const images = new Set<string>();
  let dynamic = false;
  for (const [, script] of scripts) {
    for (const c of allCommands(script.body)) {
      if (c.name === "cg-unlock") {
        const u = unlockOf(c.args);
        if (u === "dynamic") dynamic = true;
        else if (u) images.add(keyOf(u));
        continue;
      }
      const r = cgShown(registry.get(c.name), c.args);
      if (r.dynamic) dynamic = true;
      for (const s of r.shown) images.add(keyOf(s));
    }
  }
  return { images, dynamic };
}

/** 分岐のない連続実行区間（基本ブロック）内のコマンド要素（コマンド行またはインラインコマンド）。 */
interface RunItem {
  name: string;
  args: Argument[];
  line: number;
  /** 本文内のインラインコマンド（`{@…}`）であれば `true`。 */
  inline: boolean;
}

/** インライン要素配列からインラインコマンドを記述順に抽出する（装飾や出し分けの内部も含む）。 */
function inlineCommands(nodes: readonly Inline[], line: number, out: RunItem[] = []): RunItem[] {
  for (const n of nodes) {
    if (n.kind === "command") out.push({ name: n.name, args: n.args, line, inline: true });
    else if ("children" in n) inlineCommands(n.children, line, out);
  }
  return out;
}

/**
 * 冗長な `@cg-unlock`（コマンド行および本文内の `{@cg-unlock …}`）を検出する。同一の連続コマンド列内で同じ画像を自動解放する表示コマンド（`@bg` など）と並んでいるものが対象となる。
 * - 先に表示コマンドがある場合: `@cg-unlock` 到達時点で既に解放済みとなる（ラベル、選択肢、`@if` 等で実行列が切れている場合は対象外）。
 * - 後に表示コマンドがある場合: 間にあるのが停止・終了系を除く組み込みコマンドのみであれば、必ず後続の表示コマンドまで到達して解放される。
 * 台詞・地の文の行では直前のコマンド列にその行のインラインコマンドを繋げ、行末で実行列を区切る（先行するコマンド行から後続本文内のインライン表示コマンドへは先読みしない）。
 * コマンド行の診断には行削除の `fix` を付与し、インラインコマンドの診断には該当箇所のみを削除する `hint` を付与する。
 * `extra.cg` / `extra.cgAuto` に含まれない画像は表示しても自動解放されないため報告しない。
 */
export function redundantCgUnlocks(scripts: Iterable<readonly [string, Script]>, extra: ExtraConfig | undefined, registry: Registry = createRegistry(CORE_COMMANDS)): Diagnostic[] {
  const match = cgMatcher(extra);
  if (!match) return [];
  const core = new Set(CORE_COMMANDS.filter((c) => !c.ends && c.name !== "stop").map((c) => c.name));
  const out: Diagnostic[] = [];
  for (const [file, script] of scripts) {
    const runs: RunItem[][] = [];
    const collect = (body: readonly Statement[]) => {
      let run: RunItem[] = [];
      for (const s of body) {
        if (s.kind === "command") {
          run.push({ name: s.name, args: s.args, line: s.line, inline: false });
          continue;
        }
        if (s.kind === "say" || s.kind === "prose") run.push(...inlineCommands(s.content, s.line));
        if (run.length > 0) runs.push(run);
        run = [];
        if (s.kind === "if") for (const b of s.branches) collect(b.body);
        if (s.kind === "define") collect(s.body);
      }
      if (run.length > 0) runs.push(run);
    };
    collect(script.body);
    for (const run of runs) {
      const shown = run.map((s) => (s.name === "cg-unlock" ? [] : cgShown(registry.get(s.name), s.args).shown.map(keyOf)));
      run.forEach((s, i) => {
        if (s.name !== "cg-unlock") return;
        const u = unlockOf(s.args);
        if (!u || u === "dynamic" || !match(u.folder, u.image)) return;
        const key = keyOf(u);
        let by = -1;
        for (let j = i - 1; j >= 0 && by < 0; j--) if (shown[j]!.includes(key)) by = j;
        for (let j = i + 1; j < run.length && by < 0; j++) {
          // コマンド行から後続の本文内インラインコマンドへは先読みしない（テキスト表示途中のクリック待ち等で停止しうるため）
          if (run[j]!.inline && !s.inline) break;
          if (shown[j]!.includes(key)) by = j;
          else if (!core.has(run[j]!.name)) break;
        }
        if (by < 0) return;
        const shower = run[by]!;
        const where = shower.line === s.line ? "同じ行" : `${shower.line} 行目`;
        const shownBy = shower.inline ? `{@${shower.name}}` : `@${shower.name}`;
        out.push({
          severity: "info",
          code: "redundant-cg-unlock",
          message: s.inline
            ? `CG ${u.image} は ${where}の ${shownBy} で表示したときに解放されるため、本文の中のこの {@cg-unlock} は要りません`
            : `CG ${u.image} は ${shower.line} 行目の @${shower.name} で表示したときに解放されるため、この @cg-unlock は要りません`,
          file,
          line: s.line,
          ...(s.inline
            ? { hint: `本文から {${commandText(s.name, s.args)}} を削除します` }
            : { hint: "この行を削除します", fix: { kind: "delete-line" as const, text: commandText(s.name, s.args) } }),
        });
      });
    }
  }
  return out;
}

/**
 * 解放手段のない未表示 CG を検出する（`liminalia.json` の `extra.cg` に登録された画像のうち、全シナリオを通じて CG 表示も `@cg-unlock` もされていないもの）。
 * おまけの CG ギャラリーで解放できないため警告とするが、式による動的画像指定がある場合は特定できないため情報（`info`）にとどめる（`cgAuto` 分は対象外）。
 * `dataCg`（`フォルダ/パス` 形式）はプラグインがプロジェクトのデータファイルから解放する画像（データスキーマで `cg` 指定された素材フィールド）で、解放箇所ありとして扱う。
 */
export function unshownCg(extra: ExtraConfig | undefined, scripts: Iterable<readonly [string, Script]>, registry: Registry = createRegistry(CORE_COMMANDS), dataCg?: ReadonlySet<string>): Diagnostic[] {
  const list = Array.isArray(extra?.cg) ? extra.cg : [];
  if (list.length === 0) return [];
  const { images, dynamic } = cgReferences(scripts, registry);
  const out: Diagnostic[] = [];
  for (const c of list) {
    if (c?.auto || !Array.isArray(c?.images)) continue;
    for (const image of c.images) {
      const key = `${c.folder ?? "backgrounds"}/${image}`;
      if (typeof image !== "string" || images.has(key) || dataCg?.has(key)) continue;
      out.push({
        severity: dynamic ? "info" : "warning",
        code: "unshown-cg",
        message: `CG ${c.id} の画像 ${image} は、どのシナリオでも表示も解放もしないため、おまけで見られません`,
        file: "liminalia.json",
        line: 1,
        hint: "その画像を @bg で表示するか @cg-unlock で解放します。使わない画像なら extra.cg から外します",
      });
    }
  }
  return out;
}
