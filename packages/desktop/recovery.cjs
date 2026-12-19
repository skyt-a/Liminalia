// @ts-check
/**
 * エクスポートされたデスクトップ版のクラッシュログ管理と GPU フォールバック処理（main.cjs とテストから参照）。
 * - クラッシュログ（保存先の logs/crash-<日時>.log）は最新の KEEP_LOGS 件のみ保持し、古いログを自動削除する
 * - レンダラープロセスが短時間に連続クラッシュした場合は自動リロードを打ち切り（crashCounter）、次回起動時から GPU を無効化するフラグファイル（gpu.json）を作成する。
 *   フラグはアプリのバージョンが変わるまで有効（アップデートで解消している可能性があるため、バージョン更新時に GPU を再有効化する）
 */
const fs = require("node:fs");
const path = require("node:path");

/** 保持するクラッシュログの最大件数。 */
const KEEP_LOGS = 20;

/**
 * クラッシュログをファイルに書き出し、古いログを整理する。
 * 書き込んだファイルパスを返す（書き込みに失敗した場合はプレイ継続を優先して何もせず null を返す）。
 * @param {string} dir
 * @param {string} text
 * @param {{ keep?: number, now?: Date }} [o]
 */
function writeCrashLog(dir, text, o = {}) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `crash-${(o.now ?? new Date()).toISOString().replace(/[:.]/g, "-")}.log`);
    fs.writeFileSync(file, text);
    pruneLogs(dir, o.keep ?? KEEP_LOGS);
    return file;
  } catch {
    // ログの書き込みに失敗してもレンダラーのリロード処理は継続する
    return null;
  }
}

/**
 * クラッシュログ（crash-*.log）を新しい順に keep 件だけ残して削除する（ファイル名の日時順＝作成順）。
 * @param {string} dir
 * @param {number} keep
 */
function pruneLogs(dir, keep) {
  let names;
  try {
    names = fs.readdirSync(dir).filter((n) => n.startsWith("crash-") && n.endsWith(".log"));
  } catch {
    // ログディレクトリを読み取れない場合は削除処理をスキップする
    return;
  }
  names.sort();
  for (const n of names.slice(0, Math.max(0, names.length - keep))) {
    try {
      fs.rmSync(path.join(dir, n), { force: true });
    } catch {
      // 個別ログの削除に失敗しても残りの処理を継続する
    }
  }
}

/**
 * 短時間の連続クラッシュをカウントする。record() でクラッシュ時刻を記録し、直近 within ミリ秒以内に limit 回に達したら true を返す。
 * @param {{ limit?: number, within?: number, now?: () => number }} [o]
 */
function crashCounter(o = {}) {
  const limit = o.limit ?? 3;
  const within = o.within ?? 60_000;
  const now = o.now ?? Date.now;
  /** @type {number[]} */
  let times = [];
  return {
    record() {
      const t = now();
      times = [...times.filter((x) => t - x < within), t];
      return times.length >= limit;
    },
    reset() {
      times = [];
    },
  };
}

/**
 * GPU 無効化フラグが有効か判定する。記録時のバージョンと現在のバージョンが異なる場合はフラグファイルを削除して false を返す（新バージョンで GPU を再試行する）。
 * @param {string} file
 * @param {string} version
 */
function gpuOff(file, version) {
  let mark;
  try {
    mark = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    // フラグファイルが存在しないか読み取れない場合は GPU を無効化しない
    return false;
  }
  if (mark && mark.disabled === true && mark.version === version) return true;
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // 古いフラグファイルの削除に失敗しても GPU 有効のまま起動する
  }
  return false;
}

/**
 * 次回起動時から GPU を無効化するフラグファイルを書き出す。書き込みに成功したら true を返す。
 * @param {string} file
 * @param {string} version
 * @param {string} reason
 */
function turnGpuOff(file, version, reason) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ disabled: true, version, reason, date: new Date().toISOString() }, null, 2));
    return true;
  } catch {
    // フラグファイルの書き込みに失敗した場合は次回起動時も GPU 有効のままとなる（連続クラッシュ上限は起動ごとに別途カウントされる）
    return false;
  }
}

module.exports = { KEEP_LOGS, writeCrashLog, pruneLogs, crashCounter, gpuOff, turnGpuOff };
