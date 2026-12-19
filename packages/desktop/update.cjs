// @ts-check
/**
 * アップデートマニフェストの検証・差分計算および追加パックの適用処理（デスクトップ版の main.cjs と CLI の lim update-manifest で共用）。
 *
 * 更新マニフェストの構造（liminalia.json の build.update.url に配置する JSON）:
 * {
 *   "format": "liminalia-update", "formatVersion": 1,
 *   "app": {                                  // アプリ本体の更新情報（任意）
 *     "version": "1.2.0", "page": "https://...", "notes": "..." または { "ja": "...", "en": "..." },
 *     "files": { "windows": { "url", "sha256", "size" }, "mac": {...}, "linux": {...} }
 *     // macOS をアーキテクチャ別に配布する場合は mac-arm64 / mac-x64 も指定可能（planUpdate に arch を渡すデスクトップ版 Studio 等が参照）
 *   },
 *   "packs": [                                // 追加パック（lim pack の出力を zip 化したもの。任意）
 *     { "id": "patch1", "version": "1.0.1", "requires": "1.0.0", "title": "...", "notes": ..., "url", "sha256", "size" }
 *   ]
 * }
 * 各 URL はマニフェスト URL からの相対パスも指定可能。スキームは https のみ許可（ローカル検証用の localhost http は例外として許可）。sha256 は必須。
 *
 * 追加パックは userData/packs/<id>/ に展開する（署名済みアプリバンドル内の resources/packs は書き換え不可な場合があるため）。
 * 展開途中で中断しても既存パックが破損しないよう、一時ディレクトリに展開してからリネームで入れ替える。
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

/**
 * @typedef {string | Record<string, string>} Notes
 * @typedef {{ url: string, sha256: string, size?: number }} UpdateFile
 * @typedef {UpdateFile & { id: string, version: string, requires?: string, title?: string, notes?: Notes }} PackEntry
 * @typedef {{ version: string, page?: string, notes?: Notes, files?: Record<string, UpdateFile> }} AppEntry
 * @typedef {{ format: "liminalia-update", formatVersion: 1, app?: AppEntry, packs?: PackEntry[] }} UpdateManifest
 * @typedef {{ version: string, page?: string, notes?: Notes, file?: UpdateFile }} AppUpdate
 * @typedef {{ app: AppUpdate | null, packs: PackEntry[] }} UpdatePlan
 */

const FORMAT = /** @type {const} */ ("liminalia-update");
const PLATFORMS = ["windows", "mac", "linux", "mac-arm64", "mac-x64"];
const ID = /^[A-Za-z0-9_-]+$/;
const SHA256 = /^[0-9a-f]{64}$/;

/**
 * @typedef {"network" | "corrupted" | "verify" | "disk" | "unknown"} UpdateErrorCode
 */

/**
 * 内部詳細の文言を保ったまま、プレイヤー向け表示用の分類コードを付与する。
 * @param {string} msg
 * @param {UpdateErrorCode} code
 */
function updateError(msg, code) {
  return Object.assign(new Error(msg), { updateCode: code });
}

/**
 * プレイヤー向けのエラー種別を返す（生の例外文言はログのみに残し、画面へは出さない）。
 * @param {unknown} e
 * @returns {UpdateErrorCode}
 */
