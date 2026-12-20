// @ts-check
/**
 * エクスポートされたデスクトップ版のセーブファイル読み書き処理（main.cjs とテストから参照）。
 * - ストレージキーごとに 1 つの JSON ファイルとして保存する。ポータブル保存時（実行ファイル横）はユーザーがファイル名から判別しやすいよう
 *   プロジェクト接頭辞（liminalia:<id>:）を除去し、":" を "_" に置換する（例: slot:0 → slot_0.json。元の "_" は %5F にエスケープ）。
 *   OS 標準の保存先では互換性のためキー全体を URL エンコードしたファイル名を使用する
 * - 書き込み途中のクラッシュによる破損を防ぐため、一時ファイルへ書き出してからアトミックにリネームする。
 *   上書き前に既存の正常データを .bak に退避し、読み込み時に本体が破損・欠損していれば .bak から自動復旧して本体ファイルも修復する
 * - Windows ではウイルス対策ソフトやクラウド同期が一時的にファイルをロックして EPERM / EBUSY 等が発生することがあるため、短い待機を挟んでリトライする。
 *   リトライ上限を超えても失敗した場合はエラー情報を返し、ゲーム画面側で保存失敗を通知できるようにする
 * - 書き込み・削除は送信順にキューで直列実行する（リトライ待機中に後続の同一キー書き込みが追い越して古い値で上書きするのを防ぐため）
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");

/**
 * @typedef {{ ok: true } | { ok: false, code: string, message: string }} WriteResult
 * @typedef {Pick<typeof fsp, "mkdir" | "writeFile" | "rename" | "rm"> & { readFile?: typeof fsp.readFile }} FileOps
 */

/** リトライ対象のエラーコード。Windows ではファイルロック時に EPERM / EBUSY / EACCES が返ることがある（POSIX 系の EACCES / EPERM は権限エラーのためリトライしない）。 */
const RETRY_CODES = process.platform === "win32" ? ["EPERM", "EBUSY", "EACCES", "EAGAIN"] : ["EBUSY", "EAGAIN"];
/** リトライ時のバックオフ待機時間（ミリ秒。合計約 1.55 秒）。 */
const RETRY_DELAYS = [50, 100, 200, 400, 800];
const SEALED_PREFIX = "lm1:";
const DEVICE_ID_FILE = ".device-id";

/** @param {unknown} e */
function errorCode(e) {
  return e && typeof e === "object" && "code" in e && typeof e.code === "string" ? e.code : "";
}

/** @param {unknown} e */
function errorMessage(e) {
  return e instanceof Error ? e.message : String(e);
}

/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 文字列のチェックサムを計算する（storage.ts の checksum と同一の cyrb53 ハッシュ）。
 * @param {string} text
 * @param {string} salt
 */
function checksum(text, salt) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (const s of [salt, "\u0000", text]) {
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 2654435761);
      h2 = Math.imul(h2 ^ c, 1597334677);
    }
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * プロジェクト ID から派生させたバイト列で XOR 難読化・復号を行う（storage.ts の mix と同一ロジック）。
 * @param {Uint8Array} bytes
 * @param {string} projectId
 */
function mix(bytes, projectId) {
  const out = Buffer.allocUnsafe(bytes.length);
  let x = Number.parseInt(checksum(projectId, "liminalia").slice(0, 8), 36) >>> 0 || 0x9e3779b9;
  for (let i = 0; i < bytes.length; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out[i] = (bytes[i] ?? 0) ^ (x & 0xff);
  }
  return out;
}

/**
 * ストレージキー（liminalia:<projectId>:...）からプロジェクト ID を抽出する。該当しない形式の場合は空文字を返す。
 * @param {string | undefined} key
 */
function projectIdFromKey(key) {
  if (typeof key !== "string" || !key.startsWith("liminalia:")) return "";
  const rest = key.slice("liminalia:".length);
  const sep = rest.indexOf(":");
  return sep > 0 ? rest.slice(0, sep) : "";
}

/**
 * ファイル名から元のストレージキーを推定する（OS 標準保存先の liminalia%3A<id>%3A... 形式用）。
 * @param {string} file
 */
function keyHintFromFile(file) {
  const base = path.basename(file);
  const stem = base.endsWith(".json") ? base.slice(0, -".json".length) : base;
  if (!stem.startsWith("liminalia%3A")) return "";
  try {
    return decodeURIComponent(stem);
  } catch {
    // パーセントエンコードされていない任意のファイル名はキー情報なしとして扱う
    return "";
  }
}

