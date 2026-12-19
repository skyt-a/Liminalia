import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { posix, win32 } from "node:path";
import update, { type UpdateFile } from "../../../desktop/update.cjs";
import { tr } from "../shared/i18n.ts";
import { reportUrlAllowed } from "../shared/report.ts";

/**
 * デスクトップ版 Studio の自動アップデート処理のうち、Electron API に依存しない純粋ロジック（単体テスト対象）。
 * マニフェスト形式はゲーム本体と共通の liminalia-update（packages/desktop/update.cjs）を使用する。
 * 配信先 URL や公証・署名フラグはパッケージビルド時に package.json の liminaliaStudio フィールドへ埋め込まれる（scripts/package.ts）。
 * 実行中のアプリ自身は直接上書きできないため、プロセス終了を待機する外部スクリプト（macOS は sh、Windows は PowerShell）に置換処理を委譲する
 * （Windows PowerShell が BOM なしスクリプトを UTF-8 として解釈しない環境があるため、スクリプト本文は ASCII 文字のみで記述する）。
 */

export const APP_NAME = "Liminalia Studio";
export const BUNDLE_ID = "dev.liminalia.studio";

/** ダウンロードを許可する URL か判定する（https、およびローカルテスト用の http://127.0.0.1 のみ許可）。 */
export function studioUrlAllowed(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || (u.protocol === "http:" && u.hostname === "127.0.0.1");
  } catch {
    // パース不能な不正 URL は拒否する
    return false;
  }
}

/** 1 回のダウンロードで追跡を許可する HTTP リダイレクトの最大回数。 */
export const REDIRECT_LIMIT = 5;

/** リダイレクト先 URL と現在のホップ数（hops）を検証し、不許可の場合はエラーメッセージを返す（許可時は null）。 */
export function redirectProblem(url: string, hops: number): string | null {
  if (!studioUrlAllowed(url)) return tr("安全でない通信先へ移動しようとしたため、ダウンロードを中止しました。", "Stopped the download because it tried to move to an insecure address.");
  if (hops > REDIRECT_LIMIT) return tr("通信先の転送回数が多すぎるため、ダウンロードを中止しました。", "Stopped the download because there were too many transfers.");
  return null;
}

/** パッケージビルド時に package.json の liminaliaStudio に埋め込まれる配布メタデータ。 */
export interface Distribution {
  /** 更新マニフェスト（update.json）の配信 URL（null の場合は更新確認を行わない）。 */
  updateUrl: string | null;
  /** macOS 版が Apple 公証（notarization）済みかどうか（初回起動案内での表記分岐用）。 */
  notarized: boolean;
  /** Windows 版が Authenticode 署名済みかどうか（同上）。 */
  codeSigned: boolean;
  /** 更新マニフェスト（update.json）の署名検証用公開鍵（Ed25519 base64、ゲームと同一形式。null の場合は署名検証を行わない）。 */
  updatePublicKey: string | null;
  /**
   * 問題報告の受付先 URL テンプレート（https、{title} と {body} を置換して開く。shared/report.ts）。
   * null の場合は外部送信ボタンを表示せず、クリップボードへのコピーまたはファイル保存のみ提供する。
   */
  reportUrl: string | null;
}

export function parseDistribution(packageJson: unknown): Distribution {
  const d = (packageJson as { liminaliaStudio?: Record<string, unknown> } | null)?.liminaliaStudio ?? {};
  const url = typeof d.updateUrl === "string" ? d.updateUrl.trim() : "";
  const key = typeof d.updatePublicKey === "string" && d.updatePublicKey.trim() !== "" ? d.updatePublicKey.trim() : null;
  const report = typeof d.reportUrl === "string" ? d.reportUrl.trim() : "";
  return { updateUrl: url !== "" && studioUrlAllowed(url) ? url : null, notarized: d.notarized === true, codeSigned: d.codeSigned === true, updatePublicKey: key, reportUrl: report !== "" && reportUrlAllowed(report) ? report : null };
}

/** Node.js の process.platform をマニフェスト app.files のプラットフォームキーに変換する。 */
export function manifestPlatform(platform: NodeJS.Platform): "mac" | "windows" | "linux" {
  return platform === "darwin" ? "mac" : platform === "win32" ? "windows" : "linux";
}

export type UpdateCheck =
  | { kind: "none" }
  | { kind: "invalid"; problems: string[] }
  | { kind: "available"; version: string; notes: string; file: UpdateFile | null; page: string | null };

