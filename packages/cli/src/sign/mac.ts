import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { ProjectConfig } from "@liminalia/project";

/**
 * macOS 版配布用のコード署名と公証（Notarization）モジュール（`build.mac`）。
 *
 * - 署名 ID（環境変数 `LIMINALIA_MAC_SIGN_IDENTITY` → `build.mac.signIdentity`）が未指定の場合は従来のアドホック署名を行う
 * - 指定時は `@electron/osx-sign` を用い、内側のバイナリ（Helper アプリ、Framework、ネイティブライブラリ）から順に Hardened Runtime・entitlements・タイムスタンプ付きで署名する
 * - 公証用の認証情報（`notarytool` のキーチェーンプロファイル、App Store Connect API キー、または Apple ID + アプリ用パスワード）が設定されていれば、zip 化して `notarytool` に送信し、承認後にチケットを staple する
 */

type MacConfig = NonNullable<NonNullable<ProjectConfig["build"]>["mac"]>;
type Env = Record<string, string | undefined>;

/** Apple 公証サービス（`notarytool`）の認証情報。 */
export type NotaryCredentials =
  | { kind: "profile"; profile: string }
  | { kind: "api-key"; key: string; keyId: string; issuer: string }
  | { kind: "apple-id"; appleId: string; password: string; teamId: string };

export interface MacSigning {
  /** コード署名証明書の名義（`"Developer ID Application: …"`）または SHA-1 フィンガープリント。 */
  identity: string;
  /** カスタム entitlements plist のファイルパス（null の場合はビルド時に既定の内容を生成）。 */
  entitlements: string | null;
  /** 公証の認証情報（null の場合はコード署名のみ実行）。 */
  notary: NotaryCredentials | null;
}

/**
 * macOS ビルド用の署名・公証設定を解決する。署名 ID が未指定または `"-"`（アドホック署名）の場合は null を返す。
 * 公証の認証情報が一部のみ指定されている場合（API キー ID のみ等）は設定不備として例外を投げる。
 */
export function macSigning(cfg: MacConfig | undefined, root: string, env: Env = process.env): MacSigning | null {
  const identity = (env.LIMINALIA_MAC_SIGN_IDENTITY ?? cfg?.signIdentity ?? "").trim();
  if (identity === "" || identity === "-") return null;
  const entitlements = cfg?.entitlements ? resolve(root, cfg.entitlements) : null;
  const notarize = envBool(env.LIMINALIA_NOTARIZE) ?? cfg?.notarize ?? true;
  return { identity, entitlements, notary: notarize ? notaryCredentials(cfg, env) : null };
}

function envBool(v: string | undefined): boolean | undefined {
  const s = (v ?? "").trim().toLowerCase();
  if (s === "") return undefined;
  if (["1", "true", "yes", "on"].includes(s)) return true;
  if (["0", "false", "no", "off"].includes(s)) return false;
  throw new Error("LIMINALIA_NOTARIZE には true か false を指定してください");
}

/**
 * 公証の認証情報を解決する。キーチェーンプロファイル（`LIMINALIA_NOTARY_PROFILE` → `build.mac.notaryProfile`）、
 * App Store Connect API キー（`LIMINALIA_NOTARY_KEY` / `_KEY_ID` / `_ISSUER`）、
 * Apple ID（`LIMINALIA_NOTARY_APPLE_ID` / `_PASSWORD` / `_TEAM_ID`）の優先順で探索し、いずれも未設定なら null を返す。
 */
export function notaryCredentials(cfg: MacConfig | undefined, env: Env = process.env): NotaryCredentials | null {
  const v = (name: string) => (env[name] ?? "").trim();
  const profile = v("LIMINALIA_NOTARY_PROFILE") || (cfg?.notaryProfile ?? "").trim();
  if (profile) return { kind: "profile", profile };
  const group = (names: string[], what: "api-key" | "apple-id") => {
    const values = names.map(v);
    if (values.every((x) => x === "")) return null;
    const missing = names.filter((_, i) => values[i] === "");
    if (missing.length > 0) {
      const all = names.join("、");
      const lacking = missing.join("、");
      throw new Error(what === "api-key" ? `公証の API キーには ${all} のすべてが要ります（${lacking} がありません）` : `公証の Apple ID には ${all} のすべてが要ります（${lacking} がありません）`);
    }
    return values;
  };
  const key = group(["LIMINALIA_NOTARY_KEY", "LIMINALIA_NOTARY_KEY_ID", "LIMINALIA_NOTARY_ISSUER"], "api-key");
  if (key) return { kind: "api-key", key: key[0]!, keyId: key[1]!, issuer: key[2]! };
  const apple = group(["LIMINALIA_NOTARY_APPLE_ID", "LIMINALIA_NOTARY_PASSWORD", "LIMINALIA_NOTARY_TEAM_ID"], "apple-id");
  if (apple) return { kind: "apple-id", appleId: apple[0]!, password: apple[1]!, teamId: apple[2]! };
  return null;
}

