// @ts-check
/**
 * エクスポートされたデスクトップ版ゲーム本体の自己更新・入れ替え処理（macOS / Linux 用。Windows はインストーラーに委譲）。
 * main.cjs から呼び出されるほか、テストからも直接参照される。
 * デスクトップ版 Studio 本体の更新と同じ手順で動作する:
 *   1. ダウンロードしたアーカイブ（macOS は zip、Linux は tar.gz）をアプリの隣に展開し、同一アプリの指定バージョンであることを検証する（macOS はコード署名も検証）。
 *   2. ゲーム終了後に独立したシェルスクリプトで本体を入れ替えて再起動する。旧バージョンはすぐ削除せず、新バージョンが起動完了マーカー（started）を書き込むまで待機し、確認できたら旧バージョンを削除する。タイムアウト時は新バージョンを終了して旧バージョンへロールバックし再起動する。
 *   3. 新バージョンはタイトル画面（タイトル画面がないゲームでは本編画面）の表示後に起動完了マーカーを書き込むため、プロセス起動後に画面表示へ至らなかった場合も旧バージョンへロールバックされる。
 * Linux ではアプリディレクトリ全体を入れ替えるため、旧ディレクトリにのみ存在するユーザーデータ（実行ファイル横の savedata やプレイヤーが追加した resources/packs など）を新ディレクトリへ引き継ぎ、ロールバック時は元へ戻す。
 * シェルスクリプト内の出力文字列は ASCII 英数字のみで構成する。
 */
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/** 新バージョンの起動完了マーカーを待機する最大秒数（タイトル画面表示まで。起動演出や低速環境を考慮した余裕を持たせる）。 */
const START_WAIT_SECONDS = 120;

/**
 * @typedef {{ target: string, parent: string, exe: string }} AppLocation
 * @typedef {{ target: string, exe: string, staging: string, incoming: string | null, backup: string, work: string, result: string, started: string }} SwapPlan
 */

/**
 * 入れ替え対象のパス情報を返す。macOS は .app バンドル、Linux は実行ファイルの親ディレクトリ。
 * Windows または未パッケージ実行時は null を返す。
 * @param {string} execPath
 * @param {string} platform
 * @returns {AppLocation | null}
 */
function appLocation(execPath, platform) {
  if (platform === "darwin") {
    const m = /^(.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath);
    const app = m?.[1];
    return app ? { target: app, parent: path.posix.dirname(app), exe: path.posix.basename(execPath) } : null;
  }
  if (platform === "linux") {
    const target = path.posix.dirname(execPath);
    return { target, parent: path.posix.dirname(target), exe: path.posix.basename(execPath) };
  }
  return null;
}

/**
 * 更新アーカイブのファイル名が現在の OS で自己入れ替えに対応しているか判定する（macOS は .zip、Linux は .tar.gz / .tgz）。
 * @param {string} name
 * @param {string} platform
 */
function swappableArchive(name, platform) {
  if (platform === "darwin") return /\.zip$/i.test(name);
  if (platform === "linux") return /\.(tar\.gz|tgz)$/i.test(name);
  return false;
}

/** @param {string} dir */
function canWrite(dir) {
  const probe = path.join(dir, `.liminalia-write-check-${process.pid}`);
  try {
    fs.writeFileSync(probe, "");
    fs.rmSync(probe, { force: true });
    return true;
  } catch {
    // 書き込み権限がないディレクトリでは自動入れ替えを行わない（呼び出し側でダウンロード先を案内する）
    return false;
  }
}

/**
 * アプリ本体を自動入れ替え可能な配置か判定する。
 * 書き込み権限がない場所や、macOS Gatekeeper の App Translocation 下で実行されている場合は false を返す。
 * @param {Pick<AppLocation, "target" | "parent"> | null} loc
 */
function canReplace(loc) {
  if (!loc || loc.target.includes("/AppTranslocation/")) return false;
  return canWrite(loc.parent) && canWrite(loc.target);
}

/**
 * 入れ替え作業に使用する各種パスを生成する。
 * 展開先とバックアップ先はアプリと同じ親ディレクトリ（同一ボリューム上でアトミックに rename 可能）に置き、
 * スクリプトと結果ファイルは userData 配下またはセキュアな一時ディレクトリに配置する。
 * @param {AppLocation} loc
 * @param {string} id
 * @param {string} [workBase]
 * @returns {SwapPlan}
 */
