/** Cache Storage のテスト用モック実装（キャッシュ整合性検証テストで使用）。登録順にキーを保持し、取得時は毎回クローンを返す。 */
export const ORIGIN = "https://studio.test";

export class FakeCache {
  readonly entries = new Map<string, { body: ArrayBuffer; status: number; headers: [string, string][] }>();
  private key(req: unknown): string {
    return new URL(typeof req === "string" ? req : (req as { url: string }).url, ORIGIN).href;
  }
  async match(req: unknown): Promise<Response | undefined> {
    const e = this.entries.get(this.key(req));
    return e && new Response(e.body.slice(0), { status: e.status, headers: e.headers });
  }
  async put(req: unknown, res: Response): Promise<void> {
    this.entries.set(this.key(req), { body: await res.arrayBuffer(), status: res.status, headers: [...res.headers] });
  }
  async delete(req: unknown): Promise<boolean> {
    return this.entries.delete(this.key(req));
  }
  async keys(): Promise<{ url: string }[]> {
    return [...this.entries.keys()].map((url) => ({ url }));
  }
}
export class FakeCaches {
  readonly stores = new Map<string, FakeCache>();
  async open(name: string): Promise<FakeCache> {
    if (!this.stores.has(name)) this.stores.set(name, new FakeCache());
    return this.stores.get(name)!;
  }
  async has(name: string): Promise<boolean> {
    return this.stores.has(name);
  }
  async delete(name: string): Promise<boolean> {
    return this.stores.delete(name);
  }
  async keys(): Promise<string[]> {
    return [...this.stores.keys()];
  }
  async match(req: unknown, options?: { cacheName?: string }): Promise<Response | undefined> {
    if (options?.cacheName) return this.stores.get(options.cacheName)?.match(req);
    for (const store of this.stores.values()) {
      const hit = await store.match(req);
      if (hit) return hit;
    }
    return undefined;
  }
}