/** `notarytool` に渡す認証オプション配列を生成する。 */
export function notaryAuthArgs(c: NotaryCredentials): string[] {
  switch (c.kind) {
    case "profile":
      return ["--keychain-profile", c.profile];
    case "api-key":
      return ["--key", c.key, "--key-id", c.keyId, "--issuer", c.issuer];
    case "apple-id":
      return ["--apple-id", c.appleId, "--password", c.password, "--team-id", c.teamId];
  }
}

/** 公証送信用の `xcrun` 引数配列（`notarytool submit … --wait --output-format json`）を生成する。 */
export function notarySubmitArgs(file: string, c: NotaryCredentials): string[] {
  return ["notarytool", "submit", file, ...notaryAuthArgs(c), "--wait", "--output-format", "json"];
}

/** ログ出力用に `--password` と `--key` の引数値をマスクする。 */
export function maskNotaryArgs(args: string[]): string[] {
  return args.map((a, i) => (["--password", "--key"].includes(args[i - 1] ?? "") ? "***" : a));
}

/**
 * Electron アプリ用の既定 entitlements plist を生成する（Hardened Runtime 下での V8 JIT 実行権限を付与し、
 * Steamworks SDK 等のサードパーティ製ネイティブライブラリを同梱する場合は `disable-library-validation` も追加する）。
 */
