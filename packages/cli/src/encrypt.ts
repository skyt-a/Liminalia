import { SERVICE_WORKER } from "./browser-service-worker.ts";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

/**
 * アセットおよびシナリオのコンテンツ暗号化モジュール（デスクトップ版: build.encrypt、ブラウザ版: build.browser.encrypt、パック: lim pack --encrypt）。
 *
 * フォーマット: マジックバイト "LMEN"（4 バイト）+ IV（16 バイト）+ AES-256-CTR 暗号文。復号時は先頭のマジックバイトを判定し、平文ファイルはそのまま通過させる。
 * - IV は暗号鍵、ファイルの相対パス、および平文の SHA-256 ハッシュから HMAC で決定論的に導出する。同一内容のファイルは再ビルドしても同一バイナリになるため Steam や itch.io の差分アップデートが効き、内容が変われば IV も変化するため CTR モードでの同一 (key, IV) 再利用を防げる。
 * - デスクトップ版: アプリ内の game.json に鍵を格納し、main.cjs が liminalia:// プロトコル応答時に復号する。
 * - ブラウザ版: Service Worker（lm-sw.js）内に鍵を埋め込み、index.html が Service Worker 有効化後にエンジンを起動し、assets/・project/・packs/ の取得時に WebCrypto の AES-CTR で復号する。
 * - プロジェクトごとの鍵はデスクトップ版を .liminalia/encrypt-key、ブラウザ版を .liminalia/encrypt-key-browser に保存する（ブラウザ版の鍵は公開配信ファイルから取得可能なためデスクトップ版と分離している）。
 * いずれの方式も配布パッケージ内に復号鍵を同梱する難読化・直接閲覧防止策であり、リバースエンジニアリングに対する完全な秘匿ではない（docs/distribution.md 参照）。
 */

/** 暗号化済みファイルの先頭に付与する 4 バイトのマジックバイト。 */
export const ENCRYPTED_MAGIC = Buffer.from("LMEN");

export type KeyKind = "desktop" | "browser";