function classifyUpdateError(e) {
  if (e && typeof e === "object") {
    const u = /** @type {{ updateCode?: unknown, code?: unknown, name?: unknown }} */ (e);
    if (u.updateCode === "network" || u.updateCode === "corrupted" || u.updateCode === "verify" || u.updateCode === "disk") return u.updateCode;
    const code = typeof u.code === "string" ? u.code : "";
    if (["ENOSPC", "EACCES", "EPERM", "EROFS", "EBUSY"].includes(code)) return "disk";
    if (["ENOTFOUND", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "ERR_NETWORK", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET"].includes(code)) return "network";
    if (code.startsWith("Z_")) return "corrupted";
    if (u.name === "AbortError" || u.name === "TimeoutError") return "network";
    if (e instanceof TypeError && /fetch|network|load/i.test(e.message)) return "network";
  }
  const msg = e instanceof Error ? e.message : String(e);
  if (/ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_|ERR_TIMED_OUT|ERR_NETWORK_CHANGED|ERR_SSL_|net::ERR_/i.test(msg)) return "network";
  if (/sha256|CRC|zip64|中央ディレクトリ|zip が壊れ|zip ではありません|pack\.json がありません|大きさが合いません|圧縮の方式/i.test(msg)) return "corrupted";
  if (/署名|CFBundleIdentifier|一致しません|違います|展開先の外|リンクがあります|https ではない|package\.json/i.test(msg)) return "verify";
  return "unknown";
}

/**
 * セマンティックバージョン文字列を比較する（例: 1.2.10 > 1.2.9、プレリリース付きの 1.0.0-beta は 1.0.0 より前）。
 * a の方が新しければ正、古ければ負、同一なら 0 を返す。
 * @param {string} a
 * @param {string} b
 */
function compareVersions(a, b) {
  /** @param {string} v */
  const split = (v) => {
    const [main = "", pre] = String(v).trim().replace(/^v/, "").split("-", 2);
    return { nums: main.split(".").map((x) => Number.parseInt(x, 10) || 0), pre: pre ?? null };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  if (x.pre === y.pre) return 0;
  if (x.pre === null) return 1;
  if (y.pre === null) return -1;
  return x.pre.localeCompare(y.pre, "en", { numeric: true }) > 0 ? 1 : -1;
}

/**
 * ダウンロード元として許可された URL スキームか判定する（https、またはローカル検証用の localhost / ループバック http のみ許可）。
 * @param {string} url
 */
function allowedUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol === "https:") return true;
    return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  } catch {
    // URL としてパースできない文字列は拒否する
    return false;
  }
}

/**
 * 更新マニフェストのスキーマを検証し、相対 URL を絶対 URL へ解決した正規化済みマニフェストとエラー一覧を返す。
 * base にはマニフェスト自体の取得元 URL を渡す。
 * @param {any} json 取得した未検証 JSON
 * @param {string} [base]
 * @returns {{ manifest: UpdateManifest | null, problems: string[] }}
 */
