import type { PluginInput } from "./protocol.ts";

/** ワークスペース内の相対パスだけを入出力の照合に使う。 */
export function pluginInputPath(path: string): boolean {
  return !!path && !/[\\:\x00-\x1f\x7f]/.test(path) && path.split("/").every((part) => part && part !== "." && part !== "..");
}

export async function inputDigest(bytes: Uint8Array): Promise<string> {
  const data = bytes.buffer instanceof ArrayBuffer ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : Uint8Array.from(bytes);
  const sha = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(sha), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * コマンド、ゲーム、Studio の複数の組み立てで、同じ入力を繰り返し取得しない。
 * 解決候補の不在も確認対象にする。途中で別の拡張子のファイルが増えたら同じ指定でも別の入力になる。
 */
export class PluginInputs {
  private readonly reading = new Map<string, Promise<Uint8Array | null>>();

  constructor(private readonly load: (path: string) => Promise<Uint8Array | null>) {}

  read(path: string): Promise<Uint8Array | null> {
    const existing = this.reading.get(path);
    if (existing) return existing;
    const pending = this.load(path);
    this.reading.set(path, pending);
    return pending;
  }

  async snapshot(): Promise<PluginInput[]> {
    const out: PluginInput[] = [];
    for (const path of [...this.reading.keys()].sort()) {
      const data = await this.reading.get(path)!;
      out.push([path, data ? await inputDigest(data) : null]);
    }
    return out;
  }
}