/** 取得した更新マニフェストを検証・解析する。相対 URL はマニフェスト URL 基準で解決し、https（または http://127.0.0.1）以外は拒否する。 */
export function readManifest(json: unknown, manifestUrl: string, o: { version: string; platform: NodeJS.Platform; arch: string; language: string; publicKey?: string | null }): UpdateCheck {
  // 公開鍵が埋め込まれたビルド（LIMINALIA_STUDIO_UPDATE_PUBLIC_KEY 指定時）では、Ed25519 署名検証を通過したマニフェストのみ受け入れる
  const signed = update.verifyManifestSignature(json, o.publicKey ?? null);
  if (!signed.ok) return { kind: "invalid", problems: [signed.problem ?? tr("更新データの署名を確認できませんでした", "Couldn't verify the update signature")] };
  const { manifest, problems } = update.validateManifest(json, manifestUrl);
  if (!manifest) return { kind: "invalid", problems };
  const { app } = update.planUpdate(manifest, { appVersion: o.version, platform: manifestPlatform(o.platform), arch: o.arch, installed: {} });
  if (!app) return { kind: "none" };
  const refused = [app.file?.url, app.page].filter((u): u is string => !!u && !studioUrlAllowed(u));
  if (refused.length > 0) return { kind: "invalid", problems: refused.map(() => tr("安全でない通信先のため更新情報を読み込めません", "Cannot load update information from an insecure address")) };
  return { kind: "available", version: app.version, notes: update.pickNotes(app.notes, o.language), file: app.file ?? null, page: app.page ?? null };
}

/** 実行中アプリのインストール先パス情報。未パッケージの開発実行時や想定外のディレクトリ構成では null（自動置換不可）。 */
export interface AppLocation {
  /** 置換対象のパス（macOS は .app バンドル、Windows はアプリディレクトリ）。 */
  target: string;
  parent: string;
}

export function appLocation(execPath: string, platform: NodeJS.Platform): AppLocation | null {
  if (platform === "darwin") {
    const m = /^(.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath);
    return m ? { target: m[1]!, parent: posix.dirname(m[1]!) } : null;
  }
  if (platform !== "win32") return null;
  const target = win32.dirname(execPath);
  return { target, parent: win32.dirname(target) };
}

/** 指定ディレクトリに一時ファイルを書き込めるか実際にテストする（読み取り専用ボリューム等の検出用）。 */
export function canWriteInto(dir: string, join: (...parts: string[]) => string = posix.join): boolean {
  const probe = join(dir, `.liminalia-write-check-${process.pid}`);
  try {
    writeFileSync(probe, "");
    rmSync(probe, { force: true });
    return true;
  } catch {
    // 書き込み不可のディレクトリでは自動置換を行わない（呼び出し側でブラウザからの手動ダウンロードを案内する）
    return false;
  }
}

/**
 * Windows 版アプリディレクトリ直下に配置される既知の Electron / ランタイムファイル名一覧（小文字、現行および直近旧バージョン分）。
 * NSIS インストーラーが生成する Uninstall.exe もアプリ構成ファイルとして扱い、置換スクリプト（WINDOWS_SWAP_SCRIPT）側で新バージョンへ引き継ぐ。
 */
export const WINDOWS_APP_ENTRIES: readonly string[] = [
  "chrome_100_percent.pak",
  "chrome_200_percent.pak",
  "d3dcompiler_47.dll",
  "dxcompiler.dll",
  "dxil.dll",
  "electron_wer.dll",
  "ffmpeg.dll",
  "icudtl.dat",
  "libegl.dll",
  "libglesv2.dll",
  "license",
  "licenses.chromium.html",
  "locales",
  "resources",
  "resources.pak",
  "snapshot_blob.bin",
  "swiftshader",
  "uninstall.exe",
  "v8_context_snapshot.bin",
  "version",
  "vk_swiftshader.dll",
  "vk_swiftshader_icd.json",
  "vulkan-1.dll",
];

/** Windows 用更新 zip 内のアプリルート直下（`Liminalia Studio/...`）のエントリ名一覧を抽出する。 */
export function zipAppEntries(names: readonly string[]): string[] {
  const head = `${APP_NAME}/`;
  return [...new Set(names.filter((n) => n.startsWith(head) && n.length > head.length).map((n) => n.slice(head.length).split("/")[0]!))];
}

/**
 * Windows 版アプリディレクトリ直下に存在する、アプリ構成物以外の未知ファイル・フォルダ一覧を返す。
 * Windows 版の自動更新は exe の親ディレクトリごと置換するため、ユーザーが同じフォルダ（ダウンロードフォルダ等）に置いた無関係なファイルを巻き込んで削除しないよう事前検証する。
 * known には新バージョン zip 内の直下エントリ一覧を渡す。macOS は .app バンドル単体の置換のため対象外。
 */
