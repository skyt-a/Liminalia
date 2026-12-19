/** Studio 開発サーバーが import するもののブラウザ環境では実行されない node:* 組み込みモジュールのスタブ実装。 */
const unavailable = () => (): never => {
  throw new Error("この機能はブラウザ版では使えません");
};

// node:fs/promises（デスクトップ版のエージェント提案テストプレイでのみ使用）
export const open = unavailable();
export const constants = {};
// node:child_process
export const spawn = unavailable();
export const execFile = unavailable();
export const execFileSync = unavailable();
export const spawnSync = () => ({ status: 1, stdout: "", stderr: "" });
// node:os
export const homedir = () => "/home";
export const tmpdir = () => "/tmp";
export const userInfo = () => ({ username: "" });
// node:url
export const fileURLToPath = (u: string | URL) => String(u).replace(/^file:\/\//, "");
export const pathToFileURL = (p: string) => new URL(`file://${p}`);
// node:util
export const promisify =
  <T>(fn: (...args: never[]) => T) =>
  (...args: unknown[]) =>
    new Promise((resolve, reject) => (fn as unknown as (...a: unknown[]) => void)(...args, (e: unknown, v: unknown) => (e ? reject(e) : resolve(v))));
// node:zlib（クライアント側で gzip 圧縮を要求しないため呼ばれない）
export const gzip = (_d: unknown, _o: unknown, cb?: (e: unknown, v?: unknown) => void) => cb?.(new Error("この圧縮機能はブラウザ版では使えません"));
// node:module（標準プラグインの仮想パッケージは ../sw/backend.ts が /__packages/@liminalia/std に配置する）
export const createRequire = () => ({
  resolve: (spec: string) => `/__packages/${spec}`,
});
// node:stream
export const Readable = { fromWeb: unavailable() };
export default {};
