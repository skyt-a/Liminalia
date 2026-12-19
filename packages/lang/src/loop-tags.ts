/** LOOP の候補がない音源（ボイス、効果音など）はバイナリを文字列に変換しない。
 * 大小文字を無視し、末尾候補の O は直後、L は 3 バイト後、それ以外は 4 バイト後へ進む。
 */
function hasLoop(bytes: Uint8Array): boolean {
  for (let i = 3; i < bytes.length;) {
    const ch = bytes[i]! | 32;
    if (ch === 112 && (bytes[i - 1]! | 32) === 111 && (bytes[i - 2]! | 32) === 111 && (bytes[i - 3]! | 32) === 108) return true;
    i += ch === 111 ? 1 : ch === 108 ? 3 : 4;
  }
  return false;
}

/**
 * OGG（Vorbis / Opus）先頭のコメントヘッダーからループ区間タグ（LOOPSTART / LOOPLENGTH / LOOPEND、サンプル単位）を読み取り、秒単位で返す。
 * ゲーム BGM で広く使われているタグ形式に対応し、サンプルレートは Vorbis 識別ヘッダー（Opus は固定 48000Hz）から取得する。タグがない場合は null。
 * Web プレイヤー（packages/web の AudioPlayer）と Studio（BGM 波形プレビュー）で共用する。
 */
export function readLoopTags(data: ArrayBuffer | Uint8Array): { start?: number; end?: number } | null {
  const bytes = ArrayBuffer.isView(data) ? data.subarray(0, 256 * 1024) : new Uint8Array(data, 0, Math.min(data.byteLength, 256 * 1024));
  if (!hasLoop(bytes)) return null;
  const text = new TextDecoder("latin1").decode(bytes);
  const tag = (name: string) => {
    const m = new RegExp(`${name}=(\\d+)`, "i").exec(text);
    return m ? Number(m[1]) : undefined;
  };
  const start = tag("LOOPSTART");
  const length = tag("LOOPLENGTH");
  const end = tag("LOOPEND");
  if (start === undefined && length === undefined && end === undefined) return null;
  let rate = 0;
  const vorbis = text.indexOf("\x01vorbis");
  if (vorbis >= 0 && vorbis + 16 <= bytes.length) rate = new DataView(bytes.buffer, bytes.byteOffset + vorbis + 12, 4).getUint32(0, true);
  else if (text.includes("OpusHead")) rate = 48000;
  if (!rate) return null;
  const out: { start?: number; end?: number } = {};
  if (start !== undefined) out.start = start / rate;
  if (end !== undefined) out.end = end / rate;
  else if (length !== undefined) out.end = ((start ?? 0) + length) / rate;
  return out;
}