function validateManifest(json, base) {
  /** @type {string[]} */
  const problems = [];
  /** @param {any} v */
  const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
  /** @param {any} v */
  const str = (v) => typeof v === "string" && v.trim() !== "";
  /** @param {any} v @param {string} where @returns {Notes | undefined} */
  const notes = (v, where) => {
    if (v === undefined) return undefined;
    if (typeof v === "string") return v;
    if (isObj(v) && Object.values(v).every((x) => typeof x === "string")) return v;
    problems.push(`${where}.notes は文字列か、言語 → 文字列で書きます`);
    return undefined;
  };
  /** @param {any} v @param {string} where @returns {string | null} */
  const url = (v, where) => {
    if (!str(v)) {
      problems.push(`${where}.url がありません`);
      return null;
    }
    let abs;
    try {
      abs = base ? new URL(v, base).toString() : new URL(v).toString();
    } catch {
      // 不正な URL 文字列は problems に記録してスキップする
      problems.push(`${where}.url が URL ではありません: ${v}`);
      return null;
    }
    if (!allowedUrl(abs)) problems.push(`${where}.url は https で書きます: ${abs}`);
    return abs;
  };
  /** @param {any} v @param {string} where @returns {UpdateFile | null} */
  const file = (v, where) => {
    if (!isObj(v)) {
      problems.push(`${where} は { url, sha256, size } で書きます`);
      return null;
    }
    const u = url(v.url, where);
    const sha256 = typeof v.sha256 === "string" ? v.sha256.toLowerCase() : "";
    if (!SHA256.test(sha256)) problems.push(`${where}.sha256 は 64 桁の 16 進数で書きます`);
    if (v.size !== undefined && !(Number.isInteger(v.size) && v.size >= 0)) problems.push(`${where}.size は 0 以上の整数で書きます`);
    return u ? { url: u, sha256, ...(Number.isInteger(v.size) ? { size: v.size } : {}) } : null;
  };
  if (!isObj(json)) return { manifest: null, problems: ["マニフェストが JSON のオブジェクトではありません"] };
  if (json.format !== FORMAT) problems.push(`format が "${FORMAT}" ではありません`);
  if (json.formatVersion !== 1) problems.push("formatVersion は 1 です");
  /** @type {UpdateManifest} */
  const out = { format: FORMAT, formatVersion: 1 };
  if (json.app !== undefined) {
    const a = json.app;
    if (!isObj(a) || !str(a.version)) problems.push("app.version がありません");
    else {
      /** @type {AppEntry} */
      const app = { version: a.version.trim() };
      if (a.page !== undefined) {
        const page = url(a.page, "app.page");
        if (page) app.page = page;
      }
      const n = notes(a.notes, "app");
      if (n !== undefined) app.notes = n;
      if (a.files !== undefined) {
        if (!isObj(a.files)) problems.push("app.files は OS（windows、mac、linux）→ ファイルで書きます");
        else {
          /** @type {Record<string, UpdateFile>} */
          const files = {};
          app.files = files;
          for (const [os, f] of Object.entries(a.files)) {
            if (!PLATFORMS.includes(os)) {
              problems.push(`app.files の ${os} は windows、mac、linux、mac-arm64、mac-x64 のどれかです`);
              continue;
            }
            const ok = file(f, `app.files.${os}`);
            if (ok) files[os] = ok;
          }
        }
      }
      if (!app.page && !app.files) problems.push("app には page（ダウンロードのページ）か files（OS ごとのファイル）を書きます");
      out.app = app;
    }
  }
  if (json.packs !== undefined) {
    if (!Array.isArray(json.packs)) problems.push("packs は配列で書きます");
    else {
      /** @type {PackEntry[]} */
      const packs = [];
      out.packs = packs;
      json.packs.forEach((/** @type {any} */ p, /** @type {number} */ i) => {
        const where = `packs[${i}]`;
        if (!isObj(p) || !str(p.id) || !ID.test(p.id)) return void problems.push(`${where}.id は英数字、_、- で書きます`);
        if (!str(p.version)) return void problems.push(`${where}.version がありません`);
        const f = file(p, where);
        if (!f) return;
        /** @type {PackEntry} */
        const pack = { id: p.id, version: p.version.trim(), ...f };
        if (p.requires !== undefined) {
          if (!str(p.requires)) problems.push(`${where}.requires は本体のバージョンで書きます`);
          else pack.requires = p.requires.trim();
        }
        if (str(p.title)) pack.title = p.title;
        const n = notes(p.notes, where);
        if (n !== undefined) pack.notes = n;
        packs.push(pack);
      });
      const ids = packs.map((p) => `${p.id}@${p.requires ?? ""}`);
      for (const [i, id] of ids.entries()) if (ids.indexOf(id) !== i) problems.push(`packs に同じ本体のバージョン向けの ${id.split("@")[0]} が二つあります`);
    }
  }
  if (!out.app && !out.packs) problems.push("app か packs のどちらかを書きます");
  return { manifest: problems.length === 0 ? out : null, problems };
}

/**
 * 現在の環境に対して適用可能な更新プランを算出する。
 * appVersion は現在の本体バージョン、platform は "windows" | "mac" | "linux"、installed は導入済みパックのバージョンマップ（id → version）。
 * arch（任意）を指定した場合は、本体アーカイブの検索時に `<platform>-<arch>` を `<platform>` より優先する。
 * パックは本体バージョン要件を満たし（requires 未指定または現在の appVersion と一致）、かつ未導入またはより新しいバージョンのものを抽出する。
 * @param {UpdateManifest} manifest
 * @param {{ appVersion: string, platform: string, arch?: string | undefined, installed: Record<string, string> }} o
 * @returns {UpdatePlan}
 */
