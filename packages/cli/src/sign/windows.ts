import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import type { WindowsSignConfig } from "@liminalia/project";

/**
 * Windows 版（実行ファイルおよびインストーラー）の Authenticode コード署名モジュール（`build.windows.sign`）。
 *
 * - PFX 証明書 + パスワード方式: Windows では `signtool`、macOS / Linux では `osslsigncode` で署名する
 * - 外部署名コマンド方式（Azure Trusted Signing 用の `jsign` / `AzureSignTool`、ハードウェアトークン用 CLI 等）: `"{file}"` を対象ファイルパスに置換して実行する
 * - 署名ツールや認証情報の不足時: `ifMissing: "skip"` なら警告を出して未署名のまま続行し、既定（`"fail"`）ならビルド前にエラー停止する
 */

type Env = Record<string, string | undefined>;

export const DEFAULT_TIMESTAMP = "http://timestamp.digicert.com";
export const DEFAULT_PASSWORD_ENV = "LIMINALIA_WIN_PFX_PASSWORD";

/** 解決済みの Windows 署名バックエンド設定。 */
export type WindowsSigner =
  | { kind: "signtool"; tool: string; pfx: string; passwordEnv: string; timestamp: string }
  | { kind: "osslsigncode"; tool: string; pfx: string; passwordEnv: string; timestamp: string }
  | { kind: "command"; command: string[] };

/** ビルド前に解決した署名設定。`signer` が null かつ `problem` がある場合はツールまたは認証情報が不足しており、`ifMissing` に応じて中断またはスキップする。 */
export interface WindowsSigning {
  signer: WindowsSigner | null;
  problem: string | null;
  ifMissing: "fail" | "skip";
}

/** 環境変数 `LIMINALIA_WIN_SIGN_COMMAND` の値（JSON 文字列配列または空白区切り文字列）をコマンド配列にパースする。 */
export function parseSignCommand(value: string): string[] {
  const v = value.trim();
  if (v.startsWith("[")) {
    const parsed = JSON.parse(v) as unknown;
    if (!Array.isArray(parsed) || !parsed.every((x) => typeof x === "string") || parsed.length === 0) throw new Error("Windows 版の署名コマンドは、文字列の配列（JSON）または空白区切りのコマンドで指定してください");
    return parsed;
  }
  return v.split(/\s+/).filter(Boolean);
}

/** 今回のビルドで使用する Windows 署名設定を解決する（署名設定なしの場合は null。`findTool` はテスト用の差し替え口）。 */
export function windowsSigning(
  cfg: WindowsSignConfig | undefined,
  root: string,
  o: { env?: Env; platform?: NodeJS.Platform; findTool?: (name: "signtool" | "osslsigncode") => string | null } = {},
): WindowsSigning | null {
  const env = o.env ?? process.env;
  const platform = o.platform ?? process.platform;
  const find = o.findTool ?? ((name) => findSignTool(name, env, platform));
  const ifMissing = cfg?.ifMissing ?? "fail";
  const commandEnv = (env.LIMINALIA_WIN_SIGN_COMMAND ?? "").trim();
  const command = commandEnv ? parseSignCommand(commandEnv) : cfg?.command;
  if (command && command.length > 0) {
    if (!command.some((a) => a.includes("{file}"))) throw new Error('署名コマンドには、署名するファイルの場所に "{file}" を指定してください');
    return { signer: { kind: "command", command }, problem: null, ifMissing };
  }
  const pfxRaw = (env.LIMINALIA_WIN_PFX ?? cfg?.pfx ?? "").trim();
  if (!pfxRaw) return null;
  const pfx = resolve(root, pfxRaw);
  const passwordEnv = cfg?.passwordEnv ?? DEFAULT_PASSWORD_ENV;
  const timestamp = cfg?.timestampUrl ?? DEFAULT_TIMESTAMP;
  if (!existsSync(pfx)) return { signer: null, problem: `証明書ファイル ${pfx} が見つかりません`, ifMissing };
  if (env[passwordEnv] === undefined) return { signer: null, problem: `証明書のパスワードを環境変数 ${passwordEnv} に設定してください`, ifMissing };
  const kind = platform === "win32" ? "signtool" : "osslsigncode";
  const tool = find(kind);
  if (!tool) {
    const how =
      kind === "signtool"
        ? "Windows SDK をインストールしてからもう一度お試しください"
        : "署名ツール（osslsigncode）をインストールしてからもう一度お試しください";
    return { signer: null, problem: `Windows 版の署名ツール（${kind}）が見つかりません。${how}`, ifMissing };
  }
  return { signer: { kind, tool, pfx, passwordEnv, timestamp }, problem: null, ifMissing };
}