export function entitlementsPlist(o: { thirdPartyLibraries: boolean }): string {
  const keys = ["com.apple.security.cs.allow-jit", "com.apple.security.cs.allow-unsigned-executable-memory", ...(o.thirdPartyLibraries ? ["com.apple.security.cs.disable-library-validation"] : [])];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${keys.map((k) => `\t<key>${k}</key>\n\t<true/>`).join("\n")}
</dict>
</plist>
`;
}

/** `security find-identity` の出力内に、指定した名義（または SHA-1）の有効なコード署名証明書が含まれるか判定する。 */
export function hasIdentity(findIdentityOutput: string, identity: string): boolean {
  for (const line of findIdentityOutput.split("\n")) {
    const m = /^\s*\d+\)\s+([0-9A-F]{40})\s+"(.+)"/.exec(line);
    if (!m) continue;
    if (m[1] === identity.toUpperCase() || m[2] === identity) return true;
  }
  return false;
}

/** ビルド前の署名環境チェック（macOS 上での実行か、指定証明書がキーチェーンに存在するか等）。不備があればエラー理由を返す。 */
export function checkMacSigning(s: MacSigning): string | null {
  if (process.platform !== "darwin") return "Mac 版の配布用の署名と公証は Mac でのみ行えます（署名の設定を外すと、自分の Mac 用の簡易署名で書き出します）";
  let out = "";
  try {
    out = execFileSync("security", ["find-identity", "-v", "-p", "codesigning"], { encoding: "utf8" });
  } catch {
    // security コマンドの実行に失敗した場合は空文字として扱い後続の証明書チェックでエラーにする
    out = "";
  }
  if (!hasIdentity(out, s.identity)) return `署名の証明書「${s.identity}」がキーチェーンに見つかりません（キーチェーンアクセスで有効な証明書があるか確認してください）`;
  if (s.entitlements && !existsSync(s.entitlements)) return `Mac 版の権限設定ファイル ${s.entitlements} が見つかりません`;
  if (s.notary?.kind === "api-key" && !existsSync(s.notary.key)) return `公証の API キーファイル ${s.notary.key} が見つかりません`;
  return null;
}

/** ファイル先頭のマジックバイトから Mach-O バイナリ（実行ファイルまたはネイティブライブラリ、Universal binary を含む）か判定する。 */
export function isMachO(file: string): boolean {
  const head = Buffer.alloc(4);
  const fd = openSync(file, "r");
  try {
    if (readSync(fd, head, 0, 4, 0) < 4) return false;
  } finally {
    closeSync(fd);
  }
  return ["feedface", "feedfacf", "cefaedfe", "cffaedfe", "cafebabe", "bebafeca"].includes(head.toString("hex"));
}

/**
 * `@electron/osx-sign` の `ignore` オプション用フィルタ。ディレクトリ（`.app`, `.framework` 等）と Mach-O バイナリ以外を署名対象から除外する。
 * `osx-sign` はデフォルトで非テキストファイル全般に署名しようとするため、`node_modules` 内の画像やフォントへの不要な署名を避ける。
 */
export function notMachO(path: string): boolean {
  return !statSync(path).isDirectory() && !isMachO(path);
}

/** `@electron/osx-sign` で `.app` バンドル全体に内部バイナリから順でコード署名し、`codesign --verify` で検証する。 */
export async function signMacApp(app: string, s: MacSigning, work: string, o: { thirdPartyLibraries: boolean; ignore?: (path: string) => boolean }): Promise<void> {
  let entitlements = s.entitlements;
  if (!entitlements) {
    entitlements = join(work, "entitlements.plist");
    mkdirSync(dirname(entitlements), { recursive: true });
    writeFileSync(entitlements, entitlementsPlist(o));
  }
  const { sign } = await import("@electron/osx-sign");
  const ent = entitlements;
  await sign({
    app,
    identity: s.identity,
    platform: "darwin",
    type: "distribution",
    // 証明書の存在確認は checkMacSigning で実施済みのため osx-sign 側の部分一致検索を無効化する
    identityValidation: false,
    preAutoEntitlements: false,
    ...(o.ignore ? { ignore: o.ignore } : {}),
    // タイムスタンプは Apple の既定のサーバー（codesign --timestamp）
    optionsForFile: () => ({ hardenedRuntime: true, entitlements: ent }),
  });
  execFileSync("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app], { stdio: ["ignore", "pipe", "pipe"] });
}

/**
 * `.app` を zip 化して Apple の公証サービスへ送信し、承認後に `stapler` でチケットを添付・検証する。
 * 数分以上かかる場合があるため進捗を `log` に出力し、却下された場合は `notarytool log` から原因を抽出して例外を投げる。
 */
export function notarizeMacApp(app: string, c: NotaryCredentials, work: string, log: (line: string) => void = console.log): void {
  const zip = join(work, `${basename(app, ".app")}-notarize.zip`);
  mkdirSync(work, { recursive: true });
  execFileSync("ditto", ["-c", "-k", "--keepParent", app, zip]);
  const args = notarySubmitArgs(zip, c);
  log("  Apple の公証へ送信中");
  const r = spawnSync("xcrun", args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  const result = parseNotaryResult(r.stdout ?? "");
  if (r.status !== 0 || result.status !== "Accepted") {
    let detail = (r.stderr || r.stdout || "").trim();
    if (result.id) {
      const logR = spawnSync("xcrun", ["notarytool", "log", result.id, ...notaryAuthArgs(c)], { encoding: "utf8" });
      detail = notaryIssues(logR.stdout ?? "") || detail;
    }
    const why = result.id ? `${result.status ?? "失敗"}、ID ${result.id}` : (result.status ?? "失敗");
    throw new Error(`公証が通りませんでした（${why}）\n${detail.split("\n").slice(0, 30).join("\n")}`);
  }
  log(`  公証が完了しました（ID ${result.id}）。公証チケットを添付中`);
  execFileSync("xcrun", ["stapler", "staple", app], { stdio: ["ignore", "pipe", "pipe"] });
  execFileSync("xcrun", ["stapler", "validate", app], { stdio: ["ignore", "pipe", "pipe"] });
  // Gatekeeper の実行評価（spctl --assess）を通過するか検証する
  const gate = spawnSync("spctl", ["--assess", "--type", "execute", "--verbose=2", app], { encoding: "utf8" });
  if (gate.status !== 0) throw new Error(`Mac のセキュリティ確認（Gatekeeper）を通りませんでした\n${(gate.stderr || gate.stdout).trim()}`);
}

/** `notarytool submit --output-format json` の標準出力から結果オブジェクトをパースする。 */
export function parseNotaryResult(stdout: string): { id?: string; status?: string; message?: string } {
  try {
    const json = JSON.parse(stdout.trim().split("\n").filter((l) => l.trim().startsWith("{")).at(-1) ?? stdout) as { id?: string; status?: string; message?: string };
    return { ...(json.id ? { id: json.id } : {}), ...(json.status ? { status: json.status } : {}), ...(json.message ? { message: json.message } : {}) };
  } catch {
    // JSON パースに失敗した場合は空オブジェクトを返す（呼び出し側で生の出力をエラー表示する）
    return {};
  }
}

/** `notarytool log` の JSON 出力から公証失敗の原因（対象パスとエラーメッセージ）を整形して返す。 */
export function notaryIssues(logJson: string): string {
  try {
    const json = JSON.parse(logJson) as { issues?: { path?: string; message?: string; severity?: string }[] | null; statusSummary?: string };
    const issues = (json.issues ?? []).map((i) => `- ${i.severity ?? "error"}: ${i.path ?? ""}: ${i.message ?? ""}`);
    return [json.statusSummary ?? "", ...issues].filter(Boolean).join("\n");
  } catch {
    // ログ JSON のパースに失敗した場合は空文字を返す（呼び出し側で公証ステータスのみ通知する）
    return "";
  }
}