function swapPlan(loc, id, workBase) {
  const name = path.basename(loc.target);
  const safeId = String(id).replace(/[^A-Za-z0-9_-]/g, "_");
  let work;
  if (workBase) {
    fs.mkdirSync(workBase, { recursive: true, mode: 0o700 });
    work = path.join(workBase, `swap-${safeId}`);
    fs.mkdirSync(work, { recursive: true, mode: 0o700 });
  } else {
    work = fs.mkdtempSync(path.join(os.tmpdir(), `liminalia-update-${safeId}-`));
    try {
      fs.chmodSync(work, 0o700);
    } catch {
      // Windows など POSIX 権限を持たない環境では無視する
    }
  }
  return {
    target: loc.target,
    exe: loc.exe,
    staging: path.join(loc.parent, `.${name}.update`),
    incoming: null,
    backup: path.join(loc.parent, name.endsWith(".app") ? `.${name.slice(0, -4)}.old.app` : `.${name}.old`),
    work,
    result: path.join(work, "result.json"),
    started: path.join(work, "started"),
  };
}

/**
 * macOS 用の本体入れ替えシェルスクリプト。
 * 引数: <pid> <target> <incoming> <backup> <result> <started> <待機秒数>
 * 旧プロセスの終了を待機（最大60秒）したあと、旧 .app を退避して新 .app を配置し起動する。
 * 新 .app が起動完了マーカーを作成すれば旧 .app を削除し、タイムアウトした場合は新 .app を停止して旧 .app へロールバック・再起動する。
 * 実行結果は次回起動時に参照できるよう result ファイルへ JSON で書き出す。
 */
const MAC_SWAP_SCRIPT = `#!/bin/sh
pid=$1; target=$2; incoming=$3; backup=$4; result=$5; started=$6; waitfor=$7
report() { printf '{"ok":%s,"code":"%s"}\\n' "$1" "$2" > "$result.tmp" && mv -f "$result.tmp" "$result"; }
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
if ! mv "$target" "$backup"; then report false backup; open -n "$target"; exit 1; fi
if ! mv "$incoming" "$target"; then
  rm -rf "$target"
  if mv "$backup" "$target"; then report false replace; open -n "$target"; else report false restore; open -n "$backup"; fi
  exit 1
fi
if ! open -n "$target"; then
  rm -rf "$target"; mv "$backup" "$target"; report false launch; open -n "$target"; exit 1
fi
i=0
while [ ! -e "$started" ]; do
  i=$((i + 1))
  if [ "$i" -gt "$((waitfor * 4))" ]; then
    stop_new TERM; sleep 2; stop_new KILL
    rm -rf "$target"
    if mv "$backup" "$target"; then report false no-start; open -n "$target"; else report false restore; open -n "$backup"; fi
    exit 1
  fi
  sleep 0.25
done
rm -rf "$backup"
report true done
`;

/**
 * Linux 用の本体入れ替えシェルスクリプト。
 * 引数: <pid> <target> <incoming> <backup> <result> <started> <待機秒数> <実行ファイル名> [起動引数...]
 * macOS と同様の手順に加え、旧ディレクトリにのみ存在するファイル（savedata や resources/packs 内の追加パックなど）を新ディレクトリへ移動し、
 * 移動した相対パスを <result>.carried に記録する。ロールバック時は移動したファイルを旧ディレクトリへ戻してから復元する。
 * 起動引数には現在のプロセス起動時の引数（--no-sandbox 等）をそのまま引き継ぐ。
 */
