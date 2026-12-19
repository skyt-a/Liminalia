/** Node.js Buffer の最小代替実装（Studio 開発サーバーの処理が必要とするメソッドのみ提供）。 */
export class MiniBuffer extends Uint8Array {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  static override from(value: any, encoding?: any): any {
    if (typeof value === "string") {
      if (encoding === "base64") {
        const bin = atob(value);
        const out = new MiniBuffer(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
      }
      const bytes = new TextEncoder().encode(value);
      const out = new MiniBuffer(bytes.length);
      out.set(bytes);
      return out;
    }
    const src = value instanceof ArrayBuffer ? new Uint8Array(value) : (value as ArrayLike<number>);
    const out = new MiniBuffer(src.length);
    out.set(src);
    return out;
  }

  static concat(list: readonly Uint8Array[]): MiniBuffer {
    const out = new MiniBuffer(list.reduce((n, b) => n + b.length, 0));
    let at = 0;
    for (const b of list) {
      out.set(b, at);
      at += b.length;
    }
    return out;
  }

  static isBuffer(v: unknown): boolean {
    return v instanceof MiniBuffer;
  }

  static byteLength(v: string | Uint8Array): number {
    return typeof v === "string" ? new TextEncoder().encode(v).length : v.length;
  }

  /** バイト列が等しいかを比較する（Node.js Buffer.prototype.equals 互換。同名アセット上書き時の変更判定などに使用）。 */
  equals(other: Uint8Array): boolean {
    if (this.length !== other.length) return false;
    for (let i = 0; i < this.length; i++) if (this[i] !== other[i]) return false;
    return true;
  }

  override toString(encoding?: string): string {
    if (encoding === "base64") {
      let bin = "";
      for (let i = 0; i < this.length; i += 0x8000) bin += String.fromCharCode(...this.subarray(i, i + 0x8000));
      return btoa(bin);
    }
    return new TextDecoder().decode(this);
  }
}

const g = globalThis as unknown as { Buffer?: unknown; process?: unknown };
g.Buffer ??= MiniBuffer;
g.process ??= { env: {}, platform: "browser", cwd: () => "/", versions: {}, stdout: { write() {} }, stderr: { write() {} } };