/** プロジェクトの 32 バイト暗号鍵を取得する（未生成の場合は乱数で新規生成して .liminalia/ 配下に保存する）。 */
export function encryptionKey(root: string, kind: KeyKind = "desktop"): Buffer {
  const file = join(root, ".liminalia", kind === "desktop" ? "encrypt-key" : "encrypt-key-browser");
  try {
    const key = Buffer.from(readFileSync(file, "utf8").trim(), "base64");
    if (key.length === 32) return key;
  } catch {
    // 鍵ファイルが未作成または読み取り不可の場合は新規生成へ進む
  }
  const key = randomBytes(32);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${key.toString("base64")}\n`, { mode: 0o600 });
  return key;
}

/**
 * 16 バイトの初期ベクトル（IV）を導出する。暗号鍵から IV 導出用のサブキーを生成し、ファイル相対パスと平文 SHA-256 ダイジェストの HMAC 先頭 16 バイトを返す。
 * 鍵・相対パス・ファイル内容の 3 つが同一なら同じ IV になり、いずれかが変われば異なる IV になる。
 */
export function contentIv(data: Buffer, key: Buffer, name = ""): Buffer {
  const ivKey = createHmac("sha256", key).update("liminalia-iv-v1").digest();
  const digest = createHash("sha256").update(data).digest();
  return createHmac("sha256", ivKey).update(name).update("\0").update(digest).digest().subarray(0, 16);
}

/** バッファを AES-256-CTR で暗号化する（マジックバイト 4B + IV 16B + 暗号文）。name は IV 導出に使うファイル相対パス。 */
export function encryptAsset(data: Buffer, key: Buffer, name = ""): Buffer {
  const iv = contentIv(data, key, name);
  const cipher = createCipheriv("aes-256-ctr", key, iv);
  return Buffer.concat([ENCRYPTED_MAGIC, iv, cipher.update(data), cipher.final()]);
}

// コールバックは同期的にチャンクを消費する。小さな素材の数だけ大きなバッファを確保しない。
const CHUNK = 1024 * 1024;
let scratch: Buffer | undefined;

/** ファイルを CHUNK サイズずつ読み込んでコールバック fn に渡す（大容量の動画ファイル等でもメモリ全体を圧迫しないため）。 */
function eachChunk(file: string, fn: (chunk: Buffer) => void, start = 0): void {
  const fd = openSync(file, "r");
  try {
    const buf = scratch ??= Buffer.allocUnsafe(CHUNK);
    let at = start;
    for (;;) {
      const n = readSync(fd, buf, 0, CHUNK, at);
      if (!n) break;
      fn(buf.subarray(0, n));
      at += n;
    }
  } finally {
    closeSync(fd);
  }
}

/** ファイルをチャンク単位でストリーミング読み込みしてハッシュ値を計算する。 */
export function hashFile(file: string, algorithm: "sha1" | "sha256"): Buffer {
  const hash = createHash(algorithm);
  eachChunk(file, (chunk) => hash.update(chunk));
  return hash.digest();
}

/** writeSync の部分書き込み（short write）に備え、全バイト書き切るまで繰り返す。 */
function writeAllSync(fd: number, buf: Buffer): void {
  let offset = 0;
  while (offset < buf.length) {
    const written = writeSync(fd, buf, offset, buf.length - offset);
    if (!written) throw new Error("書き出し先に書き込めません");
    offset += written;
  }
}

/**
 * ファイルをストリーミング暗号化して出力先（to）へ書き出す（出力形式は encryptAsset と同一）。
 * 大容量ファイルでもメモリに一括展開しないよう、1 パス目で平文の SHA-256 から IV を算出し、2 パス目でチャンクごとに暗号化して書き出す。
 */
export function encryptAssetFile(from: string, to: string, key: Buffer, name = ""): void {
  const ivKey = createHmac("sha256", key).update("liminalia-iv-v1").digest();
  const iv = createHmac("sha256", ivKey).update(name).update("\0").update(hashFile(from, "sha256")).digest().subarray(0, 16);
  const cipher = createCipheriv("aes-256-ctr", key, iv);
  transformFile(from, to, cipher, 0, Buffer.concat([ENCRYPTED_MAGIC, iv]));
}

/** 同じファイルを読み書きする場合も、処理が成功してからリンクを含む出力先を置き換える。 */
function transformFile(from: string, to: string, transform: ReturnType<typeof createCipheriv> | ReturnType<typeof createDecipheriv>, start: number, header?: Buffer): void {
  const tmp = `${to}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
  const fd = openSync(tmp, "wx");
  try {
    try {
      if (header) writeAllSync(fd, header);
      eachChunk(from, (chunk) => writeAllSync(fd, transform.update(chunk)), start);
      writeAllSync(fd, transform.final());
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, to);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      // エラー時の一時ファイル削除失敗は無視して元の例外を再送出する
    }
    throw e;
  }
}

function fileHeader(file: string): Buffer {
  const fd = openSync(file, "r");
  try {
    const header = Buffer.allocUnsafe(20);
    let offset = 0;
    while (offset < header.length) {
      const n = readSync(fd, header, offset, header.length - offset, offset);
      if (n === 0) break;
      offset += n;
    }
    return header.subarray(0, offset);
  } finally {
    closeSync(fd);
  }
}

/** パッチ比較用の一時コピーを復号する。平文なら書き直さない。 */
export function decryptAssetFile(file: string, key: Buffer): void {
  const header = fileHeader(file);
  if (!isEncrypted(header)) return;
  transformFile(file, file, createDecipheriv("aes-256-ctr", key, header.subarray(4)), header.length);
}

/** マジックバイト（LMEN）で始まる暗号化バッファを復号する。平文バッファの場合はそのまま返す。 */
export function decryptBuffer(data: Buffer, key: Buffer): Buffer {
  if (!isEncrypted(data)) return data;
  const decipher = createDecipheriv("aes-256-ctr", key, data.subarray(4, 20));
  return Buffer.concat([decipher.update(data.subarray(20)), decipher.final()]);
}

export function isEncrypted(data: Buffer): boolean {
  return data.length >= 20 && data.subarray(0, 4).equals(ENCRYPTED_MAGIC);
}

