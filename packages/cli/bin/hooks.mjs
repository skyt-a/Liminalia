// node:module の register 用モジュール解決フック。通常の解決に失敗したときのみ、CLI パッケージ側を起点に再解決する。
// - プロジェクトのプラグインから @liminalia/* を解決できない場合（プロジェクト側に node_modules が無い場合など）
// - CLI の依存パッケージ（vite など）を解決できない場合。npm 経由でインストールされた CLI は自身の node_modules 配下に依存を持つことがあり、
//   隣接するエンジンパッケージ（@liminalia/web の vite.config.ts など）や、Vite がプロジェクトの .liminalia/vite に生成する一時設定ファイルからは参照できない
import { readFileSync } from "node:fs";

let base = null;
let deps = new Set();

export function initialize(data) {
  base = data?.base ?? null;
  if (!base) return;
  try {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", base), "utf8"));
    deps = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.optionalDependencies ?? {})]);
  } catch {
    // package.json を読み込めない場合は @liminalia/* のみ再解決の対象にする
  }
}

/** モジュール指定子からパッケージ名を抽出する（例: "vite/dist/x" → "vite", "@a/b/c" → "@a/b"）。相対パス・絶対パス・URL スキーム（node: 等）は null を返す。 */
export function packageName(specifier) {
  if (/^(\.|\/|[a-z]+:)/i.test(specifier)) return null;
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (e) {
    const name = packageName(specifier);
    if (base && name && (name.startsWith("@liminalia/") || deps.has(name)) && e?.code === "ERR_MODULE_NOT_FOUND" && context.parentURL !== base) {
      return next(specifier, { ...context, parentURL: base });
    }
    throw e;
  }
}
