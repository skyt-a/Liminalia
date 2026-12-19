import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, resolve } from "node:path";

/**
 * プロジェクトのプラグインや外部コマンドを実行しない制限モード判定と、プロジェクトに含まれる実行可能コードの一覧抽出。
 *
 * 自身のプロジェクトを編集する通常の利用では起動ごとの信頼確認ダイアログは出さず、ユーザーが明示的に指定した場合のみ制限モードとする
 * （CLI の --restricted、環境変数 LIMINALIA_RESTRICTED=1、VS Code の未信頼ワークスペース起動時に studio-launch.ts が設定する LIMINALIA_RESTRICTED=1）。
 * 制限モードではカスタムプラグインを読み込まず（標準コマンドのみ有効）、ビルド出力を停止する。全ツールが通る loadProject が restrictedFromEnv で判定する。
 * 実行可能コード一覧（projectCode）は、外部 URL のテンプレートから新規作成する際（lim new --from）の事前確認表示に使用する。
 */

/** プロジェクトを開く・ビルドする際に実行される外部コードまたはコマンド項目。 */
export interface ProjectCode {
  /** plugin: プラグイン、sign: Windows 版の署名コマンド、wrap: Windows 版実行ファイルのラッパーコマンド、store: デスクトップ版ストアアダプタ。 */
  kind: "plugin" | "sign" | "wrap" | "store";
  /** liminalia.json に記述された指定値（プラグイン指定、コマンド文字列、モジュールパス）。 */
  name: string;
  /** プラグインが持つエントリポイント一覧（commands、web、import、studio、studio-server。読み取れない場合は空配列）。 */
  entries?: string[];
}

/** プラグインの公開エントリポイント名一覧。 */
export const PLUGIN_ENTRIES = ["commands", "web", "import", "studio", "studio-server"] as const;

/** liminalia.json のうち実行コードや外部コマンドを指定可能なフィールド群。 */
interface CodeConfig {
  plugins?: unknown;
  import?: { tyrano?: { profile?: unknown } };
  build?: { windows?: { sign?: { command?: unknown }; wrap?: unknown }; store?: { desktop?: { module?: unknown } } };
}

function readConfig(root: string): CodeConfig | null {
  try {
    return JSON.parse(readFileSync(join(root, "liminalia.json"), "utf8")) as CodeConfig;
  } catch {
    // liminalia.json が読み取れない場合は設定上の実行コードなしとして扱う（設定エラー自体は読み込み側で報告する）
    return null;
  }
}

/** プラグイン指定からディレクトリパスを解決する（"./x" や絶対パスはプロジェクト基準、それ以外はパッケージ名解決。未検出なら null）。 */
function pluginDir(root: string, spec: string): string | null {
  if (spec.startsWith(".") || isAbsolute(spec)) return resolve(root, spec);
  try {
    return dirname(createRequire(join(root, "package.json")).resolve(`${spec}/package.json`));
  } catch {
    // 未検出のプラグインは実行コード一覧に含めない（エラー自体は読み込み側で報告する）
    return null;
  }
}

/** プラグインの package.json の exports に定義されているエントリ名一覧を返す（読み取れなければ空配列）。 */
function pluginEntries(dir: string | null): string[] {
  if (!dir || !existsSync(join(dir, "package.json"))) return [];
  try {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { exports?: Record<string, unknown> };
    return PLUGIN_ENTRIES.filter((e) => pkg.exports?.[`./${e}`] !== undefined);
  } catch {
    // package.json が無いか読み取れない場合はエントリなしとして扱う
    return [];
  }
}

const words = (v: unknown): string | null => (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string") ? v.join(" ") : null);

/** プロジェクトを開く・ビルドする際に実行されるコード・コマンド一覧を返す（liminalia.json が読み取れなければ空配列。config 渡しで再読み取りを省略可能）。 */
export function projectCode(root: string, config: CodeConfig | null = readConfig(root)): ProjectCode[] {
  if (!config) return [];
  const out: ProjectCode[] = [];
  const plugins = Array.isArray(config.plugins) ? config.plugins.filter((p): p is string => typeof p === "string") : [];
  for (const spec of plugins) out.push({ kind: "plugin", name: spec, entries: pluginEntries(pluginDir(root, spec)) });
  // TyranoScript インポート用プロファイル（import.tyrano.profile）は plugins 未記載でも実行対象として含める
  const profile = config.import?.tyrano?.profile;
  if (typeof profile === "string" && profile !== "" && !plugins.includes(profile)) out.push({ kind: "plugin", name: profile, entries: pluginEntries(pluginDir(root, profile)) });
  const sign = words(config.build?.windows?.sign?.command);
  if (sign) out.push({ kind: "sign", name: sign });
  const wrap = words(config.build?.windows?.wrap);
  if (wrap) out.push({ kind: "wrap", name: wrap });
  const store = config.build?.store?.desktop?.module;
  if (typeof store === "string" && store !== "") out.push({ kind: "store", name: store });
  return out;
}

const ENTRY_LABEL: Record<string, readonly [string, string]> = {
  commands: ["独自の命令", "custom commands"],
  web: ["描画", "rendering"],
  import: ["取り込み", "import"],
  studio: ["Studio の画面", "Studio panels"],
  "studio-server": ["Studio のサーバー", "Studio server"],
};

/** 実行コード項目を人間向けの 1 行テキストに整形する（lim new --from の確認表示用）。 */
export function projectCodeLine(c: ProjectCode, language: "ja" | "en" = "ja"): string {
  const en = language === "en";
  switch (c.kind) {
    case "plugin": {
      const entries = (c.entries ?? []).map((e) => ENTRY_LABEL[e]?.[en ? 1 : 0] ?? e);
      return en ? `Plugin ${c.name}${entries.length > 0 ? ` (${entries.join(", ")})` : ""}` : `プラグイン ${c.name}${entries.length > 0 ? `（${entries.join("、")}）` : ""}`;
    }
    case "sign":
      return en ? `Windows signing command: ${c.name}` : `Windows 版の署名のコマンド: ${c.name}`;
    case "wrap":
      return en ? `Command that wraps the Windows executable: ${c.name}` : `Windows 版の実行ファイルを包むコマンド: ${c.name}`;
    case "store":
      return en ? `Desktop store module: ${c.name}` : `デスクトップ版のストア連携モジュール: ${c.name}`;
  }
}

/** 環境変数から制限モードを有効にするか判定する（LIMINALIA_RESTRICTED=1 のみ true。CLI の --restricted もこの変数を設定する）。 */
export function restrictedFromEnv(env: Readonly<Record<string, string | undefined>> = (typeof process === "undefined" ? undefined : process.env) ?? {}): boolean {
  return env.LIMINALIA_RESTRICTED === "1";
}

/** 制限モード時にプラグイン読み込みをスキップした理由メッセージ（Studio の上部バーと CLI 警告で共通）。 */
export const RESTRICTED_PLUGIN_MESSAGE = "制限付きで開いているので、プラグインのコードを動かしません";