/**
 * 保存されたセーブ文字列が破損していないか検証する（通常の JSON 文字列、または saves.protect の lm1: 保護形式）。
 * @param {unknown} raw
 * @param {string} [key]
 * @returns {raw is string}
 */
function isValidSaveValue(raw, key) {
  if (typeof raw !== "string" || raw.trim() === "") return false;
  if (raw.startsWith(SEALED_PREFIX)) {
    const rest = raw.slice(SEALED_PREFIX.length);
    const at = rest.indexOf(":");
    if (at <= 0) return false;
    const tag = rest.slice(0, at);
    const b64 = rest.slice(at + 1);
    if (!/^[0-9a-z]+$/.test(tag) || b64.length === 0 || b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return false;
    const projectId = projectIdFromKey(key);
    if (!projectId) return true;
    try {
      const json = mix(Buffer.from(b64, "base64"), projectId).toString("utf8");
      if (checksum(json, projectId) !== tag) return false;
      JSON.parse(json);
      return true;
    } catch {
      // 復号後が JSON でない、または Base64 が壊れている場合は破損とみなす
      return false;
    }
  }
  try {
    JSON.parse(raw);
    return true;
  } catch {
    // 途中で切れた JSON や NUL 埋めファイルは破損とみなす
    return false;
  }
}

/**
 * 上書き前に現在のファイルが正常なら .bak 世代として退避する（現在値が壊れていれば健全な .bak を上書きしない）。
 * @param {string} file
 * @param {FileOps} ops
 * @param {boolean} customFs
 */
async function rotateBackupIfHealthy(file, ops, customFs) {
  const reader = ops.readFile ?? fsp.readFile;
  /** @type {string | null} */
  let prev = null;
  try {
    prev = await reader(file, "utf8");
  } catch {
    // 初回書き込みで元ファイルがまだ無い場合は退避不要
    return;
  }
  if (!isValidSaveValue(prev, keyHintFromFile(file))) return;
  const bak = `${file}.bak`;
  try {
    if (customFs) {
      await ops.writeFile(bak, prev);
    } else {
      const bakTmp = `${bak}.tmp`;
      await fsp.writeFile(bakTmp, prev);
      await fsp.rename(bakTmp, bak).catch(async (err) => {
        await fsp.rm(bakTmp, { force: true }).catch(() => {
          // 一時ファイルの片付け失敗は本体の保存に影響させない
        });
        throw err;
      });
    }
  } catch {
    // .bak の退避失敗で本体のセーブ書き込み自体は止めない
  }
}

/**
 * セーブ値を一時ファイル経由のアトミック置換でファイルへ書き込む。置換前に直前の正常世代を .bak として退避する。
 * ファイルロック等の一時的なエラー時はバックオフ付きでリトライする。
 * @param {string} file
 * @param {string} value
 * @param {{ delays?: readonly number[], retry?: readonly string[], fs?: FileOps }} [o] テスト用の待機時間・リトライ対象コード・ファイル操作差し替え
 * @returns {Promise<WriteResult>}
 */
async function writeSafely(file, value, o = {}) {
  if (!o.fs) {
    try {
      recoverRestore(path.dirname(file));
    } catch (e) {
      return { ok: false, code: errorCode(e), message: errorMessage(e) };
    }
  }
  const delays = o.delays ?? RETRY_DELAYS;
  const retry = o.retry ?? RETRY_CODES;
  const ops = o.fs ?? fsp;
  const customFs = Boolean(o.fs);
  const tmp = `${file}.tmp`;
  let backedUp = false;
  for (let attempt = 0; ; attempt++) {
    try {
      await ops.mkdir(path.dirname(file), { recursive: true });
      await ops.writeFile(tmp, value);
      if (!backedUp) {
        await rotateBackupIfHealthy(file, ops, customFs);
        backedUp = true;
      }
      await ops.rename(tmp, file);
      return { ok: true };
    } catch (e) {
      const code = errorCode(e);
      const wait = delays[attempt];
      if (retry.includes(code) && wait !== undefined) {
        await sleep(wait);
        continue;
      }
      // 元の書き込みエラーの返却を優先する。一時ファイルが残っても次回書き込み時に別のランダム名で処理される
      await ops.rm(tmp, { force: true }).catch(() => {
        // 一時ファイルの削除失敗は無視して元の失敗コードを返す
      });
      return { ok: false, code, message: errorMessage(e) };
    }
  }
}

/**
 * セーブファイルを削除する（存在しない場合は何もしない。.bak 世代も併せて削除する）。
 * ファイルロック等の一時的なエラー時はバックオフ付きでリトライする。
 * @param {string} file
 * @param {{ delays?: readonly number[], retry?: readonly string[], fs?: FileOps }} [o]
 * @returns {Promise<WriteResult>}
 */
async function removeSafely(file, o = {}) {
  if (!o.fs) {
    try {
      recoverRestore(path.dirname(file));
    } catch (e) {
      return { ok: false, code: errorCode(e), message: errorMessage(e) };
    }
  }
  const delays = o.delays ?? RETRY_DELAYS;
  const retry = o.retry ?? RETRY_CODES;
  const ops = o.fs ?? fsp;
  for (let attempt = 0; ; attempt++) {
    try {
      await ops.rm(file, { force: true });
      await ops.rm(`${file}.bak`, { force: true });
      return { ok: true };
    } catch (e) {
      const code = errorCode(e);
      const wait = delays[attempt];
      if (retry.includes(code) && wait !== undefined) {
        await sleep(wait);
        continue;
      }
      return { ok: false, code, message: errorMessage(e) };
    }
  }
}

/**
 * 非同期タスクを投入順に1件ずつ直列実行するキューを生成する。
 * run() は先行タスク完了後に task を実行して結果を返し、idle() はそれまでに投入された全タスクの完了を待機する。
 * @returns {{ run<T>(task: () => Promise<T>): Promise<T>, idle(): Promise<void> }}
 */
function createQueue() {
  /** @type {Promise<unknown>} */
  let tail = Promise.resolve();
  return {
    run(task) {
      const p = tail.then(task, task);
      // エラーは呼び出し側が p で受け取るため、キュー自体のチェーンは止めずに後続タスクへ進める
      tail = p.catch(() => {
        // 先行タスクの失敗は呼び出し側へ伝播済みのためキューは継続する
      });
      return p;
    },
    idle() {
      return tail.then(() => undefined);
    },
  };
}

/**
 * ストレージキーに対応するセーブファイルのパスを返す。
 * prefix にはポータブル保存時にファイル名から除去するキー接頭辞（liminalia:<id>:）を渡す（OS 標準保存先では null）。
 * @param {string} dir
 * @param {string} key
 * @param {string | null} prefix
 */
function fileOf(dir, key, prefix) {
  if (prefix && key.startsWith(prefix)) return path.join(dir, `${encodeURIComponent(key.slice(prefix.length)).replace(/_/g, "%5F").replace(/%3A/g, "_")}.json`);
  return path.join(dir, `${encodeURIComponent(key)}.json`);
}

/**
 * ファイル名のベース部分（.json を除いた文字列）から元のストレージキーを復元する。
 * @param {string} name
 * @param {string | null} prefix
 */
function keyFromStem(name, prefix) {
  return prefix && !name.startsWith("liminalia%3A") ? prefix + decodeURIComponent(name.replace(/_/g, "%3A")) : decodeURIComponent(name);
}

// ポータブル版では保存先に Electron の system/ もある。フォルダごと交換せず、対象の本体と .bak だけを切り替える。
const RESTORE = ".liminalia-restore-v1";
/** @param {string | Buffer} raw */
const digest = (raw) => crypto.createHash("sha256").update(raw).digest("hex");

/** @param {string} file */
function currentValue(file) {
  try {
    if (!fs.lstatSync(file).isFile()) throw new Error("セーブが通常のファイルではありません");
    return fs.readFileSync(file, "utf8");
  } catch (e) {
    if (errorCode(e) === "ENOENT") return null;
    throw e;
  }
}

/** @param {string} tmp */
function discardRestore(tmp) {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch (e) {
    // 確定後はロールバックしない。一時ファイルの削除失敗は記録だけする。
    console.warn("セーブ復元の作業ファイルを削除できません", e);
  }
}

/**
 * 旧ファイルを退避してから確定するまでの間に中断した復元を取り消す。
 * 新しいファイルを「次」へ戻してから原本を戻すため、復旧中に止まってもやり直せる。
 * @param {string} dir
 */
function recoverRestore(dir) {
  const journal = path.join(dir, RESTORE);
  if (!fs.existsSync(journal)) return;
  const old = path.join(journal, "old");
  const next = path.join(journal, "next");
  const plan = path.join(journal, "plan");
  if (![journal, old, next].every((p) => fs.lstatSync(p).isDirectory()) || !fs.lstatSync(plan).isFile()) throw new Error("セーブ復元の記録を確認できません");
  const entries = JSON.parse(fs.readFileSync(plan, "utf8"));
  if (!Array.isArray(entries) || fs.readdirSync(journal).length !== 3) throw new Error("セーブ復元の記録を読めません");
  const names = new Set();
  for (const [name, hash] of entries) {
    if (typeof name !== "string" || !/^[\w%!'()~*.-]+\.json(?:\.bak)?$/.test(name) || names.has(name)) throw new Error("セーブ復元のファイル名が不正です");
    if (hash !== null && (typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash))) throw new Error("セーブ復元の照合情報が不正です");
    names.add(name);
  }
  for (const folder of [old, next]) {
    for (const item of fs.readdirSync(folder, { withFileTypes: true })) {
      if (!item.isFile() || !names.has(item.name)) throw new Error("セーブ復元の作業フォルダが変更されています");
    }
  }
  for (const [name, hash] of entries) {
    const file = path.join(dir, name);
    const saved = path.join(old, name);
    const staged = path.join(next, name);
    if (hash !== null && !fs.existsSync(staged)) {
      if (!fs.lstatSync(file).isFile() || digest(fs.readFileSync(file)) !== hash) throw new Error("セーブ復元中にファイルが変更されました");
      fs.renameSync(file, staged);
    }
    if (fs.existsSync(saved)) {
      if (fs.existsSync(file) || !fs.lstatSync(saved).isFile()) throw new Error("セーブ復元前のファイルを戻せません");
      fs.renameSync(saved, file);
    }
  }
  const done = path.join(dir, ".liminalia-rolled-back-" + crypto.randomBytes(10).toString("hex"));
  fs.renameSync(journal, done);
  discardRestore(done);
}

/**
 * 一括復元・比較付き保存。準備中は原本を変更しない。書き込みキュー内で実行し、照合から確定まで同期で行う。
 * @param {string} dir
 * @param {string | null} prefix
 * @param {Record<string, string | null>} expected
 * @param {Record<string, string | null>} changes
 * @param {{ rename?: (from: string, to: string) => void }} [o]
 * @returns {Promise<WriteResult>}
 */
async function replaceSafely(dir, prefix, expected, changes, o = {}) {
  const journal = path.join(dir, RESTORE);
  const rename = o.rename ?? fs.renameSync;
  /** @type {string | undefined} */
  let tmp;
  try {
    recoverRestore(dir);
    const keys = Object.keys(expected);
    if (keys.some((key) => !projectIdFromKey(key) || (expected[key] !== null && typeof expected[key] !== "string"))) throw new Error("セーブの照合元が不正です");
    /** @type {Map<string, string | null>} */
    const files = new Map();
    for (const [key, value] of Object.entries(changes)) {
      if (!Object.hasOwn(expected, key) || (value !== null && !isValidSaveValue(value, key))) throw new Error("セーブの変更内容が不正です");
      const name = path.basename(fileOf(dir, key, prefix));
      if (files.has(name)) throw new Error("セーブの保存先が重複しています");
      files.set(name, value);
      files.set(name + ".bak", value === null ? null : expected[key] ?? null);
    }
    await fsp.mkdir(dir, { recursive: true });
    tmp = await fsp.mkdtemp(path.join(dir, ".liminalia-prepare-"));
    await fsp.mkdir(path.join(tmp, "old"));
    await fsp.mkdir(path.join(tmp, "next"));
    /** @type {[string, string | null][]} */
    const plan = [];
    for (const [name, value] of files) {
      if (value !== null) await fsp.writeFile(path.join(tmp, "next", name), value, { flag: "wx", flush: true });
      plan.push([name, value === null ? null : digest(value)]);
    }
    await fsp.writeFile(path.join(tmp, "plan"), JSON.stringify(plan), { flush: true });
    for (const key of keys) {
      const file = fileOf(dir, key, prefix);
      if (currentValue(file) !== expected[key] || (expected[key] === null && currentValue(file + ".bak") !== null)) {
        return { ok: false, code: "CONFLICT", message: "セーブが別の場所で更新されました" };
      }
    }
    rename(tmp, journal);
    try {
      for (const [name, value] of files) {
        const file = path.join(dir, name);
        if (fs.existsSync(file)) {
          if (!fs.lstatSync(file).isFile()) throw new Error("セーブの置き換え先が通常のファイルではありません");
          rename(file, path.join(journal, "old", name));
        }
        if (value !== null) rename(path.join(journal, "next", name), file);
      }
      rename(journal, tmp); // ここで確定。以後は原本の退避だけが残る。
    } catch (e) {
      recoverRestore(dir);
      throw e;
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, code: errorCode(e), message: errorMessage(e) };
  } finally {
    if (tmp) discardRestore(tmp);
  }
}

/**
 * 指定ディレクトリ内の全セーブデータを読み込む（ストレージキー → 保存文字列）。
 * 本体ファイル（.json）が破損または欠損していてバックアップ（.json.bak）が正常な場合は、.bak から自動復旧して本体ファイルも修復する。
 * 両方とも破損しているエントリはスキップする。
 * @param {string} dir
 * @param {string | null} prefix
 * @param {{ onRecover?: (key: string) => void }} [o]
 * @returns {Record<string, string>}
 */
function readSaves(dir, prefix, o = {}) {
  recoverRestore(dir);
  /** @type {Record<string, string>} */
  const out = {};
  if (!fs.existsSync(dir)) return out;
  /** @type {Set<string>} */
  const stems = new Set();
  for (const f of fs.readdirSync(dir)) {
    if (f.endsWith(".json")) stems.add(f.slice(0, -".json".length));
    else if (f.endsWith(".json.bak")) stems.add(f.slice(0, -".json.bak".length));
  }
  for (const name of stems) {
    /** @type {string} */
    let key;
    try {
      key = keyFromStem(name, prefix);
    } catch {
      // URL デコードできない不正なファイル名はセーブ対象外としてスキップする
      continue;
    }
    const jsonPath = path.join(dir, `${name}.json`);
    if (fs.existsSync(jsonPath)) {
      try {
        const raw = fs.readFileSync(jsonPath, "utf8");
        if (isValidSaveValue(raw, key)) {
          out[key] = raw;
          continue;
        }
      } catch {
        // 本体を読めない場合は下の .bak からの復旧を試みる
      }
    }
    const bakPath = path.join(dir, `${name}.json.bak`);
    if (!fs.existsSync(bakPath)) continue;
    try {
      const bakRaw = fs.readFileSync(bakPath, "utf8");
      if (!isValidSaveValue(bakRaw, key)) continue;
      out[key] = bakRaw;
      try {
        const healTmp = `${jsonPath}.tmp`;
        fs.writeFileSync(healTmp, bakRaw);
        fs.renameSync(healTmp, jsonPath);
      } catch {
        // 読み取り専用環境などで本体の書き戻しに失敗しても、メモリ上の復旧結果は返す
      }
      const notify = o.onRecover ?? ((/** @type {string} */ k) => console.warn(`破損したセーブデータを直前の世代（.bak）から復旧しました: ${k}`));
      notify(key);
    } catch {
      // .bak も破損または欠損している場合はスキップする
    }
  }
  return out;
}

/**
 * この端末固有の識別子を保存先フォルダの .device-id（*.json ではないため Steam Auto-Cloud で他端末と上書き競合しない）に用意して返す。
 * @param {string} dir
 * @returns {string}
 */
function ensureDeviceId(dir) {
  const file = path.join(dir, DEVICE_ID_FILE);
  try {
    if (fs.existsSync(file)) {
      const existing = fs.readFileSync(file, "utf8").trim();
      if (/^[a-z0-9]{8,32}$/.test(existing)) return existing;
    }
  } catch {
    // 既存の識別子が読めない場合は新しく採番する
  }
  const id = crypto.randomBytes(8).toString("hex");
  try {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, `${id}\n`);
    fs.renameSync(tmp, file);
  } catch {
    // 書き込めない環境でも、この起動中は採番した識別子を返す
  }
  return id;
}

/**
 * 旧保存先のセーブデータを現在の保存先へ移行コピーする（移行先にセーブが1件も存在しない場合のみ実行し、移行元は削除しない）。
 * コピーした件数を返す。旧バージョンの既定保存先（Windows / Linux の実行ファイル横 savedata/）から OS 標準の userData 配下への初回移行に使用する。
 * @param {{ dir: string, prefix: string | null }} from
 * @param {{ dir: string, prefix: string | null }} to
 */
function carrySaves(from, to) {
  if (path.resolve(from.dir) === path.resolve(to.dir)) return 0;
  if (Object.keys(readSaves(to.dir, to.prefix)).length > 0) return 0;
  const found = readSaves(from.dir, from.prefix);
  const keys = Object.keys(found);
  if (keys.length === 0) return 0;
  fs.mkdirSync(to.dir, { recursive: true });
  for (const key of keys) {
    const file = fileOf(to.dir, key, to.prefix);
    fs.writeFileSync(`${file}.tmp`, found[key] ?? "");
    fs.renameSync(`${file}.tmp`, file);
  }
  return keys.length;
}

module.exports = {
  RETRY_CODES,
  RETRY_DELAYS,
  isValidSaveValue,
  writeSafely,
  removeSafely,
  replaceSafely,
  createQueue,
  fileOf,
  readSaves,
  ensureDeviceId,
  carrySaves,
};