/** 署名ツール（`signtool` または `osslsigncode`）の実行ファイルパスを探す（環境変数 → PATH → 既定のインストール先の順）。 */
export function findSignTool(name: "signtool" | "osslsigncode", env: Env = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const given = env[name === "signtool" ? "LIMINALIA_SIGNTOOL" : "LIMINALIA_OSSLSIGNCODE"];
  if (given) return existsSync(given) ? given : null;
  const exe = platform === "win32" ? `${name}.exe` : name;
  const candidates = (env.PATH ?? "").split(platform === "win32" ? ";" : delimiter).filter(Boolean).map((d) => join(d, exe));
  if (name === "osslsigncode") candidates.push("/opt/homebrew/bin/osslsigncode", "/usr/local/bin/osslsigncode", "/usr/bin/osslsigncode");
  if (name === "signtool" && platform === "win32") {
    // Windows SDK の bin/<version>/x64/signtool.exe を新しいバージョン順に探索する
    const kits = join(env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Windows Kits", "10", "bin");
    try {
      for (const v of readdirSync(kits).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))) candidates.push(join(kits, v, "x64", "signtool.exe"));
    } catch {
      // Windows SDK ディレクトリが存在しない場合は無視して後続の候補確認へ進む
    }
  }
  return candidates.find((p) => existsSync(p)) ?? null;
}

// パスワードは標準入力のみ。引数やパスを PowerShell のソースに展開しない。
// SignTool は別プロセスなので EphemeralKeySet のハンドルを共有できない。
// PFX 内の証明書だけを専用ストアに入れ、鍵の削除は証明書プロバイダーに委ねる。
const SIGN_PFX = String.raw`
$ErrorActionPreference = 'Stop'
$request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())) | ConvertFrom-Json
# Use the current-user flag for this process's temporary store.
Add-Type -Namespace Liminalia -Name Stores -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("crypt32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode, ExactSpelling=true)]
public static extern bool CertUnregisterSystemStore(string name, uint flags);
'@
$name = 'Liminalia-' + [Guid]::NewGuid().ToString('N')
$store = [Security.Cryptography.X509Certificates.X509Store]::new($name, 'CurrentUser')
$certs = [Security.Cryptography.X509Certificates.X509Certificate2Collection]::new()
$opened = $false
try {
  $store.Open('ReadWrite')
  $opened = $true
  $bytes = [IO.File]::ReadAllBytes([string]$request.pfx)
  if ([Security.Cryptography.X509Certificates.X509Certificate2]::GetCertContentType($bytes) -ne 'Pfx') { throw 'Expected PFX' }
  $certs.Import($bytes, [string]$request.password, [Security.Cryptography.X509Certificates.X509KeyStorageFlags]::UserKeySet)
  $keys = @($certs | Where-Object { $_.HasPrivateKey })
  if ($keys.Count -ne 1) { throw 'Expected one private key' }
  $leaf = $keys[0]
  foreach ($ext in $leaf.Extensions) {
    if ($ext.Oid.Value -eq '2.5.29.19' -and $ext.CertificateAuthority) { throw 'Expected a leaf certificate' }
  }
  $store.AddRange($certs)
  $options = [string[]]$request.args
  & $request.tool sign /s $name /sha1 $leaf.Thumbprint @options
  if ($LASTEXITCODE -ne 0) { throw 'SignTool failed' }
} finally {
  try {
    if ($opened) {
      try {
        # Remove-Item -DeleteKey handles CNG and CAPI. Only address this invocation's store.
        $cleanupFailed = $false
        foreach ($cert in $certs) {
          if (!$cert.HasPrivateKey) { continue }
          try {
            $path = 'Cert:\CurrentUser\' + $name + '\' + $cert.Thumbprint
            if (!(Test-Path -LiteralPath $path)) { $store.Add($cert) }
            Remove-Item -LiteralPath $path -DeleteKey -Confirm:$false -ErrorAction Stop
          } catch {
            $cleanupFailed = $true
          }
        }
        if ($cleanupFailed) { throw 'Private key cleanup failed' }
      } finally {
        $store.Close()
        if (![Liminalia.Stores]::CertUnregisterSystemStore($name, 0x10000)) { throw 'Store cleanup failed' }
      }
    }
  } finally {
    foreach ($cert in $certs) { $cert.Dispose() }
    $store.Dispose()
  }
}
`;

