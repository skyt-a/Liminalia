// Node.js モジュール解決フック（node:module の register 用）。プロジェクトのプラグインから @liminalia/* パッケージを解決できなかった場合のみ、
// アプリ内蔵のディレクトリ（このファイルの配置先）を起点に再解決する。それ以外のモジュール解決には介入しない。
let base = null;

export function initialize(data) {
  base = data?.base ?? null;
}

export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (e) {
    if (base && specifier.startsWith("@liminalia/") && e?.code === "ERR_MODULE_NOT_FOUND" && context.parentURL !== base) {
      return next(specifier, { ...context, parentURL: base });
    }
    throw e;
  }
}
