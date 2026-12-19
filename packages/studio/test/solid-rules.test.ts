import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Studio クライアントにおける Solid 2 コーディング規約の静的チェック（.claude/plans/studio-solid.md、node_modules/solid-js/CHEATSHEET.md）。
 * Solid 1.x の廃止・改名 API、React 由来の記法、およびリアクティビティを損なう書き方（props の分割代入など）を検出して防止する。
 */
const CLIENT = resolve(import.meta.dirname, "../src/client");

function files(dir: string, ext: RegExp): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name), ext) : ext.test(e.name) ? [join(dir, e.name)] : []));
}

/** [規約名, 検出パターン, 修正方法] */
const RULES: [string, RegExp, string][] = [
  ["solid-js/web は無い", /from\s+["']solid-js\/web["']/, '@solidjs/web から読む'],
  ["solid-js/store は無い", /from\s+["']solid-js\/store["']/, "store も solid-js から読む"],
  ["React を読まない", /from\s+["'](react|react-dom)(\/[^"']*)?["']/, "Solid で書く"],
  ["createResource は無い", /\bcreateResource\b/, "createMemo(() => 非同期) と <Loading>"],
  ["onMount は無い", /\bonMount\b/, "onSettled（後片付けは戻り値で）"],
  ["Suspense は無い", /<\/?Suspense\b|\bSuspense\b\s*[,}]/, "<Loading>"],
  ["ErrorBoundary は無い", /\bErrorBoundary\b/, "<Errored>"],
  ["mergeProps は無い", /\bmergeProps\b/, "merge"],
  ["splitProps は無い", /\bsplitProps\b/, "omit"],
  ["batch は無い", /\bbatch\s*\(/, "書き込みは自動でまとまる。すぐ反映するなら flush()"],
  ["Index は無い", /<Index\b/, "<For keyed={false}>"],
  ["classList は無い", /(?<![.\w])classList\s*=/, "class={[...]} か class={{ ... }}"],
  ["use: は無い", /\suse:[a-zA-Z]/, "ref={directive(...)}"],
  ["on: は無い", /\son:[a-z]/, "onClick など、またはref で addEventListener"],
  ["className は React", /(?<![.\w])className\s*=\s*[{"]/, "class="],
  ["htmlFor は React", /(?<![.\w])htmlFor\s*=/, "for="],
  ["useState などは React", /\buse(State|Effect|Memo|Callback|Ref|Reducer)\s*\(/, "createSignal・createMemo・createEffect(compute, apply)"],
  ["props を分割代入しない", /function\s+[A-Z]\w*\s*\(\s*\{/, "props.x で読む（分割代入すると更新されない）"],
  ["矢印の部品でも props を分割代入しない", /const\s+[A-Z]\w*\s*=\s*\(\s*\{[^}]*\}\s*(:[^)]*)?\)\s*=>/, "props.x で読む"],
  ["Context.Provider は無い", /\.Provider\b/, "<Ctx value={...}> が provider"],
  ["store の setter で代入の値を返さない", /\(\s*(s|d|draft|state)\s*\)\s*=>\s*\(\s*\1\.[\w.\[\]"']+\s*=[^=]/, "set((s) => { s.x = 1; })（値を返すと状態がその値に置き換わる）"],
  ["createEffect は二つの引数", /\bcreateEffect\s*\(\s*\(\s*\)\s*=>\s*\{/, "createEffect(() => 読むもの, (値) => 働きかけ)"],
];

describe("制作画面の Solid 2 の書き方", () => {
  const tsx = files(CLIENT, /\.tsx$/);

  it(".tsx がある（Solid の欄が一つも無いなら、この決まりも要らない）", () => {
    expect(tsx.length).toBeGreaterThan(0);
  });

  it("Solid 1.x と React の書き方を使わない", () => {
    const hits: string[] = [];
    for (const file of tsx) {
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, i) => {
        // コメント行は検査対象外とする（修正方法の例示を含むことがあるため）
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
        for (const [name, re, fix] of RULES) if (re.test(line)) hits.push(`${relative(CLIENT, file)}:${i + 1} ${name}（${fix}）: ${line.trim()}`);
      });
    }
    expect(hits).toEqual([]);
  });
});

/**
 * Studio クライアントの Solid 2 完全移行（.claude/plans/studio-solid.md）に向けて、残存する手続き的な DOM 操作パターンの件数を固定するテスト。
 * 許容リストは solid-exceptions.json（ファイル名と識別子のみ、行番号なし）で管理し、件数が増えても減ってもリストと不一致なら失敗させる。
 * リスト更新コマンド（削減時のみ使用し、追加時は理由をコミットに明記する）:
 * `UPDATE_SOLID_EXCEPTIONS=1 npx vitest run packages/studio/test/solid-rules.test.ts`
 *
 * 集計対象:
 * - methods: `refresh…` / `render…` という名前のメソッド・関数（手動の再描画処理。コンポーネントと createMemo 化で解消する）
 * - renders: ルート（app/shell.tsx の mountStudioRoot）以外の `render(() => …)`（ブリッジ、ダイアログ、CodeMirror 内のサブツリー）
 * - roots: ルート以外の `createRoot(`（非 Solid 呼び出し元へ DOM 要素を返す API、CodeMirror ウィジェット、仮想リスト行など）
 * - dom: `replaceChildren`、`innerHTML =`、`innerHTML={`（JSX を介さない直接 DOM 操作）
 * - bridges: 自身の DOM 要素を保持するブリッジクラス（`render(() => …)`、`document.createElement(`、または HTMLElement 型プロパティを持つクラス。外部公開 API や CodeMirror ラッパーを含む）
 * - flushes: 同期描画フラッシュ呼び出し（`paint()`、および solid-js の `flush()` / 別名 `flushSolid` / `settle`）。更新直後の DOM 計測・フォーカス移動境界、CodeMirror コールバック、テスト用フックのみ許容し、型宣言 `paint(): void;` やファイル保存用 flush は除外する
 * - creates: `document.createElement(`（UI 要素は JSX で描画し、Canvas 画像処理、ファイル選択・ダウンロード用の一時要素などのみ許容する）
 */
const LIST = resolve(import.meta.dirname, "solid-exceptions.json");
/** アプリ全体のルートマウントファイル（このファイル内の render は集計対象外）。 */
const ROOT_FILE = "app/shell.tsx";

interface Exceptions {
  methods: Record<string, string[]>;
  renders: Record<string, number>;
  roots: Record<string, number>;
  dom: Record<string, Record<string, number>>;
  bridges: Record<string, string[]>;
  flushes: Record<string, number>;
  creates: Record<string, number>;
}

/** Studio クライアント配下の .ts / .tsx ファイル一覧（.d.ts 型宣言ファイルは除く）。 */
const sources = (dir: string): string[] => files(dir, /^(?!.*\.d\.ts$).*\.tsx?$/);

/** 行数と文字オフセットを維持したままコメントを空白に置換する。 */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " ")).replace(/(^|[^:"'`\\])\/\/[^\n]*/g, (c, head: string) => head + " ".repeat(c.length - head.length));
}

/** `render(() =>` および @solidjs/web から別名インポートされた render 呼び出しにマッチする正規表現を返す。 */
function renderCall(src: string): RegExp {
  const names = ["render", ...[...src.matchAll(/import\s*\{[^}]*\brender\s+as\s+(\w+)[^}]*\}\s*from\s*["']@solidjs\/web["']/g)].map((m) => m[1]!)];
  return new RegExp(`(?<![\\w.$])(?:${names.join("|")})\\(\\s*\\(\\)\\s*=>`, "g");
}
const METHOD = [
  // クラスメソッド（例: private refreshX(...) { / async renderY(fn: () => void): void {）
  /^\s+(?:(?:private|public|protected|static|async|override)\s+)*((?:refresh|render)[A-Z]\w*)\s*(?:<[^>]*>)?\(.*\)\s*(?::[^{;=]+)?\{\s*$/gm,
  // interface のメソッドシグネチャ（例: refreshProject(): Promise<void>;）
  /^\s+((?:refresh|render)[A-Z]\w*)\??\s*\(.*\)\s*:\s*[^;{]+;\s*$/gm,
  // 関数宣言（例: function renderX( / async function refreshY(）
  /\bfunction\s+((?:refresh|render)[A-Z]\w*)\s*\(/g,
  // 関数式・関数型の変数宣言（例: const renderX = (...): T => / let refreshY: (() => void) | null）
  /(?:\bconst|\blet)\s+((?:refresh|render)[A-Z]\w*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*(?::[^=;]+)?=>/g,
  /(?:\bconst|\blet)\s+((?:refresh|render)[A-Z]\w*)\s*:\s*\(?\s*\(/g,
  // オブジェクトリテラルまたはクラスフィールドの関数（例: refreshRest: () => { / private refreshX: (() => void) | null）
  /^\s+(?:(?:private|public|protected|readonly)\s+)*((?:refresh|render)[A-Z]\w*)\??\s*:\s*(?:async\s*)?\(/gm,
];
/** solid-js からインポートされた flush 関数のローカル識別子一覧（`flush as flushSolid` などの別名を含む）を返す。 */
function solidFlushNames(src: string): string[] {
  const names: string[] = [];
  for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']solid-js["']/g)) {
    for (const spec of m[1]!.split(",")) {
      const one = /^\s*flush(?:\s+as\s+(\w+))?\s*$/.exec(spec);
      if (one) names.push(one[1] ?? "flush");
    }
  }
  return names;
}
/** 同期描画フラッシュの呼び出し回数を数える（`tools.paint()` 等と solid-js の flush が対象。型宣言 `paint(): void;`、`function flush()`、別オブジェクトの `x.flush()` は除外）。 */
function flushCount(src: string): number {
  const paints = [...src.matchAll(/\bpaint\(\)(?!\s*[:{])/g)].length;
  const names = solidFlushNames(src);
  const flushes = names.length === 0 ? 0 : [...src.matchAll(new RegExp(`(?<![\\w$.])(?<!function\\s+)(?:${names.join("|")})\\(\\)(?!\\s*[:{])`, "g"))].length;
  return paints + flushes;
}
const DOM: [string, RegExp][] = [
  ["replaceChildren", /\.replaceChildren\(/g],
  ["innerHTML =", /\binnerHTML\s*=(?!=)/g],
  ["innerHTML={", /\binnerHTML=\{/g],
];

function scan(): Exceptions {
  const out: Exceptions = { methods: {}, renders: {}, roots: {}, dom: {}, bridges: {}, flushes: {}, creates: {} };
  for (const file of sources(CLIENT).sort()) {
    const rel = relative(CLIENT, file).split("\\").join("/");
    const src = code(readFileSync(file, "utf8"));
    const methods = new Set<string>();
    for (const re of METHOD) for (const m of src.matchAll(re)) methods.add(m[1]!);
    if (methods.size > 0) out.methods[rel] = [...methods].sort();
    const render = renderCall(src);
    const renders = rel === ROOT_FILE ? 0 : [...src.matchAll(render)].length;
    if (renders > 0) out.renders[rel] = renders;
    const roots = rel === ROOT_FILE ? 0 : [...src.matchAll(/(?<![\w.$])createRoot\(/g)].length;
    if (roots > 0) out.roots[rel] = roots;
    const dom: Record<string, number> = {};
    for (const [name, re] of DOM) {
      const n = [...src.matchAll(re)].length;
      if (n > 0) dom[name] = n;
    }
    if (Object.keys(dom).length > 0) out.dom[rel] = dom;
    // クラス本体（class X から行頭の } まで）が DOM 要素生成やマウントを含んでいればブリッジクラスとみなす
    const bridges: string[] = [];
    for (const m of src.matchAll(/^(?:export\s+(?:default\s+)?)?class\s+(\w+)/gm)) {
      const end = src.indexOf("\n}\n", m.index);
      const body = src.slice(m.index, end < 0 ? undefined : end);
      const owns = /document\.createElement\(|^\s+(?:(?:private|public|protected|readonly)\s+)*\w+[!?]?\s*:\s*HTML\w*Element\b/m.test(body);
      if (owns || new RegExp(render.source).test(body)) bridges.push(m[1]!);
    }
    if (bridges.length > 0) out.bridges[rel] = bridges.sort();
    const flushes = flushCount(src);
    if (flushes > 0) out.flushes[rel] = flushes;
    const creates = [...src.matchAll(/\bdocument\.createElement\(/g)].length;
    if (creates > 0) out.creates[rel] = creates;
  }
  return out;
}

describe("制作画面の残っている命令の形（数を固定する）", () => {
  const actual = scan();
  if (process.env.UPDATE_SOLID_EXCEPTIONS === "1") writeFileSync(LIST, `${JSON.stringify(actual, null, 2)}\n`);
  const listed = JSON.parse(readFileSync(LIST, "utf8")) as Exceptions;

  it("走査で何か見つかる（走査が壊れて 0 件になっていない）", () => {
    expect(Object.keys(actual.bridges).length).toBeGreaterThan(0);
  });

  for (const key of ["methods", "renders", "roots", "dom", "bridges", "flushes", "creates"] as const) {
    it(`${key}: 一覧と同じ（増えたら直す・減ったら一覧も減らす）`, () => {
      expect(actual[key]).toEqual(listed[key]);
    });
  }
});
