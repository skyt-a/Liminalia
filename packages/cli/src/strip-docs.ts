import { createRequire } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { parseAst, transformWithOxc, type Plugin } from "vite";

/**
 * 本番ビルド時（`lim build`）にプレイヤーバンドルからコマンド定義のドキュメント文字列（要約・パラメータ説明・使用例・検索キーワードおよび各英語訳）を除去する Vite プラグイン。
 * これらの説明文は Studio、VS Code 拡張、`lim reference`、AI ガイド等の制作ツール専用であり、ゲーム実行時には参照されない
 * （`lim check` の修正ヒントで `example` を参照するが、ビルド後のプレイヤー画面では表示しない）。コマンド名やパラメータ名・型・デフォルト値はそのまま残す。
 *
 * 除去対象:
 * - コマンド定義（`@liminalia/lang` の `registry.ts` / `registry-play.ts` / `command-meta.ts`、および `@liminalia/std` の `commands/*.ts`）:
 *   `summary`, `summaryEn`, `doc`, `docEn`, `example`, `exampleEn`, `keywords`, `keywordsEn`, `preview` プロパティの文字列・文字列配列・テンプレートリテラル、
 *   パラメータ定義ヘルパーの説明引数（`doc` / `docEn` 引数を持つヘルパー関数や SDK の `t.text("説明", …)` 等）、
 *   およびデータスキーマ定義の見出し引数（Studio フォームと `lim check` のみが参照する `label` / `labelEn` 引数）
 * - 英語翻訳テーブル（`registry-en.ts` および `@liminalia/std` の `commands/en.ts`）:
 *   エクスポートされる辞書オブジェクトの中身を空オブジェクト `{}` に置換する（`withEnglish` はキー不在時に元のコマンド定義をそのまま返す）
 */

const DOC_KEYS = new Set(["summary", "summaryEn", "doc", "docEn", "example", "exampleEn", "keywords", "keywordsEn", "preview"]);
/** SDK の `t.*` ビルダーメソッドにおける説明文引数のインデックス（未記載のメソッドは 0 番目）。 */
const T_DOC_ARG: Record<string, number> = { enum: 1, asset: 1, dataKey: 2 };
/** ヘルパー関数の仮引数名のうち、除去対象の説明文・見出しとみなす名前。 */
const DOC_PARAMS = new Set(["doc", "docEn", "label", "labelEn"]);
const T_NO_DOC = new Set(["required", "skip"]);