const LINUX_SWAP_SCRIPT = `#!/bin/sh
pid=$1; target=$2; incoming=$3; backup=$4; result=$5; started=$6; waitfor=$7; exe=$8
shift 8
carried="$result.carried"
report() { printf '{"ok":%s,"code":"%s"}\\n' "$1" "$2" > "$result.tmp" && mv -f "$result.tmp" "$result"; }
launch() { dir=$1; shift; (cd "$dir" && nohup "$dir/$exe" "$@" >/dev/null 2>&1 &); }
carry_back() {
  if [ -f "$carried" ]; then
    while IFS= read -r name; do
      [ -n "$name" ] && [ -e "$target/$name" ] && mv "$target/$name" "$backup/$name"
    done < "$carried"
  fi
}
stop_new() {
  kill -s "$1" -- "-$new_group" 2>/dev/null || :
}
: > "$carried"
i=0
while kill -0 "$pid" 2>/dev/null; do
  i=$((i + 1))
  if [ "$i" -gt 240 ]; then report false timeout; exit 1; fi
  sleep 0.25
done
if ! command -v setsid >/dev/null 2>&1; then
  report false launch; launch "$target" "$@"; exit 1
fi
if ! mv "$target" "$backup"; then report false backup; launch "$target" "$@"; exit 1; fi
if ! mv "$incoming" "$target"; then
  rm -rf "$target"
  if mv "$backup" "$target"; then report false replace; launch "$target" "$@"; else report false restore; launch "$backup" "$@"; fi
  exit 1
fi
for entry in "$backup"/* "$backup"/.[!.]*; do
  [ -e "$entry" ] || continue
  name=$(basename "$entry")
  if [ ! -e "$target/$name" ]; then mv "$entry" "$target/$name" && printf '%s\\n' "$name" >> "$carried"; fi
done
if [ -d "$backup/resources/packs" ] && [ ! -e "$target/resources/packs" ]; then
  mv "$backup/resources/packs" "$target/resources/packs" && printf '%s\\n' "resources/packs" >> "$carried"
fi
# ジョブ制御を切り、setsid がそのまま新しいプロセスグループの先頭になるようにする。
set +m
(cd "$target" && exec setsid nohup "$target/$exe" "$@") </dev/null >/dev/null 2>&1 &
new_group=$!
i=0
while [ ! -e "$started" ]; do
  i=$((i + 1))
  if [ "$i" -gt "$((waitfor * 4))" ]; then
    stop_new TERM; sleep 2; stop_new KILL
    carry_back
    rm -rf "$target"
    if mv "$backup" "$target"; then report false no-start; launch "$target" "$@"; else report false restore; launch "$backup" "$@"; fi
    exit 1
  fi
  sleep 0.25
done
rm -rf "$backup"
report true done
`;

const execFileAsync = require("node:util").promisify(require("node:child_process").execFile);

/**
 * 外部コマンドを子プロセスで実行し、標準出力・標準エラーを返す（失敗時は stdout / stderr を含む例外を送出する）。
 * @param {string} file
 * @param {string[]} args
 * @param {{ maxBuffer?: number }} [o]
 */
async function run(file, args, o = {}) {
  const r = await execFileAsync(file, args, { ...o, encoding: "utf8" });
  return { stdout: String(r.stdout), stderr: String(r.stderr) };
}

/**
 * 例外オブジェクト（execFile のエラー等）から指定プロパティを文字列として取り出す。
 * @param {unknown} e
 * @param {string} key
 */
function field(e, key) {
  const v = e && typeof e === "object" ? /** @type {Record<string, unknown>} */ (e)[key] : undefined;
  return v === undefined || v === null ? "" : String(v);
}

/**
 * @param {string} app
 * @param {string} key
 */
