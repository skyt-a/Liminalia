import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";
import type { Plugin } from "vite";

/**
 * Studio クライアントの `.tsx`（Solid 2 JSX）を DOM 構築コードへ変換する専用 Vite プラグイン。
 * 開発サーバー（`packages/web/vite.config.ts`）・スマホ版ビルド（`packages/studio-mobile/scripts/build.ts`）・テスト（`vitest.config.ts`）で共用する。
 * - `@solidjs/compiler` を直接呼び出して JSX のみを変換し、残った TypeScript 型注釈は後続の Vite（Oxc）に処理させる（`enforce: "pre"`）。
 *   公式の `@solidjs/vite-plugin` はプレイヤー画面を含む全環境に SSR やグローバル export 条件・計測コードを注入するため使用しない。
 * - 変換対象は Studio クライアント（`src/client/` 配下）の `.tsx` のみに限定し、作品プラグインやゲーム本体の `.tsx` には干渉しない。
 * - 素の DOM コンポーネント内の `stopPropagation` でイベントが遮断されないよう、document へのイベント委譲は無効化する（`delegateEvents: false`）。
 */
// 公開 npm 版には `src/client` が同梱されないため、ここでは変換対象判定用のディレクトリプレフィックスのみを算出する
const CLIENT = join(import.meta.dirname, "client") + sep;

/**
 * Solid の開発用ランタイム（リアクティブ警告あり・低速）を使用するか判定する。
 * モノレポ上でソースから Studio を動かしている場合のみ有効にし、配布アプリや npm 導入環境（`node_modules` 配下）では本番用ランタイムを使う（`LIMINALIA_STUDIO_SOLID_DEV=1/0` で明示指定も可）。
 */
export function solidDevByDefault(): boolean {
  const env = process.env.LIMINALIA_STUDIO_SOLID_DEV;
  if (env === "1" || env === "0") return env === "1";
  return !normal(CLIENT).includes("/node_modules/");
}

type Transform = (code: string, options: Record<string, unknown>) => { code: string; map?: string | null };
let compiler: Transform | null = null;

/** `@solidjs/compiler`（ネイティブバイナリを含む）は Studio の `.tsx` を初回変換する時点で遅延ロードし、通常のゲーム開発・ビルド時には読み込まない。 */
function compile(): Transform {
  compiler ??= (createRequire(import.meta.url)("@solidjs/compiler") as { transform: Transform }).transform;
  return compiler;
}

/** Vite と配布アプリの esbuild で同じ Solid の DOM・イベント設定を使う。 */
export function compileStudioTsx(code: string, filename: string, dev: boolean, sourceMap: boolean) {
  return compile()(code, { filename, generate: "dom", dev, delegateEvents: false, sourceMap });
}

/** Studio のエントリは公開プレイヤーの `index.html` からは辿れないため、遅延検出による再バンドルを防ぐようエディタ依存パッケージを事前最適化する。 */
function optimizedStudioDeps(): string[] {
  const pkg = JSON.parse(readFileSync(join(import.meta.dirname, "../package.json"), "utf8")) as { dependencies: Record<string, string> };
  const editor = Object.keys(pkg.dependencies).filter((name) => name.startsWith("@codemirror/") || name.startsWith("@lezer/"));
  return ["solid-js", "@solidjs/web", ...editor];
}

export function studioSolid(options: { dev?: boolean } = {}): Plugin {
  let dev = options.dev ?? solidDevByDefault();
  return {
    name: "liminalia-studio-solid",
    enforce: "pre",
    config(_config, env) {
      // 本番ビルド（スマホ版バンドル等）では常に本番用ランタイムを使用する
      if (options.dev === undefined && env.command === "build") dev = false;
      return {
        // プロジェクト側の `node_modules` と重複ロードされないよう Solid 系パッケージを dedupe し、非 dev モードでは開発サーバー上でも本番ビルドへエイリアスする
        resolve: { dedupe: ["solid-js", "@solidjs/web", "@solidjs/signals"], ...(dev || env.command === "build" ? {} : { alias: solidAliases(false) }) },
        optimizeDeps: { include: optimizedStudioDeps() },
        // Studio の `main.ts` 側で Solid の開発警告を `console.error` へ転送するかどうかを切り替えるビルド定数
        define: { __LIMINALIA_SOLID_DEV__: JSON.stringify(dev) },
      };
    },
    transform(code, id) {
      const file = id.split("?")[0] ?? id;
      if (!file.endsWith(".tsx") || !normal(file).startsWith(normal(CLIENT))) return null;
      const out = compileStudioTsx(code, file, dev, true);
      return { code: out.code, map: out.map ?? null };
    },
  };
}

/** パス比較用にスラッシュ区切りへ正規化し、Windows のドライブレターを小文字に統一する。 */
function normal(path: string): string {
  const p = path.replaceAll("\\", "/");
  return sep === "\\" || /^[a-zA-Z]:\//.test(p) ? p.toLowerCase() : p;
}

/**
 * Node 上で動く Vitest 環境で Solid のブラウザ向けランタイムを解決させるためのエイリアス設定。
 * デフォルトの Node 解決ではサーバー用（SSR）ビルドが選ばれて DOM 操作が動作しないため、`server.deps.inline` と組み合わせてブラウザ版へ統一する。
 */
/** Solid 関連パッケージの各サブパスエクスポートに対して、ブラウザ向け開発版（dev）または本番版ファイルを指す Vite alias 配列を生成する。 */
export function solidAliases(dev: boolean): { find: RegExp; replacement: string }[] {
  const require = createRequire(import.meta.url);
  const alias: { find: RegExp; replacement: string }[] = [];
  for (const name of ["solid-js", "@solidjs/web", "@solidjs/signals"]) {
    // `require.resolve` で解決されたエントリファイルから遡ってパッケージルートの `package.json` ディレクトリを特定する
    let dir = dirname(require.resolve(name));
    while (!existsSync(join(dir, "package.json")) || JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).name !== name) dir = dirname(dir);
    const exports = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).exports as Record<string, unknown>;
    for (const [sub, exp] of Object.entries(exports)) {
      const target = pick(exp, dev ? ["browser", "development", "import", "default"] : ["browser", "import", "default"]);
      if (!target || sub.includes("*")) continue;
      const spec = sub === "." ? name : `${name}/${sub.slice(2)}`;
      alias.push({ find: new RegExp(`^${spec.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}$`), replacement: join(dir, target) });
    }
  }
  return alias;
}

/** Vitest 用の Solid ブラウザランタイム解決設定（`alias` と `server.deps.inline` パターン）を返す。 */
export function solidTestConfig(): { alias: { find: RegExp; replacement: string }[]; inline: RegExp[] } {
  return { alias: solidAliases(true), inline: [/[\\/]solid-js[\\/]/, /[\\/]@solidjs[\\/]/] };
}

/** `package.json` の `exports` 条件オブジェクトから優先キー順（`keys`）に一致するエントリパスを再帰検索する。 */
function pick(exp: unknown, keys: readonly string[]): string | null {
  if (typeof exp === "string") return exp;
  if (!exp || typeof exp !== "object") return null;
  const e = exp as Record<string, unknown>;
  for (const key of keys) if (key in e) return pick(e[key], keys);
  return null;
}
