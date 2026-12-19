/**
 * デコード済み音声（AudioBuffer）の LRU キャッシュ。合計バイト数が上限を超えたら最も長く参照されていないエントリから破棄する。
 * デコード後の PCM は 1 分あたり約 20MB（44.1kHz ステレオ）を占めるため、フルボイス作品を連続プレイしてもメモリが数 GB に膨らまないよう上限を設ける。
 * 再生中の音源は AudioBufferSourceNode 側が参照を保持しているためキャッシュから外しても再生は途切れず、読み込み失敗した Promise はキャッシュしない。
 * また一度キャッシュから追い出した後でも、再生継続中などで GC されずに生存していれば（WeakRef で保持）、再要求時に再デコードせずキャッシュへ復帰させる。
 */
export class AudioCache<T> {
  private readonly entries = new Map<string, { value: Promise<T>; bytes: number }>();
  private bytes = 0;
  /** デコード済みオブジェクトへの弱参照マップ（キャッシュから追い出した後も他所で参照中なら再デコードなしで再利用する）。 */
  private readonly alive = new Map<string, WeakRef<T & object>>();
  private cleanup?: MapIterator<[string, WeakRef<T & object>]> | undefined;

  constructor(
    private readonly limit: number,
    private readonly sizeOf: (value: T) => number,
  ) {}

  /** キャッシュヒット時は LRU 順を更新して返し、ミス時は load で読み込んでキャッシュに格納する。 */
  get(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.entries.get(key);
    if (hit) {
      this.entries.delete(key);
      this.entries.set(key, hit);
      return hit.value;
    }
    const kept = this.alive.get(key)?.deref();
    const entry = { value: kept ? Promise.resolve(kept as T) : load(), bytes: 0 };
    this.entries.set(key, entry);
    entry.value.then(
      (v) => {
        if (this.entries.get(key) !== entry) return;
        entry.bytes = this.sizeOf(v);
        this.bytes += entry.bytes;
        if (typeof v === "object" && v !== null) this.alive.set(key, new WeakRef(v));
        this.trim(key);
      },
      () => {
        if (this.entries.get(key) === entry) this.entries.delete(key);
      },
    );
    return entry.value;
  }

  /** 現在キャッシュしている合計推定バイト数。 */
  get size(): number {
    return this.bytes;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  /** 合計サイズが上限以下に収まるまで古いエントリから破棄する（直近アクセスした keep とロード未完了のエントリは保護する）。 */
  private trim(keep: string): void {
    // 全件の deref() は生存中の全バッファをジョブ末尾まで保持する。
    // 新規 1 件につき最大 4 件ずつ巡回し、回収済みだけを取り除く。
    if (this.alive.size > this.entries.size * 4 + 64) {
      this.cleanup ??= this.alive.entries();
      for (let i = 0; i < 4; i++) {
        const step = this.cleanup.next();
        if (step.done) {
          this.cleanup = undefined;
          break;
        }
        const [key, ref] = step.value;
        if (!ref.deref()) this.alive.delete(key);
      }
    }
    for (const [key, e] of this.entries) {
      if (this.bytes <= this.limit) return;
      if (key === keep || e.bytes === 0) continue;
      this.entries.delete(key);
      this.bytes -= e.bytes;
    }
  }
}

/**
 * 音声系統別のデコード済みキャッシュ上限（合計 104MB）。単一キャッシュだと長尺 BGM 数曲で SE やボイスが押し出されるため系統ごとに分離している。
 * - bgm: ストリーミング対象外の短い BGM（1MB 以下、展開後 20MB 程度まで）および Range 非対応環境の BGM 数曲分（48MB）
 * - sound: 効果音数百本分（32MB）
 * - voice: ボイス約10本分（先読みは8本程度、5秒で約 2MB 想定の 24MB）
 */
export const AUDIO_CACHE_LIMITS = { bgm: 48 * 1024 * 1024, sound: 32 * 1024 * 1024, voice: 24 * 1024 * 1024 } as const;
