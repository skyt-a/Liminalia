// @ts-check
const fs = require("node:fs");
const { createDecipheriv } = require("node:crypto");

/**
 * Range ヘッダー（bytes=a-b / bytes=a- / bytes=-n）を解析し、返却するバイト範囲 [開始, 終了]（両端を含む）を返す。
 * 未指定・非対応形式（マルチレンジ等）は null、ファイルサイズ範囲外は "bad"（416 応答用）を返す。
 * @param {string | null} header
 * @param {number} size
 * @returns {[number, number] | "bad" | null}
 */
function byteRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec((header || "").trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  let start;
  let end;
  if (m[1] === "") {
    const n = Number(m[2]);
    if (n <= 0) return "bad";
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  return start >= size || start > end ? "bad" : [start, end];
}

/**
 * Range 指定がファイルサイズ範囲外のときの 416 Range Not Satisfiable レスポンスを生成する。
 * @param {number} size
 */
const unsatisfiable = (size) => new Response(null, { status: 416, headers: { "content-range": `bytes */${size}`, "accept-ranges": "bytes" } });

/** AES-CTR の要求開始位置に合わせる。ブロック番号はビッグエンディアンで加算する。
 * @param {Buffer} key @param {Buffer} iv @param {number} start
 */
function decoder(key, iv, start) {
  const counter = Buffer.from(iv);
  let carry = Math.floor(start / 16);
  for (let i = counter.length - 1; i >= 0 && carry; i--) {
    carry += counter.readUInt8(i);
    counter[i] = carry & 255;
    carry = Math.floor(carry / 256);
  }
  const decipher = createDecipheriv("aes-256-ctr", key, counter);
  if (start % 16) decipher.update(Buffer.alloc(start % 16));
  return decipher;
}

/**
 * 動画等は同じハンドルで先頭と指定範囲だけを読む。読み手が要求するたびに
 * 最大 256 KiB を返し、シークによる切断時もファイルを閉じる。
 * @param {string} file @param {Buffer | null} key @param {string | null} header @param {string} type
 */
async function streamAsset(file, key, header, type) {
  const handle = await fs.promises.open(file, "r");
  let streaming = false;
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return new Response("Not Found", { status: 404 });
    const magic = Buffer.alloc(20);
    let offset = 0;
    if (key && stat.size >= magic.length) {
      while (offset < magic.length) {
        const { bytesRead } = await handle.read(magic, offset, magic.length - offset, offset);
        if (!bytesRead) throw new Error("Incomplete asset header");
        offset += bytesRead;
      }
      if (magic.toString("utf8", 0, 4) !== "LMEN") offset = 0;
    }
    const size = stat.size - offset;
    const range = byteRange(header, size);
    if (range === "bad") return unsatisfiable(size);
    const [start, end] = range || [0, size - 1];
    const decipher = key && offset ? decoder(key, magic.subarray(4), start) : null;
    let pos = start;
    let cancelled = false;
    const body = new ReadableStream({
      async pull(controller) {
        try {
          const chunk = Buffer.allocUnsafe(Math.min(256 * 1024, end - pos + 1));
          const { bytesRead } = await handle.read(chunk, 0, chunk.length, offset + pos);
          if (cancelled) return;
          if (!bytesRead) throw new Error("Incomplete asset");
          const data = chunk.subarray(0, bytesRead);
          controller.enqueue(decipher ? decipher.update(data) : data);
          pos += bytesRead;
          if (pos > end) {
            decipher?.final();
            controller.close();
            await handle.close();
          }
        } catch (error) {
          await handle.close();
          throw error;
        }
      },
      cancel() {
        cancelled = true;
        return handle.close();
      },
    });
    const response = assetResponse(body, type, size, range);
    streaming = true;
    return response;
  } finally {
    if (!streaming) await handle.close();
  }
}

/**
 * @param {ReadableStream | Buffer} body @param {string} type @param {number} size @param {[number, number] | null} range
 */
function assetResponse(body, type, size, range) {
  const headers = new Headers({ "content-type": type, "accept-ranges": "bytes" });
  headers.set("content-length", String(range ? range[1] - range[0] + 1 : size));
  if (range) headers.set("content-range", `bytes ${range[0]}-${range[1]}/${size}`);
  return new Response(/** @type {BodyInit} */ (body), { status: range ? 206 : 200, headers });
}

/** 短い音やシナリオは復号結果を再利用する。大きい単一ファイルはキャッシュに入れない。
 * @param {Buffer | null} key
 */
function encryptedReader(key) {
  /** @type {Map<string, Buffer>} */
  const cache = new Map();
  let bytes = 0;
  /** @param {string} file @param {Request} request @param {string} type */
  return async (file, request, type) => {
    const header = request.headers.get("range");
    try {
      let data = cache.get(file);
      if (data) cache.delete(file);
      else {
        if (fs.statSync(file).size > 1024 * 1024) return await streamAsset(file, key, header, type);
        const raw = fs.readFileSync(file);
        if (key && raw.length >= 20 && raw.toString("utf8", 0, 4) === "LMEN") {
          const decipher = decoder(key, raw.subarray(4, 20), 0);
          data = decipher.update(raw.subarray(20));
          decipher.final();
        } else data = raw;
        bytes += data.length;
      }
      cache.set(file, data);
      for (const [name, value] of cache) {
        if (bytes <= 32 * 1024 * 1024 && cache.size <= 512) break;
        cache.delete(name);
        bytes -= value.length;
      }
      const range = byteRange(header, data.length);
      if (range === "bad") return unsatisfiable(data.length);
      return assetResponse(range ? data.subarray(range[0], range[1] + 1) : data, type, data.length, range);
    } catch {
      // 開けない素材や復号できない素材は従来と同じ 404 とする。
      return new Response("Not Found", { status: 404 });
    }
  };
}

module.exports = { encryptedReader, byteRange, unsatisfiable };