export function foreignEntries(loc: AppLocation | null, platform: NodeJS.Platform = process.platform, known: readonly string[] = []): string[] {
  if (!loc || platform !== "win32") return [];
  const ok = new Set([`${APP_NAME}.exe`, ...WINDOWS_APP_ENTRIES, ...known].map((n) => n.toLowerCase()));
  try {
    return readdirSync(loc.target).filter((n) => !ok.has(n.toLowerCase()) && !n.startsWith(".liminalia-write-check-"));
  } catch {
    return [loc.target]; // 読み取れないディレクトリは安全のため置換対象外とする
  }
}

/**
 * アプリの自動置換が安全に実行可能な配置状態か判定する。
 * macOS の Gatekeeper による App Translocation（読み取り専用の一時パス実行）中や、Windows で未知ファイルが混在している場合（foreignEntries）は false を返す。
 */
export function canReplaceApp(loc: AppLocation | null, platform: NodeJS.Platform = process.platform, known: readonly string[] = []): boolean {
  if (!loc || loc.target.includes("/AppTranslocation/")) return false;
  if (foreignEntries(loc, platform, known).length > 0) return false;
  const join = platform === "win32" ? win32.join : posix.join;
  return canWriteInto(loc.parent, join) && canWriteInto(loc.target, join);
}

/** zip エントリ名一覧から、展開先ディレクトリ外を指すパストラバーサル等の危険なエントリを抽出する（macOS で ditto 展開する前の事前検証用）。 */
export function unsafeZipEntries(names: readonly string[]): string[] {
  return names.filter((n) => update.safeEntryPath(n) === null);
}

/** `codesign -dv` の標準エラー出力から TeamIdentifier を抽出する（ad-hoc 署名等で未設定の場合は null）。 */
export function teamIdentifier(codesignOutput: string): string | null {
  const m = /^TeamIdentifier=(.+)$/m.exec(codesignOutput);
  return m && m[1]!.trim() !== "not set" ? m[1]!.trim() : null;
}

/** コード署名の TeamIdentifier が変化する更新を拒否する。現アプリが Developer ID 署名済みなら同一 Team のみ許可する（ad-hoc 署名時は比較対象なし）。 */
export function teamProblem(current: string | null, incoming: string | null): string | null {
  if (!current || current === incoming) return null;
  return tr("新しいアプリの発行元が現在のアプリと一致しないため、更新を中止しました。", "Stopped the update because the new app's publisher doesn't match the current app.");
}

// ---- アプリ置換プランと外部スクリプト ----

/** アプリ置換処理で使用する作業パス一式。同一ボリューム上で rename によるアトミック置換を行えるよう、インストール先と同階層に配置する。 */
export interface SwapPlan {
  target: string;
  /** アーカイブの一時展開ディレクトリ。 */
  staging: string;
  /** 展開された新バージョンのアプリパス。 */
  incoming: string;
  /** 置換処理中に旧バージョンを一時退避するパス（macOS では失敗時に open で再起動できるよう .app 拡張子にする）。 */
  backup: string;
  /** 置換スクリプトが実行結果 JSON を書き出すファイルパス。 */
  result: string;
  /** 新バージョンが正常起動した際に作成する完了マーカーファイルのパス（置換スクリプトはこの出現を確認してから旧バージョンの退避分を削除する）。 */
  started: string;
}

/** 新バージョンの起動完了マーカーを待機する最大秒数（タイムアウト時は新プロセスを終了させて旧バージョンへロールバックする）。 */
export const START_WAIT_SECONDS = 60;

export function swapPlan(loc: AppLocation, updatesDir: string, platform: NodeJS.Platform): SwapPlan {
  const p = platform === "win32" ? win32 : posix;
  const staging = p.join(loc.parent, ".liminalia-studio-update");
  return {
    target: loc.target,
    staging,
    incoming: p.join(staging, platform === "win32" ? APP_NAME : `${APP_NAME}.app`),
    backup: p.join(loc.parent, platform === "win32" ? ".liminalia-studio-old" : `.${APP_NAME}.old.app`),
    result: p.join(updatesDir, "result.json"),
    started: p.join(updatesDir, "started"),
  };
}

/**
 * macOS 用の置換シェルスクリプト。引数: <pid> <target> <incoming> <backup> <result> <started> <待機秒数> [open 引数...]
 * 旧プロセスの終了を最大 60 秒待機したのち、旧 .app を backup へ退避して新 .app を配置・起動する。途中失敗時は旧 .app を元に戻して再起動する。
 * 旧 .app（backup）は新アプリが起動完了マーカー（started）を書き出すまで削除せず、タイムアウト時は新プロセスを停止してロールバックする。
 * 実行結果は result に JSON で記録し、次回起動したアプリ側で読み取って失敗通知を表示する。
 */