function planUpdate(manifest, o) {
  const file = (o.arch && manifest.app?.files?.[`${o.platform}-${o.arch}`]) || manifest.app?.files?.[o.platform];
  /** @type {AppUpdate | null} */
  const app = manifest.app && compareVersions(manifest.app.version, o.appVersion) > 0 ? { version: manifest.app.version, ...(manifest.app.page ? { page: manifest.app.page } : {}), ...(manifest.app.notes !== undefined ? { notes: manifest.app.notes } : {}), ...(file ? { file } : {}) } : null;
  // 配布ページ URL も現在の OS 向けアーカイブも存在しない本体更新は、案内手段がないため対象外とする
  const appUpdate = app && (app.page || app.file) ? app : null;
  const packs = (manifest.packs ?? []).filter((p) => {
    const installed = o.installed[p.id];
    return (p.requires === undefined || compareVersions(p.requires, o.appVersion) === 0) && (installed === undefined || compareVersions(p.version, installed) > 0);
  });
  return { app: appUpdate, packs };
}

/**
 * 指定言語に対応するリリースノート文字列を選択する（単一文字列ならそのまま返し、辞書形式なら指定言語 → 英語 → 先頭エントリの順にフォールバックする）。
 * @param {Notes | undefined | null} notes
 * @param {string} language
 * @returns {string}
 */
function pickNotes(notes, language) {
  if (notes === undefined || notes === null) return "";
  if (typeof notes === "string") return notes;
  const lang = String(language || "").toLowerCase();
  return notes[lang] ?? notes[lang.split("-")[0] ?? ""] ?? notes.en ?? Object.values(notes)[0] ?? "";
}

/**
 * ファイルの SHA-256 ハッシュ値（小文字 16 進文字列）を計算する。
 * @param {string} file
 */
function sha256File(file) {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(1024 * 1024);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

/**
 * 指定 URL から dest へファイルをダウンロードし、ファイルサイズと SHA-256 ハッシュを検証する（不一致時はファイルを削除して例外を送出）。
 * ダウンロード中は dest.part に書き込み、検証完了後に dest へリネームする。fetchImpl には fetch 互換関数（Electron では net.fetch）を渡す。
 * @param {(url: string) => Promise<Response>} fetchImpl
 * @param {string} url
 * @param {string} dest
 * @param {{ sha256: string, size?: number | undefined }} expect
 * @param {(done: number, total: number) => void} [onProgress]
 * @returns {Promise<string>}
 */
async function download(fetchImpl, url, dest, expect, onProgress) {
  if (!allowedUrl(url)) throw updateError(`https ではない URL からはダウンロードしません: ${url}`, "verify");
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  const res = await fetchImpl(url);
  if (!res.ok || !res.body) throw updateError(`${url} をダウンロードできません（${res.status}）`, "network");
  const total = Number(res.headers.get("content-length")) || expect.size || 0;
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(part, "w");
  let got = 0;
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      got += chunk.length;
      if (expect.size !== undefined && got > expect.size) {
        // ストリームをキャンセルしてからサイズ超過エラーを送出する（cancel 自体の失敗は無視）
        await reader.cancel().catch(() => undefined);
        throw updateError(`${url} が指定された大きさ（${expect.size} バイト）より大きいため、ダウンロードを中止しました`, "corrupted");
      }
      hash.update(chunk);
      fs.writeSync(fd, chunk);
      if (onProgress) onProgress(got, total);
    }
    fs.closeSync(fd);
  } catch (e) {
    try {
      fs.closeSync(fd);
    } catch {
      // 既にクローズ済みの場合は無視する
    }
    fs.rmSync(part, { force: true });
    throw e;
  }
  const digest = hash.digest("hex");
  if (digest !== expect.sha256) {
    fs.rmSync(part, { force: true });
    throw updateError(`${path.basename(dest)} の sha256 がマニフェストと一致しません（${digest}）。ダウンロードしたファイルは使用しません`, "corrupted");
  }
  if (expect.size !== undefined && got !== expect.size) {
    fs.rmSync(part, { force: true });
    throw updateError(`${path.basename(dest)} の大きさがマニフェストと合いません（${got} バイト）`, "corrupted");
  }
  fs.renameSync(part, dest);
  return dest;
}

// ---- ZIP アーカイブ展開 ----

