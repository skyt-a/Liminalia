import { execFileSync } from "node:child_process";

// 公式 Studio の macOS での配布工程専用。子プロセスへの環境の継承を絞る。
// 同じ OS ユーザーのファイルやキーチェーンへのアクセスを隔離するものではない。
const BASIC = ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE", "LC_MESSAGES"];
const BUILD = ["CI", "COREPACK_HOME", "PLAYWRIGHT_BROWSERS_PATH", "DEVELOPER_DIR", "SDKROOT"];
const API_KEY = ["LIMINALIA_NOTARY_KEY", "LIMINALIA_NOTARY_KEY_ID", "LIMINALIA_NOTARY_ISSUER"];
const APPLE_ID = ["LIMINALIA_NOTARY_APPLE_ID", "LIMINALIA_NOTARY_PASSWORD", "LIMINALIA_NOTARY_TEAM_ID"];

function pick(source, names) {
  const out = {};
  for (const name of names) {
    if (Object.hasOwn(source, name) && typeof source[name] === "string") out[name] = source[name];
  }
  return out;
}

/** gh の認証は gh だけに渡す。署名設定はどの工程にも環境変数で継承させない。 */
export function studioToolEnv(source, tool) {
  const env = pick(source, BASIC);
  if (tool === "gh") {
    return { ...env, ...pick(source, ["GH_CONFIG_DIR", "GH_PROMPT_DISABLED", source.GH_TOKEN ? "GH_TOKEN" : "GITHUB_TOKEN"]) };
  }
  if (tool === "build") return { ...env, ...pick(source, BUILD) };
  return env;
}

/** packages/cli/src/sign と同じ優先順。設定不足は補完せず、共通の検証でエラーにする。 */
export function studioSigningInput(source) {
  const set = (key) => typeof source[key] === "string" && source[key].trim() !== "";
  const names = [];
  if (set("LIMINALIA_MAC_SIGN_IDENTITY") && source.LIMINALIA_MAC_SIGN_IDENTITY.trim() !== "-") {
    names.push("LIMINALIA_MAC_SIGN_IDENTITY", "LIMINALIA_NOTARIZE");
    const mode = (source.LIMINALIA_NOTARIZE ?? "").trim().toLowerCase();
    if (["", "on", "true", "yes", "1"].includes(mode)) {
      if (set("LIMINALIA_NOTARY_PROFILE")) names.push("LIMINALIA_NOTARY_PROFILE");
      else names.push(...(API_KEY.some(set) ? API_KEY : APPLE_ID));
    }
  }
  if (set("LIMINALIA_WIN_SIGN_COMMAND")) names.push("LIMINALIA_WIN_SIGN_COMMAND");
  else if (set("LIMINALIA_WIN_PFX")) names.push("LIMINALIA_WIN_PFX", "LIMINALIA_WIN_PFX_PASSWORD", "LIMINALIA_OSSLSIGNCODE");
  return pick(source, names);
}

/** 標準入力の値や JSON パーサーのエラーの断片をログに含めない。
 * @returns {Record<string, string>} */
export function parseStudioSigningInput(text) {
  const invalid = "Studio の署名設定を読み込めませんでした";
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    // 入力に秘密が含まれうるため、JSON の解析エラーは公開しない。
    throw new Error(invalid);
  }
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.values(value).some((v) => typeof v !== "string")) throw new Error(invalid);
  const selected = studioSigningInput(value);
  if (Object.keys(value).length !== Object.keys(selected).length) throw new Error(invalid);
  return selected;
}

/** カスタムコマンドには PFX・公証設定を継承させない。通常の studio:package は従来どおり。
 * @returns {Record<string, string | undefined>} */
export function studioWindowsSignEnv(base, settings, signer) {
  if (!settings) return base;
  if (!signer || signer.kind === "command") return studioToolEnv(base, "sign");
  return { [signer.passwordEnv]: settings[signer.passwordEnv] };
}

/** 署名設定をコマンドライン・ファイル・pnpm・子プロセスの環境に置かない。 */
export function studioPackageInvocation(source, version, publish, updateUrl, publicKey, reportUrl) {
  const env = {
    ...studioToolEnv(source, "build"),
    ...pick(source, ["LIMINALIA_INSTALLER"]),
    LIMINALIA_STUDIO_LOCAL_IDENTITY: "-",
    LIMINALIA_STUDIO_UPDATE_URL: updateUrl,
    LIMINALIA_STUDIO_UPDATE_PUBLIC_KEY: publicKey,
    LIMINALIA_STUDIO_REPORT_URL: reportUrl,
  };
  const args = ["all", "--version", version, "--no-install"];
  if (!publish) return { command: "pnpm", args: ["run", "studio:package", ...args], options: { env, stdio: "inherit" } };
  return {
    publish: true,
    command: process.execPath,
    args: ["--import", "tsx", "packages/studio-desktop/scripts/package.ts", ...args, "--release-signing-stdin"],
    // 署名ツール・依存先が直接書く出力も公開ログへは送らない。
    options: { env, input: JSON.stringify(studioSigningInput(source)), stdio: ["pipe", "ignore", "ignore"] },
  };
}

// 子から受け取るのは終了コードだけ。資格情報を含みうるツールの出力や例外を組み立て直さない。
export const SIGNING_ERRORS = Object.freeze({
  settings: { status: 41, message: "配布用の設定を確認できません。署名の指定と更新情報の設定を確認してください。" },
  identity: { status: 42, message: "Mac の署名に必要な証明書か公証の設定を確認できません。" },
  mac: { status: 43, message: "Mac 版に署名できませんでした。証明書と署名用の設定を確認してください。" },
  notary: { status: 44, message: "Mac 版の公証を完了できませんでした。公証の設定と Apple 側の処理状況を確認してください。" },
  windows: { status: 45, message: "Windows 本体に署名できませんでした。署名の設定とツールを確認してください。" },
  installer: { status: 46, message: "Windows インストーラーに署名できませんでした。署名の設定とツールを確認してください。" },
});

export function runStudioPackage(pack, cwd, run = execFileSync) {
  const execute = () => run(pack.command, pack.args, { cwd, ...pack.options });
  if (!pack.publish) return execute();
  try {
    return execute();
  } catch (e) {
    const failure = Object.values(SIGNING_ERRORS).find(({ status }) => status === e?.status);
    throw new Error(failure?.message ?? "配布用のアプリを作れませんでした。公開せずに studio:release --dry-run でビルドを確認してください。");
  }
}
