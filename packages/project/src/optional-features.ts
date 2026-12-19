import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * 以前公式プラグインとして分離されていた機能トークンの互換定義。
 * 標準コマンド、Studio 組み込み画面、CLI サブコマンドはすべて本体に統合されたため、現在は空オブジェクトとする。
 */

/** 本体へ統合済みの旧公式プラグイン ID 一覧（lim plugin install での案内用）。 */
export const RETIRED_BUILTIN_PLUGINS: ReadonlySet<string> = new Set([
  "std-adventure",
  "std-fx",
  "std-ui-modes",
  "std-cinematic",
  "store-commerce",
  "tyrano-backport",
  "psd-import",
  "studio-timeline",
  "voice-production",
  "review-collab",
  "screen-customizer",
  "i18n-toolkit",
  "debug-tools",
  "ci-testing",
  "publish-stores",
  "build-mobile",
]);

/** 任意パックに分けた標準コマンド（すべて本体標準に統合済みのため空）。 */
export const OPTIONAL_STD_COMMANDS: Readonly<Record<string, readonly string[]>> = {};

/** 任意プラグインで有効化する Studio の組み込み画面（すべて本体標準に統合済みのため空）。 */
export const OPTIONAL_STUDIO_VIEWS: Readonly<Record<string, string>> = {};

/** 任意プラグインで提供する CLI サブコマンド（すべて本体標準に統合済みのため空）。 */
export const OPTIONAL_CLI_COMMANDS: Readonly<Record<string, { plugin: string; feature: string }>> = {};

/** プロジェクトに入っているプラグイン群の package.json から liminalia.enables を集める。 */
export function enabledFeaturesFromPlugins(pluginDirs: readonly string[]): string[] {
  const out = new Set<string>();
  for (const dir of pluginDirs) {
    const pkgPath = join(dir, "package.json");
    if (!existsSync(pkgPath)) continue;
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { liminalia?: { enables?: unknown } };
      if (!Array.isArray(pkg.liminalia?.enables)) continue;
      for (const item of pkg.liminalia.enables) {
        if (typeof item === "string" && item.trim() !== "") out.add(item.trim());
      }
    } catch {
      // 読み取れない package.json は既存のプラグイン診断に委ねる
    }
  }
  return [...out].sort();
}

/** 標準コマンドが有効か（すべて本体標準に統合されたため常に true）。 */
export function isStdCommandEnabled(
  _commandName: string,
  _featureProfile?: "minimal" | "full",
  _enabled?: ReadonlySet<string>,
): boolean {
  return true;
}
