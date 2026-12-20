/** キーは追加・削除のときだけ無効化し、key(i) による全件走査を O(N) に保つ。 */
export class SaveCache extends Map<string, string> {
  private order: string[] | undefined;

  key(i: number): string | null {
    return (this.order ??= [...this.keys()])[i] ?? null;
  }

  override set(key: string, value: string): this {
    if (!this.has(key)) this.order = undefined;
    return super.set(key, value);
  }

  override delete(key: string): boolean {
    this.order = undefined;
    return super.delete(key);
  }

  override clear(): void {
    this.order = undefined;
    super.clear();
  }

  apply(key: string, value: string | null): void {
    if (value === null) this.delete(key);
    else this.set(key, value);
  }
}
