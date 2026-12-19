/**
 * テストや開発時にデスクトップ版 Studio を起動する際の環境変数を構築する（親プロセスの環境変数を引き継ぎ extra をマージ）。
 * Electron ベースのターミナル（VS Code 等）から起動すると ELECTRON_RUN_AS_NODE が設定されていることがあり、
 * そのまま渡すとアプリが Node.js モードで起動して GUI が立ち上がらないため除外する（Studio は RunAsNode Fuse を有効にしているため）。
 */
export function appEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== "ELECTRON_RUN_AS_NODE") env[k] = v;
  return { ...env, ...extra };
}