interface Node {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

const isNode = (v: unknown): v is Node => typeof v === "object" && v !== null && typeof (v as Node).type === "string";
const isString = (n: unknown): boolean => isNode(n) && ((n.type === "Literal" && typeof n.value === "string") || (n.type === "TemplateLiteral" && (n.expressions as unknown[]).length === 0));
const keyName = (n: Node): string | null => {
  const key = n.key as Node;
  if (n.computed) return null;
  if (key.type === "Identifier") return key.name as string;
  if (key.type === "Literal" && typeof key.value === "string") return key.value;
  return null;
};

function walk(node: unknown, visit: (n: Node) => void): void {
  if (Array.isArray(node)) {
    for (const n of node) walk(n, visit);
    return;
  }
  if (!isNode(node)) return;
  visit(node);
  for (const [k, v] of Object.entries(node)) if (k !== "type" && k !== "start" && k !== "end" && typeof v === "object" && v !== null) walk(v, visit);
}

/** ノードが文字列リテラル・テンプレートリテラル・文字列配列であれば空リテラル（`""` または `[]`）の置換コードを返す。対象外は null。 */
function emptied(value: Node): string | null {
  if (isString(value) || value.type === "TemplateLiteral") return '""';
  if (value.type === "ArrayExpression" && (value.elements as unknown[]).length > 0 && (value.elements as unknown[]).every(isString)) return "[]";
  return null;
}

/**
 * トランスパイル済み JS コードとその ESTree AST（`start` / `end` 付き）からドキュメント文字列を除去した JS コードを返す。
 * `table: true` の場合は英語翻訳テーブルとしてエクスポートオブジェクトと文字列値を空にする。
 */
export function stripDocs(code: string, ast: unknown, table: boolean, imported: ImportedHelpers = () => undefined): string {
  const edits: { start: number; end: number; text: string }[] = [];
  const replace = (n: Node, text: string) => edits.push({ start: n.start, end: n.end, text });
  // 英語翻訳テーブル: export const X = { … } をオブジェクトごと {} に置換する（内側の個別文字列置換より外側の範囲として優先適用される）
  if (table && isNode(ast)) {
    for (const st of (ast.body as Node[] | undefined) ?? []) {
      const decl = st.type === "ExportNamedDeclaration" && isNode(st.declaration) ? st.declaration : null;
      if (decl?.type !== "VariableDeclaration") continue;
      for (const d of decl.declarations as Node[]) if (isNode(d.init) && d.init.type === "ObjectExpression") replace(d.init, "{}");
    }
  }
  const helpers = docHelpers(ast, imported).local;
  walk(ast, (n) => {
    if (n.type === "Property" && !n.shorthand) {
      const value = n.value as Node;
      const name = keyName(n);
      if (table || (name !== null && DOC_KEYS.has(name))) {
        const text = emptied(value);
        if (text) replace(value, text);
        // Studio 挿入パーツ用のプレビュー定義（preview: { lines: […], reset: […] }）内の配列も空にする
        else if (name === "preview" && value.type === "ObjectExpression") {
          for (const p of value.properties as Node[]) {
            const inner = p.type === "Property" ? emptied(p.value as Node) : null;
            if (inner) replace(p.value as Node, inner);
          }
        }
      }
      return;
    }
    if (table && n.type === "VariableDeclarator" && isNode(n.init) && isString(n.init)) {
      replace(n.init, '""');
      return;
    }
    if (n.type === "CallExpression") {
      const args = n.arguments as Node[];
      for (const i of docArgs(n, helpers)) {
        const arg = args[i];
        if (arg && (isString(arg) || arg.type === "TemplateLiteral")) replace(arg, '""');
      }
    }
  });
  // ネストして重複する置換範囲は外側のみを採用し、オフセットがずれないよう末尾から適用する
  edits.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: typeof edits = [];
  for (const e of edits) if (!kept.some((k) => e.start >= k.start && e.end <= k.end)) kept.push(e);
  let out = code;
  for (const e of kept.reverse()) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

/** 相対 import 元モジュール（`"./registry-play.ts"` 等）がエクスポートしている説明付きヘルパー関数の引数位置マップを返すリゾルバ。 */
export type ImportedHelpers = (source: string) => ReadonlyMap<string, readonly number[]> | undefined;

/** 関数呼び出しノードにおいて、ドキュメント文字列として空にすべき引数インデックス配列を返す（ヘルパー関数および SDK の `t.*` 呼び出し）。 */
function docArgs(call: Node, helpers: ReadonlyMap<string, readonly number[]>): readonly number[] {
  const callee = call.callee as Node;
  if (callee.type === "Identifier") return helpers.get(callee.name as string) ?? [];
  if (callee.type === "MemberExpression" && !callee.computed && (callee.object as Node).type === "Identifier" && (callee.object as Node).name === "t") {
    const method = (callee.property as Node).name as string;
    if (!T_NO_DOC.has(method)) return [T_DOC_ARG[method] ?? 0];
  }
  return [];
}

/**
 * AST からドキュメント引数を受け取るヘルパー関数とその引数インデックスを収集する。
 * `local` はファイル内でのローカル識別子名（import 別名を含む）、`exported` はモジュール外へ公開されるエクスポート名をキーとする。
 * - `doc` / `docEn` / `label` / `labelEn` という仮引数名を持つ関数
 * - 関数本体内で他の除去対象ドキュメント箇所にしか参照されない仮引数（例: `const targetParams = (what) => ({ name: t.string(\`\${what}対象の名前\`) })`）
 * - 他モジュールから import した説明付きヘルパー関数（`imported` コールバックで解決）
 */
export function docHelpers(ast: unknown, imported: ImportedHelpers = () => undefined): { local: Map<string, number[]>; exported: Map<string, number[]> } {
  const local = new Map<string, number[]>();
  const fns: { name: string; fn: Node }[] = [];
  const exportedNames = new Map<string, string>();
  walk(ast, (n) => {
    if (n.type === "ImportDeclaration") {
      for (const s of n.specifiers as Node[]) {
        const name = s.type === "ImportSpecifier" ? keyOf(s.imported as Node) : null;
        const at = name === null ? undefined : imported((n.source as Node).value as string)?.get(name);
        if (at) local.set((s.local as Node).name as string, [...at]);
      }
      return;
    }
    if (n.type === "ExportNamedDeclaration" && !n.source) {
      const decl = n.declaration as Node | null;
      if (decl?.type === "FunctionDeclaration" && isNode(decl.id)) exportedNames.set(decl.id.name as string, decl.id.name as string);
      if (decl?.type === "VariableDeclaration") for (const d of decl.declarations as Node[]) if ((d.id as Node).type === "Identifier") exportedNames.set((d.id as Node).name as string, (d.id as Node).name as string);
      for (const s of (n.specifiers as Node[] | undefined) ?? []) if ((s.local as Node).type === "Identifier") exportedNames.set((s.local as Node).name as string, keyOf(s.exported as Node) ?? "");
    }
    const fn = n.type === "VariableDeclarator" && (n.id as Node).type === "Identifier" && isNode(n.init) ? n.init : n.type === "FunctionDeclaration" && isNode(n.id) ? n : null;
    if (!fn || (fn.type !== "ArrowFunctionExpression" && fn.type !== "FunctionExpression" && fn.type !== "FunctionDeclaration")) return;
    const name = (n.id as Node).name as string;
    fns.push({ name, fn });
    const at = (fn.params as Node[]).flatMap((p, i) => (DOC_PARAMS.has(paramName(p) ?? "") ? [i] : []));
    if (at.length > 0) local.set(name, at);
  });
  // ドキュメント専用箇所でのみ使われる引数を不動点に達するまで伝播解析する（あるヘルパーが登録されると、それを呼ぶ上位ヘルパーの引数も対象になり得るため）
  for (let changed = true; changed; ) {
    changed = false;
    for (const { name, fn } of fns) {
      const at = local.get(name) ?? [];
      (fn.params as Node[]).forEach((p, i) => {
        const id = paramName(p);
        if (id === null || at.includes(i) || !onlyInDocs(fn.body, id, local)) return;
        at.push(i);
        local.set(name, at);
        changed = true;
      });
    }
  }
  const exported = new Map<string, number[]>();
  for (const [inner, outer] of exportedNames) {
    const at = local.get(inner);
    if (at && outer) exported.set(outer, at);
  }
  return { local, exported };
}

function paramName(p: Node): string | null {
  const id = p.type === "AssignmentPattern" ? (p.left as Node) : p;
  return id.type === "Identifier" ? (id.name as string) : null;
}

function keyOf(n: Node): string | null {
  return n.type === "Identifier" ? (n.name as string) : n.type === "Literal" && typeof n.value === "string" ? n.value : null;
}

/** 関数本体 `body` 内で仮引数 `name` が 1 回以上参照され、かつ全参照箇所が除去対象のドキュメント範囲内に収まっているか判定する。 */
function onlyInDocs(body: unknown, name: string, helpers: ReadonlyMap<string, readonly number[]>): boolean {
  const docs: { start: number; end: number }[] = [];
  const uses: number[] = [];
  walk(body, (n) => {
    if (n.type === "Identifier" && n.name === name) uses.push(n.start);
    if (n.type === "CallExpression") {
      const args = n.arguments as Node[];
      for (const i of docArgs(n, helpers)) {
        const arg = args[i];
        if (arg && arg.type === "TemplateLiteral") docs.push(arg);
      }
    }
    if (n.type === "Property" && !n.shorthand) {
      const key = keyName(n);
      if (key !== null && DOC_KEYS.has(key) && (n.value as Node).type === "TemplateLiteral") docs.push(n.value as Node);
    }
  });
  return uses.length > 0 && uses.every((u) => docs.some((d) => u >= d.start && u < d.end));
}

/** パッケージ名を解決し、エントリポイントから親をたどって `package.json` のあるパッケージルートディレクトリを返す。 */
function packageDir(name: string): string | null {
  try {
    let dir = dirname(realpathSync(createRequire(import.meta.url).resolve(name)));
    while (!existsSync(join(dir, "package.json"))) {
      const up = dirname(dir);
      if (up === dir) return null;
      dir = up;
    }
    return dir;
  } catch {
    // 解決できない場合は変換をスキップする（説明文がバンドルに残るのみで実行時の挙動には影響しない）
    return null;
  }
}

/** 本番ビルド時にコマンド定義からドキュメント文字列を除去する Vite プラグイン。 */
export function stripCommandDocs(): Plugin {
  const lang = packageDir("@liminalia/lang");
  const std = packageDir("@liminalia/std/commands");
  const specs = new Set([...(lang ? ["registry.ts", "registry-play.ts", "command-meta.ts"].map((f) => join(lang, "src", f)) : [])]);
  const tables = new Set([...(lang ? [join(lang, "src", "registry-en.ts")] : []), ...(std ? [join(std, "src", "commands", "en.ts")] : [])]);
  const stdCommands = std ? join(std, "src", "commands") + sep : null;
  // ファイルごとのエクスポート済みヘルパー情報（registry.ts が registry-play.ts の soundFilterParam を import するようなファイル間参照を追跡するため）
  const exported = new Map<string, Map<string, number[]>>();
  const importedFor = (file: string): ImportedHelpers => (source) => (source.startsWith(".") ? exported.get(resolve(dirname(file), source)) : undefined);
  return {
    name: "liminalia-strip-command-docs",
    apply: "build",
    enforce: "post",
    async buildStart() {
      // Vite の transform 順序に依存しないよう、buildStart 時点で全対象ファイルの AST を解析しモジュール間のヘルパー伝播を収束させておく
      const files = [...specs, ...(stdCommands ? readdirSync(stdCommands).filter((f) => f.endsWith(".ts")).map((f) => join(stdCommands, f)) : [])].filter((f) => existsSync(f) && !tables.has(f));
      const asts = new Map<string, unknown>();
      for (const f of files) asts.set(f, parseAst((await transformWithOxc(readFileSync(f, "utf8"), f, { lang: "ts" })).code));
      exported.clear();
      for (let changed = true; changed; ) {
        changed = false;
        for (const [f, ast] of asts) {
          const next = docHelpers(ast, importedFor(f)).exported;
          if (JSON.stringify([...next]) !== JSON.stringify([...(exported.get(f) ?? [])])) changed = true;
          exported.set(f, next);
        }
      }
    },
    transform(code, id) {
      const file = id.split("?")[0]!;
      const table = tables.has(file);
      if (!table && !specs.has(file) && !(stdCommands && file.startsWith(stdCommands) && file.endsWith(".ts"))) return null;
      return { code: stripDocs(code, this.parse(code), table, importedFor(file)), map: null };
    },
  };
}

/**
 * 本番ビルド時に標準画面テンプレート（`@liminalia/screens` の `src/*.ts`）から HTML 要素間のインデントと改行を除去する Vite プラグイン。
 * ランタイム側（`system/template.ts` の `sanitize`）でも改行を含む空白のみのテキストノードは破棄されるため、バンドルサイズ削減のために事前除去しても生成される DOM は同一になる（docs/design/screen-templates.md）。
 */
export function squeezeScreenTemplates(): Plugin {
  const dir = packageDir("@liminalia/screens");
  const screens = dir ? join(dir, "src") + sep : null;
  return {
    name: "liminalia-squeeze-screen-templates",
    apply: "build",
    enforce: "post",
    transform(code, id) {
      const file = id.split("?")[0]!;
      if (!screens || !file.startsWith(screens) || !file.endsWith(".ts")) return null;
      return { code: squeezeTemplates(code), map: null };
    },
  };
}

/** タグ境界（`>` と `<` の間）にある改行を含む空白列のみを除去する（テキスト内の改行を含まない空白は保持する）。 */
export function squeezeTemplates(code: string): string {
  return code.replace(/>[ \t]*\n\s*</g, "><");
}
