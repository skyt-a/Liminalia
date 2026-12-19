import type { PartWrite } from "../protocol.ts";
import { jsonConflictChunks, mergeJson, resolveJson } from "./model/merge-json.ts";
import type { MergeResult, Resolution } from "./model/merge3.ts";
import type { MergeOptions } from "./panes/overlays.tsx";
import { S } from "./strings.ts";

/** 競合解決後の再書き込みでさらに外部変更（409）が続いた場合の最大リトライ回数。 */
const TRIES = 3;

export interface PartSyncOptions<T> {
  /** 競合マージダイアログに表示する対象ファイル名。 */
  name: string;
  /** baseHash 付きで書き込みを実行する（読み取り後に外部変更があった場合は ok: false と最新の値・ハッシュを返す）。 */
  write(value: T, baseHash: string | null): Promise<PartWrite<T>>;
  /** 競合した JSON プロパティパスを画面表示用の項目名に変換する。 */
  describe(path: string[]): string;
  /** 外部変更とのマージ結果を書き込んだ後、マージ後の値で UI を再描画するコールバック。 */
  merged(value: T): void;
}

/** 競合マージダイアログを表示してユーザーの選択結果を返すリゾルバ関数（Studio 初期化時に store.overlays.merge から登録される）。 */
let resolveMerge: ((file: string, result: MergeResult, options: MergeOptions) => Promise<Resolution[]>) | null = null;

/** 競合マージダイアログのリゾルバ関数を登録する（Studio ルートに 1 つ配置される MergeOverlay と接続）。 */
export function setPartMerge(resolve: typeof resolveMerge): void {
  resolveMerge = resolve;
}

/**
 * liminalia.json の各セクション（ゲーム設定、プロジェクト設定、エクストラ）や翻訳データを、シナリオ（sync.ts）と同じ楽観的ロック＋3-way マージ方式で保存する。
 * 読み取り時のスナップショットとハッシュを保持して baseHash 付きで書き込み、409 競合時は「読み取り時・ローカル編集・サーバー最新値」の
 * プロパティ単位 3-way マージを行う（非競合箇所は自動マージし、同一項目の競合のみダイアログで選択させて最新ハッシュで再保存する）。
 */
export class PartSync<T> {
  private base: T;
  private hash: string | null;
  private running: Promise<void> = Promise.resolve();

  constructor(
    private readonly options: PartSyncOptions<T>,
    base: T,
    hash: string | null,
  ) {
    this.base = structuredClone(base);
    this.hash = hash;
  }

  /** 直近に読み書きした内容のハッシュ値（ファイル変更イベントが自身の保存によるものか判別するために参照）。 */
  get known(): string | null {
    return this.hash;
  }

  /** 先行する保存処理の完了を待ってから直列に value を保存する。 */
  save(value: T): Promise<void> {
    const run = this.running.then(() => this.write(structuredClone(value)));
    this.running = run.catch(() => undefined);
    return run;
  }

  private async write(value: T): Promise<void> {
    let ours = value;
    for (let i = 0; i < TRIES; i++) {
      const r = await this.options.write(ours, this.hash);
      if (r.ok) {
        this.base = ours;
        this.hash = r.hash;
        if (i > 0) this.options.merged(structuredClone(ours));
        return;
      }
      const theirs = r.current.value;
      ours = await mergeParts(this.options.name, this.base, ours, theirs, this.options.describe);
      this.base = structuredClone(theirs);
      this.hash = r.current.hash;
    }
    throw new Error(S.merge.busy);
  }
}

/** JSON オブジェクトの 3-way マージを実行し、同一プロパティの競合があれば setPartMerge で登録されたダイアログで解決させる。 */
export async function mergeParts<T>(name: string, base: T, ours: T, theirs: T, describe: (path: string[]) => string): Promise<T> {
  const m = mergeJson(base, ours, theirs);
  if (m.conflicts.length === 0) return m.value as T;
  // マージダイアログが未登録の環境（Studio 外の単体利用など）では上書きせずエラーにする
  if (!resolveMerge) throw new Error(S.merge.busy);
  const picks = await resolveMerge(name, jsonConflictChunks(m.conflicts, describe, S.merge.empty), { both: false });
  return resolveJson(
    m,
    picks.map((p) => (p === "theirs" ? "theirs" : "ours")),
  ) as T;
}