/**
 * ZIP アーカイブの中央ディレクトリを解析してエントリ一覧を返す（ZIP64 は非対応）。
 * @param {number} fd
 * @param {number} size
 */
function zipEntries(fd, size) {
  const tailSize = Math.min(size, 22 + 0xffff);
  const tail = Buffer.alloc(tailSize);
  fs.readSync(fd, tail, 0, tailSize, size - tailSize);
  let eocd = -1;
  for (let i = tailSize - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw updateError("zip ではありません（終わりの印が見つかりません）", "corrupted");
  const count = tail.readUInt16LE(eocd + 10);
  const cdSize = tail.readUInt32LE(eocd + 12);
  const cdOffset = tail.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw updateError("4 GB を超える zip（zip64）は扱えません", "corrupted");
  const cd = Buffer.alloc(cdSize);
  fs.readSync(fd, cd, 0, cdSize, cdOffset);
  const entries = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (cd.readUInt32LE(p) !== 0x02014b50) throw updateError("zip の中央ディレクトリが壊れています", "corrupted");
    const flags = cd.readUInt16LE(p + 8);
    const method = cd.readUInt16LE(p + 10);
    const crc = cd.readUInt32LE(p + 16);
    const compressed = cd.readUInt32LE(p + 20);
    const uncompressed = cd.readUInt32LE(p + 24);
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    const externalAttr = cd.readUInt32LE(p + 38);
    const offset = cd.readUInt32LE(p + 42);
    const nameBuf = cd.subarray(p + 46, p + 46 + nameLen);
    // 汎用ビットフラグの UTF-8 ビット（bit 11）が未設定でも、yazl 等の現行ツール出力に合わせて UTF-8 としてデコードする
    const name = nameBuf.toString("utf8");
    entries.push({ name, flags, method, crc, compressed, uncompressed, offset, symlink: ((externalAttr >>> 16) & 0o170000) === 0o120000 });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/**
 * ZIP 内のエントリ名を展開先ディレクトリ内の安全な相対パスに正規化する（ディレクトリトラバーサルや絶対パスは null を返す）。
 * @param {string} name
 */
function safeEntryPath(name) {
  const n = name.replace(/\\/g, "/");
  if (n.startsWith("/") || /^[A-Za-z]:/.test(n)) return null;
  const parts = n.split("/").filter((x) => x !== "" && x !== ".");
  if (parts.some((x) => x === "..")) return null;
  return parts.join("/");
}

/**
 * ZIP 内のエントリ情報一覧を返す（シンボリックリンクは symlink: true）。外部コマンド（ditto 等）で展開する前の事前安全性チェックに使用する。
 * @param {string} zipPath
 */
function listZip(zipPath) {
  const fd = fs.openSync(zipPath, "r");
  try {
    return zipEntries(fd, fs.fstatSync(fd).size).map((e) => ({ name: e.name, symlink: e.symlink }));
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * ZIP アーカイブを dir へ展開する（通常ファイルとディレクトリのみ対応。シンボリックリンクや展開先外へのパスはエラーにする）。
 * 展開したファイル数を返す。
 * @param {string} zipPath
 * @param {string} dir
 */
function extractZip(zipPath, dir) {
  const fd = fs.openSync(zipPath, "r");
  let files = 0;
  try {
    const entries = zipEntries(fd, fs.fstatSync(fd).size);
    for (const e of entries) {
      const rel = safeEntryPath(e.name);
      if (rel === null) throw updateError(`zip に展開先の外を指す名前があります: ${e.name}`, "verify");
      if (rel === "" || rel.startsWith("__MACOSX/")) continue;
      if (e.symlink) throw updateError(`zip にリンクがあります: ${e.name}`, "verify");
      const target = path.join(dir, ...rel.split("/"));
      if (e.name.endsWith("/")) {
        fs.mkdirSync(target, { recursive: true });
        continue;
      }
      if (e.flags & 0x1) throw updateError(`暗号化された zip は扱えません: ${e.name}`, "verify");
      const head = Buffer.alloc(30);
      fs.readSync(fd, head, 0, 30, e.offset);
      if (head.readUInt32LE(0) !== 0x04034b50) throw updateError(`zip が壊れています: ${e.name}`, "corrupted");
      const start = e.offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
      const raw = Buffer.alloc(e.compressed);
      fs.readSync(fd, raw, 0, e.compressed, start);
      let data;
      if (e.method === 0) data = raw;
      else if (e.method === 8) data = zlib.inflateRawSync(raw);
      else throw updateError(`扱えない圧縮の方式（${e.method}）です: ${e.name}`, "corrupted");
      if (data.length !== e.uncompressed) throw updateError(`zip の中身の大きさが合いません: ${e.name}`, "corrupted");
      if (typeof zlib.crc32 === "function" && zlib.crc32(data) >>> 0 !== e.crc >>> 0) throw updateError(`zip の中身が壊れています（CRC）: ${e.name}`, "corrupted");
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, data);
      files++;
    }
  } finally {
    fs.closeSync(fd);
  }
  return files;
}

/**
 * 追加パックの ZIP を packsDir/<manifestId>/ にインストールする。
 * 展開結果の直下（または単一サブディレクトリ内）に pack.json が存在し、その id が manifestId と一致することを検証する。
 * 既存の同名パックは新パックへの入れ替え完了後に削除する。導入した pack.json の内容を返す。
 * @param {string} zipPath
 * @param {string} packsDir
 * @param {string} manifestId
 */
function installPack(zipPath, packsDir, manifestId) {
  if (!ID.test(manifestId)) throw updateError(`パックの id が正しくありません: ${manifestId}`, "verify");
  fs.mkdirSync(packsDir, { recursive: true });
  const staging = path.join(packsDir, `.${manifestId}.new`);
  const old = path.join(packsDir, `.${manifestId}.old`);
  const dest = path.join(packsDir, manifestId);
  fs.rmSync(staging, { recursive: true, force: true });
  fs.rmSync(old, { recursive: true, force: true });
  try {
    extractZip(zipPath, staging);
    let root = staging;
    if (!fs.existsSync(path.join(root, "pack.json"))) {
      const dirs = fs.readdirSync(root).filter((d) => !d.startsWith(".") && fs.statSync(path.join(root, d)).isDirectory());
      const only = dirs.length === 1 ? dirs[0] : undefined;
      if (only !== undefined && fs.existsSync(path.join(root, only, "pack.json"))) root = path.join(root, only);
      else throw updateError("パックの zip に pack.json がありません", "corrupted");
    }
    const pack = JSON.parse(fs.readFileSync(path.join(root, "pack.json"), "utf8"));
    if (pack.id !== manifestId) throw updateError(`パックの id（${pack.id}）がマニフェスト（${manifestId}）と違います`, "verify");
    const had = fs.existsSync(dest);
    if (had) fs.renameSync(dest, old);
    try {
      fs.renameSync(root, dest);
    } catch (e) {
      // 配置に失敗した場合は退避していた旧パックを元のパスへ戻す
      if (had) fs.renameSync(old, dest);
      throw e;
    }
    fs.rmSync(old, { recursive: true, force: true });
    return pack;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

// ---- マニフェスト署名検証（Ed25519） ----

/**
 * マニフェストの Ed25519 署名仕様:
 * - 署名対象はマニフェストから signature フィールドを除き、オブジェクトのキーを辞書順にソートして直列化した正規化 JSON（canonicalJson）。
 * - 署名はマニフェスト内の "signature": { "alg": "ed25519", "value": "<base64>" } に格納する。
 * - 公開鍵は Ed25519 の 32 バイト生公開鍵を Base64 エンコードした文字列（liminalia.json の build.update.publicKey。配列指定時はいずれか 1 つで検証通過すれば有効）。
 * - 秘密鍵は PKCS#8 PEM 形式（lim update-key コマンドで生成）。
 */
const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");

/**
 * オブジェクトのキーを辞書順にソートして一意な JSON 文字列に直列化する（署名対象の正規化用）。
 * @param {unknown} value
 * @returns {string}
 */
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const o = /** @type {Record<string, unknown>} */ (value);
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * Base64 エンコードされた 32 バイトの Ed25519 公開鍵から KeyObject を生成する（長さが不正な場合は例外を送出）。
 * @param {string} text
 */
function publicKeyFrom(text) {
  const raw = Buffer.from(String(text).trim(), "base64");
  if (raw.length !== 32) throw new Error(`公開鍵は Ed25519 の 32 バイトを base64 で書きます（${raw.length} バイトでした）`);
  return crypto.createPublicKey({ key: Buffer.concat([SPKI_ED25519, raw]), format: "der", type: "spki" });
}

/** 新しい Ed25519 署名用キーペアを生成する（秘密鍵は PKCS#8 PEM、公開鍵は 32 バイトの Base64 文字列）。 */
function generateSigningKey() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const der = publicKey.export({ format: "der", type: "spki" });
  return { privateKeyPem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(), publicKey: der.subarray(der.length - 32).toString("base64") };
}

/**
 * PKCS#8 PEM 形式の Ed25519 秘密鍵から対応する公開鍵（Base64 文字列）を導出する。
 * @param {string} privateKeyPem
 */
function publicKeyOf(privateKeyPem) {
  const der = crypto.createPublicKey(crypto.createPrivateKey(privateKeyPem)).export({ format: "der", type: "spki" });
  return der.subarray(der.length - 32).toString("base64");
}

/**
 * マニフェストオブジェクトに Ed25519 署名を付与して返す（既存の signature フィールドがあれば除去して再署名する）。
 * @template {object} T
 * @param {T & { signature?: unknown }} manifest
 * @param {string} privateKeyPem
 * @returns {Omit<T, "signature"> & { signature: { alg: "ed25519", value: string } }}
 */
function signManifest(manifest, privateKeyPem) {
  const key = crypto.createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== "ed25519") throw new Error("署名の鍵は Ed25519 の秘密鍵（PEM）です");
  const { signature: _, ...body } = manifest;
  const value = crypto.sign(null, Buffer.from(canonicalJson(body)), key).toString("base64");
  return { ...body, signature: { alg: /** @type {const} */ ("ed25519"), value } };
}

/**
 * 取得した更新マニフェストの Ed25519 署名を検証する。publicKeys が未指定・空の場合は検証をスキップして ok: true を返す。
 * 署名の欠落、形式不正、またはいずれの公開鍵でも検証を通過しなかった場合は ok: false とエラー理由を返す。
 * @param {any} json 取得したマニフェスト JSON
 * @param {string | string[] | undefined | null} publicKeys
 * @returns {{ ok: boolean, problem: string | null }}
 */
function verifyManifestSignature(json, publicKeys) {
  const keys = (Array.isArray(publicKeys) ? publicKeys : publicKeys ? [publicKeys] : []).filter(Boolean);
  if (keys.length === 0) return { ok: true, problem: null };
  if (!json || typeof json !== "object" || Array.isArray(json)) return { ok: false, problem: "マニフェストが JSON のオブジェクトではありません" };
  const sig = json.signature;
  if (!sig || typeof sig !== "object" || sig.alg !== "ed25519" || typeof sig.value !== "string") return { ok: false, problem: "マニフェストに署名（signature）がありません" };
  const { signature: _, ...body } = json;
  const data = Buffer.from(canonicalJson(body));
  const value = Buffer.from(sig.value, "base64");
  for (const k of keys) {
    try {
      if (crypto.verify(null, data, publicKeyFrom(k), value)) return { ok: true, problem: null };
    } catch {
      // 不正な形式の公開鍵エントリは無視して次の公開鍵を試す
    }
  }
  return { ok: false, problem: "マニフェストの署名が、ゲームに入れた公開鍵と合いません（書き換えられたか、別の鍵で署名されています）" };
}

module.exports = { FORMAT, classifyUpdateError, canonicalJson, publicKeyFrom, generateSigningKey, publicKeyOf, signManifest, verifyManifestSignature, compareVersions, allowedUrl, validateManifest, planUpdate, pickNotes, sha256File, download, listZip, extractZip, safeEntryPath, installPack };