/** SignTool 用のオプションに証明書の選択は含めない。署名時に専用ストアと拇印で選択する。 */
export function signCommand(s: WindowsSigner, file: string, o: { name: string; url?: string; passwordFile?: string; out?: string }): { cmd: string; args: string[] } {
  switch (s.kind) {
    case "command": {
      const [cmd, ...args] = s.command.map((a) => a.replaceAll("{file}", file));
      return { cmd: cmd!, args };
    }
    case "signtool":
      return {
        cmd: s.tool,
        args: ["/fd", "SHA256", "/tr", s.timestamp, "/td", "SHA256", "/d", o.name, ...(o.url ? ["/du", o.url] : []), file],
      };
    case "osslsigncode":
      return {
        cmd: s.tool,
        args: ["sign", "-pkcs12", s.pfx, ...(o.passwordFile ? ["-readpass", o.passwordFile] : []), "-n", o.name, ...(o.url ? ["-i", o.url] : []), "-h", "sha256", "-ts", s.timestamp, "-in", file, "-out", o.out ?? `${file}.signed`],
      };
  }
}

/** 対象の PE ファイル（`.exe` 等）にインプレースで Authenticode 署名を付与する。 */
export function signWindowsFile(s: WindowsSigner, file: string, o: { name: string; url?: string; env?: Env }): void {
  const env = o.env ?? process.env;
  if (s.kind === "command") {
    const c = signCommand(s, file, o);
    execFileSync(c.cmd, c.args, { stdio: ["ignore", "pipe", "pipe"], env: env as NodeJS.ProcessEnv });
    return;
  }
  const password = env[s.passwordEnv] ?? "";
  const childEnv = Object.fromEntries(Object.entries(env).filter(([k]) => k.toUpperCase() !== s.passwordEnv.toUpperCase()));
  if (s.kind === "signtool") {
    const c = signCommand(s, file, o);
    const input = Buffer.from(JSON.stringify({ tool: c.cmd, args: c.args, pfx: s.pfx, password })).toString("base64");
    const shell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    try {
      execFileSync(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(SIGN_PFX, "utf16le").toString("base64")],
        { input, env: childEnv, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    } catch (error) {
      const status = (error as { status?: number | null }).status;
      throw new Error(`SignTool failed${typeof status === "number" ? ` (exit ${status})` : ""}`);
    }
    return;
  }
  // osslsigncode: プロセス一覧にパスワードが露出しないよう、パーミッション 0600 の一時ファイル経由で渡す
  const dir = mkdtempSync(join(tmpdir(), "liminalia-sign-"));
  try {
    const passwordFile = join(dir, "pass");
    writeFileSync(passwordFile, password, { mode: 0o600 });
    chmodSync(passwordFile, 0o600);
    // 別ボリューム間の rename 失敗を避けるため、同一ディレクトリ内に署名済み一時ファイルを出力してから置き換える
    const out = `${file}.signed`;
    const c = signCommand(s, file, { ...o, passwordFile, out });
    try {
      execFileSync(c.cmd, c.args, { env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
      renameSync(out, file);
    } finally {
      rmSync(out, { force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** 署名コマンドの失敗例外から標準エラー・標準出力の要点を抽出してエラーメッセージに整形する。 */
export function signError(e: unknown): string {
  const err = e as { stderr?: Buffer | string; stdout?: Buffer | string; message?: string };
  const text = `${err.stderr?.toString() ?? ""}${err.stdout?.toString() ?? ""}`.trim() || err.message || String(e);
  return text.split("\n").slice(0, 15).join("\n");
}
