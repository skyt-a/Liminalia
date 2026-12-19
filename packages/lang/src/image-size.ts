/**
 * 画像バイナリのヘッダーからピクセル解像度（幅と高さ）を取得する（PNG / JPEG / GIF / WebP 対応。非対応または破損形式は null）。
 * TyranoScript インポート時の `[chara_new]` などで width と height の片方のみ指定された場合に、アスペクト比から表示枠を算出するために使う。
 * JPEG のヘッダーが長い場合は readAt から次のマーカー位置以降だけを追加で読める。
 */
export function imageSize(bytes: Uint8Array, readAt?: (offset: number) => Uint8Array): { width: number; height: number } | null {
  let view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length));
  if (bytes.length >= 24 && ascii(1, 3) === "PNG") return { width: view.getUint32(16), height: view.getUint32(20) };
  if (bytes.length >= 10 && ascii(0, 3) === "GIF") return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  if (bytes.length >= 32 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") {
    const chunk = ascii(12, 4);
    if (chunk === "VP8X") return { width: 1 + (view.getUint32(24, true) & 0xffffff), height: 1 + (view.getUint32(27, true) & 0xffffff) };
    if (chunk === "VP8 ") return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
    if (chunk === "VP8L") {
      const bits = view.getUint32(21, true);
      return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
    }
    return null;
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    // SOF セグメント（SOF0〜SOF15 のうち DHT / JPG / DAC を除く）から高さと幅を読み取る
    let base = 0;
    let at = 2;
    for (;;) {
      if (at + 9 >= bytes.length) {
        if (!readAt) return null;
        base += at;
        bytes = readAt(base);
        if (bytes.length < 10) return null;
        view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        at = 0;
      }
      if (bytes[at] !== 0xff) return null;
      const marker = bytes[at + 1]!;
      const length = view.getUint16(at + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
      }
      at += 2 + length;
    }
  }
  return null;
}