export const MAC_SWAP_SCRIPT = `#!/bin/sh
pid=$1; target=$2; incoming=$3; backup=$4; result=$5; started=$6; waitfor=$7
shift 7
report() { printf '{"ok":%s,"code":"%s"}\\n' "$1" "$2" > "$result.tmp" && mv -f "$result.tmp" "$result"; }
launch() { app=$1; shift; open -n "$@" "$app"; }
stop_new() {
  ps -axo pid=,command= | while read -r p c; do
    case "$c" in "$target"/Contents/*) kill "-$1" "$p" 2>/dev/null ;; esac
  done
}
i=0
while kill -0 "$pid" 2>/dev/null; do
  i=$((i + 1))
  if [ "$i" -gt 240 ]; then report false timeout; exit 1; fi
  sleep 0.25
done
if ! mv "$target" "$backup"; then
  report false backup
  launch "$target" "$@"
  exit 1
fi
if ! mv "$incoming" "$target"; then
  rm -rf "$target"
  if mv "$backup" "$target"; then
    report false replace
    launch "$target" "$@"
  else
    report false restore
    launch "$backup" "$@"
  fi
  exit 1
fi
if ! launch "$target" "$@"; then
  rm -rf "$target"
  mv "$backup" "$target"
  report false launch
  launch "$target" "$@"
  exit 1
fi
i=0
while [ ! -e "$started" ]; do
  i=$((i + 1))
  if [ "$i" -gt "$((waitfor * 4))" ]; then
    stop_new TERM
    sleep 2
    stop_new KILL
    rm -rf "$target"
    if mv "$backup" "$target"; then
      report false no-start
      launch "$target" "$@"
    else
      report false restore
      launch "$backup" "$@"
    fi
    exit 1
  fi
  sleep 0.25
done
rm -rf "$backup"
report true done
`;

/**
 * Windows 用の置換 PowerShell スクリプト。インストーラー導入環境では Uninstall.exe を新バージョン側へコピーしてからディレクトリを置換する。
 * macOS 版と同様に起動完了マーカー（Started）を確認してから旧バックアップを削除し、タイムアウト時は新プロセスを停止してロールバックする。
 * 実行中の exe はリネーム不可かつウイルス対策ソフトが一時ロックする場合があるため、元プロセス終了待機後にリネーム・削除をリトライする（角括弧や日本語パスを安全に扱えるよう .NET API を使用）。
 */
export const WINDOWS_SWAP_SCRIPT = `param([int]$AppPid, [string]$Target, [string]$Incoming, [string]$Backup, [string]$Result, [string]$ExeName, [string]$Started, [int]$WaitSeconds)
function Report($ok, $code, $detail) {
  $json = @{ ok = $ok; code = $code; detail = "$detail" } | ConvertTo-Json -Compress
  [IO.File]::WriteAllText("$Result.tmp", $json, (New-Object Text.UTF8Encoding($false)))
  [IO.File]::Copy("$Result.tmp", $Result, $true)
  [IO.File]::Delete("$Result.tmp")
}
function Move-WithRetry($from, $to) {
  $last = "not moved"
  for ($i = 0; $i -lt 60; $i++) {
    try { [IO.Directory]::Move($from, $to); return $null } catch { $last = $_.Exception.Message; Start-Sleep -Milliseconds 500 }
  }
  return $last
}
function Remove-WithRetry($path) {
  $last = "not removed"
  for ($i = 0; $i -lt 60; $i++) {
    try {
      if ([IO.Directory]::Exists($path)) { [IO.Directory]::Delete($path, $true) }
      return $null
    } catch { $last = $_.Exception.Message; Start-Sleep -Milliseconds 500 }
  }
  return $last
}
function Launch($folder) {
  $info = New-Object Diagnostics.ProcessStartInfo([IO.Path]::Combine($folder, $ExeName))
  $info.UseShellExecute = $true
  $info.WorkingDirectory = $folder
  try { [void][Diagnostics.Process]::Start($info); return $null } catch { return $_.Exception.Message }
}
function Stop-NewApp {
  $prefix = $Target.TrimEnd([char]92) + [char]92
  Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force -ErrorAction SilentlyContinue
}
$app = Get-Process -Id $AppPid -ErrorAction SilentlyContinue
if ($app -and -not $app.WaitForExit(60000)) { Report $false "timeout" ""; exit 1 }
$uninstaller = [IO.Path]::Combine($Target, "Uninstall.exe")
$carried = [IO.Path]::Combine($Incoming, "Uninstall.exe")
if ([IO.File]::Exists($uninstaller) -and -not [IO.File]::Exists($carried)) { try { [IO.File]::Copy($uninstaller, $carried) } catch { } }
$err = Move-WithRetry $Target $Backup
if ($err) { Report $false "backup" $err; [void](Launch $Target); exit 1 }
$err = Move-WithRetry $Incoming $Target
if ($err) {
  [void](Remove-WithRetry $Target)
  $restore = Move-WithRetry $Backup $Target
  if ($restore) { Report $false "restore" $restore; [void](Launch $Backup) }
  else { Report $false "replace" $err; [void](Launch $Target) }
  exit 1
}
$err = Launch $Target
if ($err) {
  [void](Remove-WithRetry $Target)
  [void](Move-WithRetry $Backup $Target)
  Report $false "launch" $err
  [void](Launch $Target)
  exit 1
}
$up = $false
for ($i = 0; $i -lt ($WaitSeconds * 2); $i++) {
  if ([IO.File]::Exists($Started)) { $up = $true; break }
  Start-Sleep -Milliseconds 500
}
if (-not $up) {
  Stop-NewApp
  $err = Remove-WithRetry $Target
  if (-not $err) { $err = Move-WithRetry $Backup $Target }
  if ($err) { Report $false "restore" $err; [void](Launch $Backup); exit 1 }
  Report $false "no-start" ""
  [void](Launch $Target)
  exit 1
}
[void](Remove-WithRetry $Backup)
Report $true "done" ""
`;