async function plistValue(app, key) {
  return (await run("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, path.join(app, "Contents/Info.plist")])).stdout.trim();
}

/**
 * codesign -dv の出力（標準エラー）から TeamIdentifier を取得する。アドホック署名（TeamIdentifier=not set）の場合は null を返す。
 * @param {string} app
 */
async function teamOf(app) {
  let out = "";
  try {
    const r = await run("/usr/bin/codesign", ["-dv", app]);
    out = `${r.stdout}${r.stderr}`;
  } catch (e) {
    out = `${field(e, "stdout")}${field(e, "stderr")}`;
  }
  const team = /^TeamIdentifier=(.+)$/m.exec(out)?.[1]?.trim();
  return team && team !== "not set" ? team : null;
}

/**
 * @param {string} msg
 * @param {"corrupted" | "verify" | "unknown"} code
 */
function swapError(msg, code) {
  return Object.assign(new Error(msg), { updateCode: code });
}

/**
 * ダウンロードした更新アーカイブを展開し、同一アプリの期待バージョンであることを検証したうえで plan.incoming に展開先パスを設定する。
 * 検証失敗時は updateCode 付きエラーを送出する。
 * check.version は更新情報の期待バージョン、check.bundleId（macOS）は現在の CFBundleIdentifier、check.name（Linux）は現在の package.json の name。
 * アーカイブ展開は別プロセスで非同期実行し、大容量ゲームでもメインスレッドをブロックしない。
 * @param {string} archive
 * @param {SwapPlan} plan
 * @param {string} platform
 * @param {{ version: string, bundleId?: string | undefined, name?: string | undefined }} check
 */
async function prepare(archive, plan, platform, check) {
  fs.rmSync(plan.staging, { recursive: true, force: true });
  fs.rmSync(`${plan.staging}.dir`, { recursive: true, force: true });
  fs.mkdirSync(plan.staging, { recursive: true });
  const update = require("./update.cjs");
  if (platform === "darwin") {
    const bad = update.listZip(archive).filter((e) => update.safeEntryPath(e.name) === null);
    if (bad[0]) throw swapError(`zip に展開先の外を指す名前があります: ${bad[0].name}`, "verify");
    try {
      await run("/usr/bin/ditto", ["-x", "-k", "--sequesterRsrc", archive, plan.staging]);
    } catch (e) {
      throw swapError(field(e, "stderr") || (e instanceof Error ? e.message : String(e)), "corrupted");
    }
    const apps = fs.readdirSync(plan.staging).filter((n) => n.endsWith(".app"));
    if (apps.length !== 1 || !apps[0]) throw swapError("zip の中にアプリ（.app）がありません", "corrupted");
    const incoming = path.join(plan.staging, apps[0]);
    const id = await plistValue(incoming, "CFBundleIdentifier");
    if (id !== check.bundleId) throw swapError(`zip の中のアプリが違います（${id}）`, "verify");
    const version = await plistValue(incoming, "CFBundleShortVersionString");
    if (version !== check.version) throw swapError(`zip の中のアプリのバージョン（${version}）が更新情報（${check.version}）と一致しません`, "verify");
    try {
      await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", incoming]);
    } catch (e) {
      throw swapError(`新しいアプリの署名を確かめられません\n${field(e, "stderr") || String(e)}`, "verify");
    }
    const now = await teamOf(plan.target);
    const next = await teamOf(incoming);
    if (now && now !== next) throw swapError(`新しいアプリの署名（${next || "署名者なし"}）が今のアプリ（${now}）と違います`, "verify");
    plan.incoming = incoming;
    return plan;
  }
  if (platform === "linux") {
    // 展開前にエントリ名と種別を検証する（ディレクトリトラバーサル、シンボリックリンク、ハードリンクを拒否）
    let verbose;
    let names;
    try {
      verbose = (await run("tar", ["-tvzf", archive], { maxBuffer: 64 * 1024 * 1024 })).stdout.split("\n").filter(Boolean);
      names = (await run("tar", ["-tzf", archive], { maxBuffer: 64 * 1024 * 1024 })).stdout.split("\n").filter(Boolean);
    } catch (e) {
      throw swapError(field(e, "stderr") || (e instanceof Error ? e.message : String(e)), "corrupted");
    }
    const link = verbose.find((line) => /^[lh]/.test(line));
    if (link) throw swapError(`tar.gz にリンクが含まれているため展開しません: ${link}`, "verify");
    const bad = names.filter((n) => update.safeEntryPath(n) === null);
    if (bad.length > 0) throw swapError(`tar.gz に展開先の外を指す名前があります: ${bad[0]}`, "verify");
    try {
      await run("tar", ["-xzf", archive, "-C", plan.staging, "--no-same-owner"]);
    } catch (e) {
      throw swapError(field(e, "stderr") || (e instanceof Error ? e.message : String(e)), "corrupted");
    }
    const top = fs.readdirSync(plan.staging).filter((n) => !n.startsWith("."));
    const only = top.length === 1 ? top[0] : undefined;
    const nested = only !== undefined && fs.statSync(path.join(plan.staging, only)).isDirectory();
    const incoming = nested && only !== undefined ? path.join(plan.staging, only) : plan.staging;
    if (!fs.existsSync(path.join(incoming, plan.exe))) throw swapError(`tar.gz の中に ${plan.exe} がありません`, "corrupted");
    const pkg = readAppPackage(incoming);
    if (check.name && pkg.name !== check.name) throw swapError(`tar.gz の中のゲームが違います（${pkg.name}）`, "verify");
    if (pkg.version !== check.version) throw swapError(`tar.gz の中のゲームのバージョン（${pkg.version}）が更新情報（${check.version}）と一致しません`, "verify");
    if (!nested) {
      // アーカイブ直下に展開された場合は .dir サフィックス付きディレクトリへリネームして入れ替え対象にする
      fs.renameSync(plan.staging, `${plan.staging}.dir`);
      plan.incoming = `${plan.staging}.dir`;
    } else plan.incoming = incoming;
    return plan;
  }
  throw swapError(`${platform} では本体を入れ替えられません`, "unknown");
}

/**
 * Linux 版アプリディレクトリ内の resources/app.asar（または resources/app）から package.json を読み込む。
 * @param {string} folder
 * @returns {{ name?: string, version?: string }}
 */
function readAppPackage(folder) {
  for (const p of [path.join(folder, "resources", "app.asar", "package.json"), path.join(folder, "resources", "app", "package.json")]) {
    try {
      return JSON.parse(fs.readFileSync(p, "utf8"));
    } catch {
      // 該当パスに存在しないか読み込めない場合は次の候補パスを試す
    }
  }
  throw swapError("新しいゲームの package.json を読めません", "corrupted");
}

/**
 * 本体入れ替えスクリプトをデタッチ状態の別プロセスで起動する（現在のゲーム終了を待ってから入れ替える）。
 * launchArgs には Linux で新バージョンを再起動する際に引き継ぐ起動引数を指定する。
 * @param {SwapPlan} plan
 * @param {string} platform
 * @param {number} pid
 * @param {number} [waitSeconds]
 * @param {readonly string[]} [launchArgs]
 */
function launchSwap(plan, platform, pid, waitSeconds = START_WAIT_SECONDS, launchArgs = []) {
  if (!plan.incoming) throw new Error("入れ替える新しいバージョンがありません（先に prepare を呼びます）");
  fs.mkdirSync(plan.work, { recursive: true });
  fs.rmSync(plan.result, { force: true });
  fs.rmSync(plan.started, { force: true });
  const script = path.join(plan.work, "swap.sh");
  fs.writeFileSync(script, platform === "darwin" ? MAC_SWAP_SCRIPT : LINUX_SWAP_SCRIPT);
  const args = [script, String(pid), plan.target, plan.incoming, plan.backup, plan.result, plan.started, String(waitSeconds), ...(platform === "darwin" ? [] : [plan.exe, ...launchArgs])];
  const out = fs.openSync(path.join(plan.work, "swap.log"), "w");
  try {
    const child = spawn("/bin/sh", args, { detached: true, stdio: ["ignore", out, out], cwd: plan.work });
    child.unref();
  } finally {
    fs.closeSync(out);
  }
  return args;
}

/**
 * @typedef {{ from: string, to: string, started: string, result: string, staging?: string }} Pending
 * @typedef {{ kind: "updated", from: string, to: string, confirm(): void } | { kind: "failed", code: string, from: string, to: string }} PendingCheck
 */

/**
 * アプリ起動時に前回の入れ替え状態を確認する。pendingFile は入れ替え開始前に保存した状態ファイル（{ from, to, started, result, staging }）。
 * 現在のバージョンが to と一致していれば、起動完了マーカーを書き込む confirm() を含む結果を返す
 * （ゲーム画面の初期表示後に confirm() を呼ぶと入れ替えスクリプトが旧バージョンを削除する。呼ばれずに終了した場合は旧バージョンへロールバックされる）。
 * 一致しない場合は失敗コード（result の code）を返し、状態ファイルと一時ディレクトリを削除する。状態ファイルが無ければ null を返す。
 * @param {string} pendingFile
 * @param {string} version
 * @returns {PendingCheck | null}
 */
function checkPending(pendingFile, version) {
  /** @type {Pending} */
  let pending;
  try {
    pending = JSON.parse(fs.readFileSync(pendingFile, "utf8"));
  } catch {
    // 状態ファイルが存在しないか読み込めない場合は保留中の更新なしとみなす
    return null;
  }
  if (version === pending.to) {
    let done = false;
    return {
      kind: "updated",
      from: pending.from,
      to: pending.to,
      confirm() {
        if (done) return;
        done = true;
        try {
          fs.mkdirSync(path.dirname(pending.started), { recursive: true });
          fs.writeFileSync(pending.started, version);
        } catch {
          // マーカーの書き込みに失敗した場合はスクリプト側のタイムアウトによるロールバックに委ねる
        }
        fs.rmSync(pendingFile, { force: true });
        if (pending.staging) {
          fs.rmSync(pending.staging, { recursive: true, force: true });
          fs.rmSync(`${pending.staging}.dir`, { recursive: true, force: true });
        }
      },
    };
  }
  let code = "unknown";
  try {
    code = JSON.parse(fs.readFileSync(pending.result, "utf8")).code || code;
  } catch {
    // 結果ファイルが書き出される前に中断された場合は既定コード（unknown）のままクリーンアップする
  }
  fs.rmSync(pendingFile, { force: true });
  if (pending.staging) fs.rmSync(pending.staging, { recursive: true, force: true });
  return { kind: "failed", code, from: pending.from, to: pending.to };
}

/**
 * アプリ起動時に前回の入れ替え結果を確認し、更新成功時は即座に起動完了マーカーを書き込んで確定させる（checkPending の即時確定版）。
 * @param {string} pendingFile
 * @param {string} version
 */
function settle(pendingFile, version) {
  const r = checkPending(pendingFile, version);
  if (r?.kind !== "updated") return r;
  r.confirm();
  return { kind: r.kind, from: r.from, to: r.to };
}

module.exports = { START_WAIT_SECONDS, MAC_SWAP_SCRIPT, LINUX_SWAP_SCRIPT, appLocation, swappableArchive, canReplace, swapPlan, prepare, readAppPackage, launchSwap, checkPending, settle };
