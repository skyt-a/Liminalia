// 各章・各言語で CLI の起動と TypeScript の読み込みを繰り返さず、同じコマンド実装を順に呼ぶ。
// CLI と同じ解決フックを使い、作業用の一時ディレクトリからもプラグインの依存を解決する。
import { register } from "node:module";
import { register as registerTsx } from "tsx/esm/api";

registerTsx();
register("../../packages/cli/bin/hooks.mjs", import.meta.url, { data: { base: new URL("../../packages/cli/src/main.ts", import.meta.url).href } });
export const { runNew } = await import("../../packages/cli/src/commands/new.ts");
const { compareDiagnostics, inEnglish, projectCheck, runCheck } = await import("../../packages/cli/src/commands/check.ts");
export { runCheck };

/** lim check --json と同じ順・言語の診断を返す。生成し直したシナリオを毎回読み直す。 */
export async function diagnostics(dir) {
  const { loadContext } = await import("../../packages/cli/src/context.ts");
  const { outputLanguage } = await import("../../packages/cli/src/output-language.ts");
  const { diagnostics } = projectCheck(await loadContext(dir));
  diagnostics.sort(compareDiagnostics);
  return outputLanguage() === "en" ? diagnostics.map(inEnglish) : diagnostics;
}