/** 出力側のディレクトリリンクを辿らない。末端のファイルリンクは出力側だけを置き換える。 */
function walk(dir: string, out: string[] = []): string[] {
  const root = lstatSync(dir, { throwIfNoEntry: false });
  if (!root) return out;
  if (!root.isDirectory()) throw new Error(`暗号化対象に通常のフォルダではない項目があります: ${dir}`);
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile()) out.push(p);
    else if (e.isSymbolicLink() && statSync(p, { throwIfNoEntry: false })?.isFile()) out.push(p);
    else throw new Error(`暗号化対象に通常のファイルではない項目があります: ${p}`);
  }
  return out;
}

/** root からの "/" 区切りの相対パスを返す（IV 導出時のファイル識別用）。 */
export const relativeName = (root: string, file: string): string => relative(root, file).split(sep).join("/");

/** 単一ファイルをインプレースで暗号化する（暗号化済みの場合は二重暗号化しない）。root は IV 導出用相対パスの基準ディレクトリ。 */
function encryptFile(f: string, key: Buffer, root: string): void {
  if (!statSync(f).isFile()) throw new Error(`暗号化対象に通常のファイルではない項目があります: ${f}`);
  if (isEncrypted(fileHeader(f))) {
    if (lstatSync(f).isSymbolicLink()) throw new Error(`暗号化済みのリンクは書き出せません: ${f}`);
    return;
  }
  encryptAssetFile(f, f, key, relativeName(root, f));
}

/**
 * root（project/ またはパックディレクトリ）配下のシナリオ、データ、翻訳、cast.json、flow.json（assets が true なら assets/ も）を暗号化する。
 * pack.json、アセット一覧（assets.json 等）、build.json は復号準備前にブートストラップで読み込まれるため平文のまま残す。
 */
export function encryptContent(root: string, key: Buffer, assets: boolean): void {
  const info = lstatSync(root, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isDirectory()) throw new Error(`暗号化対象に通常のフォルダではない項目があります: ${root}`);
  const dirs = ["scenario", "data", "lang", ...(assets ? ["assets"] : [])];
  const targets = [...dirs.flatMap((d) => walk(join(root, d))), join(root, "cast.json"), join(root, "flow.json")];
  for (const f of targets) if (existsSync(f)) encryptFile(f, key, root);
}

/** ビルド出力の web ディレクトリ内にあるプロジェクトコンテンツ（project/ および同梱パック packs/<id>/、パック内アセットを含む）を暗号化する。 */
export function encryptProjectFiles(web: string, key: Buffer): void {
  encryptContent(join(web, "project"), key, false);
  const packs = join(web, "packs");
  const info = lstatSync(packs, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isDirectory()) throw new Error(`暗号化対象に通常のフォルダではない項目があります: ${packs}`);
  for (const e of readdirSync(packs, { withFileTypes: true })) {
    if (!e.isDirectory()) throw new Error(`暗号化対象に通常のフォルダではない項目があります: ${join(packs, e.name)}`);
    encryptContent(join(packs, e.name), key, true);
  }
}

/** ブラウザ版ビルドのルートに配置する Service Worker 関連の再エクスポート（暗号化 build.browser.encrypt とオフライン対応 build.browser.offline で単一の Service Worker を共用する）。 */
export { SERVICE_WORKER, precacheAtInstall, serviceWorkerSource, injectServiceWorkerRegister, injectServiceWorkerLoader, type OfflineCache } from "./browser-service-worker.ts";

/** ブラウザ版のビルド出力（web ディレクトリ）内の Service Worker スクリプトから埋め込み暗号鍵を抽出する（lim patch で旧ビルドを復号して比較するために使用）。 */
export function keyFromServiceWorker(web: string): Buffer | null {
  const file = join(web, SERVICE_WORKER);
  if (!existsSync(file)) return null;
  const m = /const KEY = "([A-Za-z0-9+/=]+)";/.exec(readFileSync(file, "utf8"));
  const key = m ? Buffer.from(m[1]!, "base64") : null;
  return key && key.length === 32 ? key : null;
}

/** 指定ディレクトリ配下の全ファイルを再帰的に暗号化する（ブラウザ版の assets/ 用）。 */
export function encryptFolder(dir: string, key: Buffer): void {
  for (const f of walk(dir)) encryptFile(f, key, dir);
}
