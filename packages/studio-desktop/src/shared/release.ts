/**
 * エクスポート画面に表示する配布前チェック項目（バージョン、アイコン、コード署名）の状態判定ロジック（クリックで Studio の該当設定欄へ遷移）。
 *
 * コード署名の解決優先順は `lim build`（packages/cli/src/sign/mac.ts および windows.ts）と同じく環境変数 → liminalia.json の順とする
 * （メインプロセスはエンジン本体を読み込まないため独立実装し、test/release.test.ts で `lim build` との一致を検証。外部署名ツールの導入有無はビルド実行時に検証）。
 */

type Env = Record<string, string | undefined>;

/** コード署名の設定状態（off: 署名なし／macOS は ad-hoc 署名、on: 署名有効、problem: ビルドエラーになる設定不備あり）。 */
export type SigningState = { state: "off" } | { state: "on"; notarize: boolean; via: "identity" | "pfx" | "command" } | { state: "problem"; detail: string };

export interface ReleaseInfo {
  /** liminalia.json の version（未設定時は null、ビルド時は `1.0.0` が適用される）。 */
  version: string | null;
  /** build.icon の設定パス（プロジェクト相対）とファイルの実在有無。 */
  icon: { path: string | null; found: boolean };
  /** macOS 版の署名設定状態（macOS ホスト上でのみ判定）。 */
  mac?: SigningState;
  windows: SigningState;
}

interface ReleaseConfig {
  version?: unknown;
  build?: {
    icon?: unknown;
    mac?: { signIdentity?: unknown; notarize?: unknown; notaryProfile?: unknown };
    windows?: { sign?: { pfx?: unknown; command?: unknown; passwordEnv?: unknown } };
  };
}

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** Apple 公証の認証情報（キーチェーンプロファイル、App Store Connect API キー、または Apple ID 一式）が揃っているか検証する（不足時はエラー理由文字列を返す）。 */
function notary(cfg: ReleaseConfig["build"], env: Env): boolean | string {
  const v = (name: string) => (env[name] ?? "").trim();
  if (v("LIMINALIA_NOTARY_PROFILE") || text(cfg?.mac?.notaryProfile)) return true;
  for (const names of [
    ["LIMINALIA_NOTARY_KEY", "LIMINALIA_NOTARY_KEY_ID", "LIMINALIA_NOTARY_ISSUER"],
    ["LIMINALIA_NOTARY_APPLE_ID", "LIMINALIA_NOTARY_PASSWORD", "LIMINALIA_NOTARY_TEAM_ID"],
  ]) {
    const missing = names.filter((n) => v(n) === "");
    if (missing.length === 0) return true;
    if (missing.length < names.length) return missing.join(", ");
  }
  return false;
}

function envBool(v: string | undefined): boolean | undefined {
  const s = (v ?? "").trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(s)) return true;
  if (["0", "false", "no", "off"].includes(s)) return false;
  return undefined;
}

/** macOS 版のコード署名設定状態を判定する（signIdentity が未指定または `"-"` の場合は `off`）。 */
export function macSigningState(cfg: ReleaseConfig["build"], env: Env): SigningState {
  const identity = (env.LIMINALIA_MAC_SIGN_IDENTITY ?? text(cfg?.mac?.signIdentity)).trim();
  if (identity === "" || identity === "-") return { state: "off" };
  const wanted = envBool(env.LIMINALIA_NOTARIZE) ?? (cfg?.mac?.notarize === false ? false : true);
  if (!wanted) return { state: "on", notarize: false, via: "identity" };
  const n = notary(cfg, env);
  if (typeof n === "string") return { state: "problem", detail: n };
  return { state: "on", notarize: n, via: "identity" };
}

/** Windows 版のコード署名設定状態を判定する（外部署名コマンド、または PFX 証明書ファイル＋パスワード環境変数の有無を検証）。 */
export function windowsSigningState(cfg: ReleaseConfig["build"], root: string, env: Env, exists: (path: string) => boolean): SigningState {
  const sign = cfg?.windows?.sign;
  const commandEnv = (env.LIMINALIA_WIN_SIGN_COMMAND ?? "").trim();
  const command = commandEnv ? [commandEnv] : Array.isArray(sign?.command) ? sign.command.map(String) : [];
  if (command.length > 0) return command.some((a) => a.includes("{file}")) ? { state: "on", notarize: false, via: "command" } : { state: "problem", detail: "{file}" };
  const pfx = (env.LIMINALIA_WIN_PFX ?? text(sign?.pfx)).trim();
  if (!pfx) return { state: "off" };
  const full = /^([a-zA-Z]:[\\/]|[\\/])/.test(pfx) ? pfx : `${root.replace(/[\\/]+$/, "")}/${pfx}`;
  if (!exists(full)) return { state: "problem", detail: pfx };
  const passwordEnv = text(sign?.passwordEnv) || "LIMINALIA_WIN_PFX_PASSWORD";
  if (env[passwordEnv] === undefined) return { state: "problem", detail: passwordEnv };
  return { state: "on", notarize: false, via: "pfx" };
}

/** エクスポート画面の「バージョン」「アイコン」「署名」欄に表示する ReleaseInfo を構築する。 */
export function releaseInfo(config: unknown, root: string, o: { env: Env; mac: boolean; exists: (path: string) => boolean }): ReleaseInfo {
  const cfg = (config && typeof config === "object" ? config : {}) as ReleaseConfig;
  const version = text(cfg.version) || null;
  const iconPath = text(cfg.build?.icon) || null;
  const icon = { path: iconPath, found: iconPath !== null && o.exists(/^([a-zA-Z]:[\\/]|[\\/])/.test(iconPath) ? iconPath : `${root.replace(/[\\/]+$/, "")}/${iconPath}`) };
  return { version, icon, ...(o.mac ? { mac: macSigningState(cfg.build, o.env) } : {}), windows: windowsSigningState(cfg.build, root, o.env, o.exists) };
}

/**
 * ビルドプロセスの出力行配列から警告行（`lim check` の `warning` 診断およびビルド時の `警告: ` 行）を集計する。
 * `警告: ほか N 件` は件数に N を加算し、items には言語変換前の元テキスト行を格納する。
 */
export function exportWarnings(lines: readonly string[]): { count: number; items: string[] } {
  const items: string[] = [];
  let count = 0;
  for (const raw of lines) {
    const line = raw.trim();
    const more = /^警告: ほか (\d+) 件$/.exec(line);
    if (more) {
      count += Number(more[1]);
      continue;
    }
    if (/^警告: /.test(line) || /^\S+:\d+(?::\d+)? warning \[[\w-]+\] /.test(line)) {
      count++;
      items.push(line);
    }
  }
  return { count, items };
}
