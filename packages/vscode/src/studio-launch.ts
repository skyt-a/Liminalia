import { isAbsolute, join, relative, resolve } from "node:path";

/**
 * 「ここからテストプレイ」実行時にプロジェクトを開いている Studio がない場合の起動コマンド解決（VS Code API 非依存、extension.ts から使用）。
 * npm レジストリから外部パッケージを勝手に取得しないよう npx は使用せず、以下の優先順で探索する:
 * - lim CLI: 設定 liminalia.lim（lim.mjs 等のスクリプトなら Node.js 経由で起動） → プロジェクト内 node_modules の @liminalia/cli
 * - デスクトップ版 Studio: 設定 liminalia.studioApp → 標準インストール先（macOS の /Applications・~/Applications、Windows の %LOCALAPPDATA%\\Programs・Program Files）
 * 未信頼ワークスペースではプロジェクト配下の lim（node_modules やプロジェクト内パスを指す設定）を実行せず、起動する lim studio にも制限モード
 * （LIMINALIA_RESTRICTED=1、プロジェクトプラグインの読み込み無効化）を適用する。
 */

/** プロセス起動パラメータ。lim CLI は統合ターミナルで起動し、デスクトップ版 Studio はターミナルを介さずプロジェクトパスを渡して直接起動する。 */
export interface Launch {
  command: string;
  args: string[];
  /** 追加の環境変数（VS Code 内蔵 Node.js で lim を動かす際の ELECTRON_RUN_AS_NODE など）。 */
  env?: Record<string, string>;
}

export interface LaunchContext {
  root: string;
  /** 設定 liminalia.lim の値（空文字列なら自動探索）。 */
  limSetting: string;
  /** 設定 liminalia.studioApp の値（空文字列なら自動探索）。 */
  appSetting: string;
  /** 設定 liminalia.node の値（空文字列なら VS Code 内蔵 Node.js として execPath を ELECTRON_RUN_AS_NODE=1 で使用）。 */
  node: string;
  execPath: string;
  platform: NodeJS.Platform;
  home: string;
  env: Readonly<Record<string, string | undefined>>;
  exists: (path: string) => boolean;
  /** ワークスペースが信頼されているか（vscode.workspace.isTrusted。省略時は信頼済みとして扱う）。 */
  trusted?: boolean;
}

/** デスクトップ版 Studio のアプリケーション名（packages/studio-desktop の productName）。 */
export const STUDIO_APP_NAME = "Liminalia Studio";

const expand = (path: string, c: LaunchContext) => {
  const home = path.replace(/^~(?=$|[/\\])/, c.home);
  return isAbsolute(home) ? home : resolve(c.root, home);
};

/** Node.js 経由で lim の JS/TS エントリスクリプトを実行する起動パラメータを組み立てる。 */
function viaNode(script: string, c: LaunchContext, args: readonly string[]): Launch {
  if (c.node !== "") return { command: c.node, args: [script, ...args] };
  return { command: c.execPath, args: [script, ...args], env: { ELECTRON_RUN_AS_NODE: "1" } };
}

/** 未信頼ワークスペースの場合、プロジェクトプラグインを読み込まない制限モード（LIMINALIA_RESTRICTED=1）を付与する。 */
function restrict(launch: Launch, c: LaunchContext): Launch {
  return c.trusted === false ? { ...launch, env: { ...(launch.env ?? {}), LIMINALIA_RESTRICTED: "1" } } : launch;
}

/** lim CLI を指定引数 args で実行する起動パラメータを解決する（見つからなければ null。lim studio とシナリオテストの lim test で共通使用）。 */
export function limCommand(c: LaunchContext, args: readonly string[]): Launch | null {
  if (c.limSetting.trim() !== "") {
    const path = expand(c.limSetting.trim(), c);
    // 未信頼ワークスペースではプロジェクトディレクトリ配下にある lim 実行ファイル・スクリプトを起動しない
    if (c.trusted === false && !relative(c.root, path).startsWith("..") && !isAbsolute(relative(c.root, path))) return null;
    return restrict(/\.(?:mjs|cjs|js|ts)$/i.test(path) ? viaNode(path, c, args) : { command: path, args: [...args] }, c);
  }
  if (c.trusted === false) return null;
  const local = join(c.root, "node_modules", "@liminalia", "cli", "bin", "lim.mjs");
  return c.exists(local) ? viaNode(local, c, args) : null;
}

/** lim studio の起動パラメータを解決する（見つからなければ null）。 */
export function limLaunch(c: LaunchContext): Launch | null {
  return limCommand(c, ["studio", "."]);
}

/** デスクトップ版 Studio の実行ファイルまたは .app バンドルのパスを探す（見つからなければ null）。 */
export function findStudioApp(c: LaunchContext): string | null {
  if (c.appSetting.trim() !== "") {
    const path = expand(c.appSetting.trim(), c);
    return c.exists(path) ? path : null;
  }
  const candidates =
    c.platform === "darwin"
      ? [join("/Applications", `${STUDIO_APP_NAME}.app`), join(c.home, "Applications", `${STUDIO_APP_NAME}.app`)]
      : c.platform === "win32"
        ? [c.env.LOCALAPPDATA, c.env.ProgramFiles].filter((d): d is string => !!d).map((d) => join(d, ...(d === c.env.LOCALAPPDATA ? ["Programs"] : []), STUDIO_APP_NAME, `${STUDIO_APP_NAME}.exe`))
        : [];
  return candidates.find((p) => c.exists(p)) ?? null;
}

/** デスクトップ版 Studio でプロジェクトを開く起動パラメータを返す（macOS は open -a、他 OS は実行ファイルにプロジェクトディレクトリを渡す。起動済みインスタンスがあればそちらで開く）。 */
export function appLaunch(c: LaunchContext): Launch | null {
  const app = findStudioApp(c);
  if (!app) return null;
  if (c.platform === "darwin" && app.endsWith(".app")) return { command: "open", args: ["-a", app, c.root] };
  return { command: app, args: [c.root] };
}