/** 外部置換スクリプトを起動するコマンドと引数を構築する。env は再起動後のアプリへ引き継ぐ環境変数（macOS の `open` は環境変数を継承しないため `--env` で渡す）。 */
export function swapCommand(plan: SwapPlan, pid: number, script: string, platform: NodeJS.Platform, env: Record<string, string> = {}, waitSeconds = START_WAIT_SECONDS): { cmd: string; args: string[] } {
  if (platform === "win32") {
    return {
      cmd: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", script, "-AppPid", String(pid), "-Target", plan.target, "-Incoming", plan.incoming, "-Backup", plan.backup, "-Result", plan.result, "-ExeName", `${APP_NAME}.exe`, "-Started", plan.started, "-WaitSeconds", String(waitSeconds)],
    };
  }
  return { cmd: "/bin/sh", args: [script, String(pid), plan.target, plan.incoming, plan.backup, plan.result, plan.started, String(waitSeconds), ...Object.entries(env).flatMap(([k, v]) => ["--env", `${k}=${v}`])] };
}

/** 置換スクリプト起動前に保存する保留中アップデート情報。再起動後のアプリがこれを読み取って成否判定と後片付けを行う。 */
export interface PendingUpdate {
  from: string;
  to: string;
  zip: string;
  staging: string;
  result: string;
  /** 新バージョンが作成する起動完了マーカーパスと旧バージョン退避パス（ロールバック対応前の旧ビルドが書いたレコードでは未定義）。 */
  started?: string;
  backup?: string;
}

export type UpdateOutcome = { kind: "updated" } | { kind: "failed"; code: string; detail: string };

/** 保留中アップデートの最終結果を判定する。現在稼働中のバージョン番号を正とし、不一致時は result ファイルから失敗理由コードを読み取る。 */
export function updateOutcome(pending: PendingUpdate, currentVersion: string): UpdateOutcome {
  if (currentVersion === pending.to) return { kind: "updated" };
  let result: { code?: unknown; detail?: unknown } = {};
  try {
    result = JSON.parse(readFileSync(pending.result, "utf8")) as typeof result;
  } catch {
    // 結果ファイルが書き出される前に置換スクリプトが中断した場合は空オブジェクトとして扱う
  }
  return { kind: "failed", code: typeof result.code === "string" ? result.code : "unknown", detail: typeof result.detail === "string" ? result.detail : "" };
}

/** ロールバック等で旧バージョンが起動された際、置換スクリプトが result ファイルを書き終えるまで待機してから結果を返す。 */
export async function waitForPendingOutcome(pending: PendingUpdate, currentVersion: string, timeout = 120_000, interval = 200): Promise<UpdateOutcome> {
  const deadline = Date.now() + timeout;
  let outcome = updateOutcome(pending, currentVersion);
  while (outcome.kind === "failed" && outcome.code === "unknown" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(interval, Math.max(0, deadline - Date.now()))));
    outcome = updateOutcome(pending, currentVersion);
  }
  return outcome;
}
