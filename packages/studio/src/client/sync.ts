import type { Diagnostic } from "@liminalia/lang";
import type { CheckResult, FileText } from "../protocol.ts";
import type { Api } from "./api.ts";
import { merge3, mergedText, type MergeResult, type Resolution } from "./model/merge3.ts";

/**
 * 単一シナリオファイルの自動保存および外部更新の同期管理。
 * キー入力が落ち着いてから `SAVE_DELAY` 経過後に `PUT /file` を実行し、`409` 競合時は `base`・ディスク内容・編集中テキストの3方向で行単位マージを行う。
 * 変更箇所が重ならなければ自動マージして再保存し、衝突した場合はコンフリクト解決 UI で選択させてから保存する。
 */

export const SAVE_DELAY = 1000;
/** IME 変換中などで保存・外部反映を保留している間の再試行間隔（ms）。 */
const BUSY_RETRY = 300;

export type SaveStatus = "saved" | "dirty" | "saving" | "external" | "conflict" | "error" | "readonly";

export interface SyncHost {
  /** 現在のエディタ上の編集中テキストを返す。 */
  text(): string;
  /** ディスクから読み込んだ内容またはマージ結果をエディタへ反映する（カーソル・スクロールを維持）。 */
  apply(text: string): void;
  /** 競合解決ダイアログ表示中にエディタ編集を一時ロック・解除する。 */
  lock(locked: boolean): void;
  status(status: SaveStatus): void;
  /** 保存完了時のファイル診断結果と、サーバー側が保存直後に実行したプロジェクト全体の構文チェック結果を通知する。 */
  saved(file: FileText, diagnostics: Diagnostic[], check?: CheckResult): void;
  /** 衝突ハンクをコンフリクト解決 UI に提示し、ユーザーの採用選択を待つ。 */
  resolve(result: MergeResult): Promise<Resolution[]>;
  /** IME 変換中やタッチ選択中など、本文への外部反映を一時待機すべき状態か返す。 */
  busy?(): boolean;
  /**
   * 保存失敗中のローカル退避バックアップを更新する（`text` が `null` の場合は保存成功につきバックアップを削除）。
   * 保存失敗のたびにその時点の最新テキストと `baseHash` を退避し、次回起動時に復元できるようにする。
   */
  backup?(text: string | null, baseHash: string): void;
  /** フォルダ版は Service Worker が書き込み途中に終了しても回収できるようにする。 */
  backupBeforeWrite?: boolean;
  /** 保存失敗時のエラー通知コールバック（保存成功して復旧した際は `null` を渡す）。 */
  failure?(error: unknown): void;
}

export class FileSync {
  /** 直近にディスク上と同期確認されているベーステキストとハッシュ。 */
  base: FileText;
  status: SaveStatus = "saved";
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private conflicted = false;
  private disposed = false;
  /** 外部変更を自動マージしたあと、まだユーザーへの通知を出していないかのフラグ。 */
  private merged = false;
  /** 直前の保存がエラー状態だったか（次回保存成功時に `failure(null)` でエラー解除を通知するため）。 */
  private failing = false;
  /** 実フォルダへの確認に失敗し、Worker 内で再試行が継続中かもしれない原稿。 */
  private pendingText: string | null = null;

  constructor(
    private readonly api: Api,
    base: FileText,
    private readonly host: SyncHost,
  ) {
    this.base = base;
  }

  get file(): string {
    return this.base.file;
  }

  get dirty(): boolean {
    return this.host.text() !== this.base.text;
  }

  /** 競合解決のユーザー選択待ちでブロックされているか。 */
  get blocked(): boolean {
    return this.conflicted;
  }

  /** ファイル切り替えや画面離脱前に確認・待機すべき未保存状態（未保存・保存中・保存エラー・競合中）があるか。 */
  get unsaved(): boolean {
    return this.conflicted || this.pendingText !== null || this.dirty || this.status === "saving" || this.status === "error" || this.status === "conflict";
  }

  private set(status: SaveStatus): void {
    this.status = status;
    this.host.status(status);
  }

  /** ユーザー編集が発生したことを記録し、自動保存タイマーをスケジュールする。 */
  edited(): void {
    if (this.disposed) return;
    if (this.status !== "saving" && this.status !== "conflict") this.set("dirty");
    this.schedule();
  }

  private schedule(delay = SAVE_DELAY): void {
    if (this.disposed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.disposed) return;
      // IME 変換途中に保存すると保存後の反映処理で変換状態が壊れるため、変換完了まで再スケジュールする
      if (this.host.busy?.()) return this.schedule(BUSY_RETRY);
      void this.flush().catch(() => {
        // 保存失敗ステータス（error / conflict）の画面反映とリトライ予約は write 側で行われる
      });
    }, delay);
  }

  /** 待機中の未保存変更を即座に書き込む（競合解決が完了していない場合は reject する）。 */
  flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.disposed) return Promise.resolve();
    if (this.conflicted) return Promise.reject(new Error("conflict"));
    const run = async (): Promise<void> => {
      while (this.running) {
        await this.running.catch(() => {
          // 先行する保存処理のエラー通知は先行側で行われているため、ここでは完了待機のみ行う
        });
        if (this.disposed) return;
      }
      if (this.conflicted) throw new Error("conflict");
      if (!this.dirty && this.pendingText === null) {
        if (this.status === "dirty" || this.status === "error") this.set("saved");
        return;
      }
      const task = this.write();
      this.running = task;
      try {
        await task;
      } finally {
        if (this.running === task) this.running = null;
      }
    };
    return run();
  }

  private async write(): Promise<void> {
    if (this.disposed) return;
    const text = this.host.text();
    this.set("saving");
    if (this.host.backupBeforeWrite) this.host.backup?.(text, this.base.hash);
    let res;
    try {
      // 本文の永続化と全体診断の待ち合わせを分ける。両ペインとも saved で最新のプロジェクトを検査する。
      res = await this.api.write({ file: this.file, text, baseHash: this.base.hash, check: false });
    } catch (e) {
      if (this.disposed) return;
      this.failing = true;
      if (this.host.backupBeforeWrite) this.pendingText ??= text;
      // 保存リクエスト進行中にさらに追加入力された内容も次回起動時に復元できるよう退避する
      this.host.backup?.(this.dirty || this.pendingText !== null ? this.host.text() : null, this.base.hash);
      this.host.failure?.(e);
      this.set("error");
      this.schedule(SAVE_DELAY * 3);
      throw e;
    }
    if (this.disposed) return;
    if (res.ok) {
      this.recovered();
      this.base = { file: this.file, text, hash: res.result.hash };
      this.host.backup?.(this.dirty ? this.host.text() : null, this.base.hash);
      this.host.saved(this.base, res.result.diagnostics, res.result.check);
      if (this.dirty) {
        this.set("dirty");
        this.schedule();
      } else this.set(this.merged ? "external" : "saved");
      this.merged = false;
      return;
    }
    await this.reconcile(res.conflict.current);
    if (this.disposed) return;
    if (this.dirty) await this.write();
  }

  private recovered(): void {
    this.pendingText = null;
    if (this.failing) {
      this.failing = false;
      this.host.failure?.(null);
    }
  }

  /** ディスク上の最新内容（`theirs`）と3方向マージを行う（ローカルが未編集ならそのまま静かに差し替える）。 */
  private async reconcile(theirs: FileText): Promise<void> {
    if (this.disposed) return;
    const ours = this.host.text();
    // 再試行が先に保存した本文を外部編集として重ねない。待機中の追記や Undo は新しい基準から書き直す。
    if (theirs.text === this.pendingText || (theirs.text === ours && this.host.backupBeforeWrite && this.status === "saving")) {
      this.base = theirs;
      this.recovered();
      this.host.backup?.(this.dirty ? ours : null, theirs.hash);
      this.set(this.dirty ? "dirty" : "saved");
      if (!this.dirty) this.host.saved(theirs, []);
      return;
    }
    if (ours === this.base.text) {
      if (this.failing || (this.host.backupBeforeWrite && this.status === "saving")) this.host.backup?.(null, theirs.hash);
      this.host.apply(theirs.text);
      this.base = theirs;
      this.recovered();
      this.set("external");
      this.host.saved(theirs, []);
      return;
    }
    const result = merge3(this.base.text, ours, theirs.text);
    let resolutions: Resolution[] = [];
    if (!result.clean) {
      this.conflicted = true;
      this.host.lock(true);
      this.set("conflict");
      try {
        resolutions = await this.host.resolve(result);
      } finally {
        this.conflicted = false;
        if (!this.disposed) this.host.lock(false);
      }
      if (this.disposed) return;
    }
    this.host.apply(mergedText(result, resolutions));
    this.base = theirs;
    this.merged = true;
    if (!this.dirty) {
      if (this.failing || this.host.backupBeforeWrite) this.host.backup?.(null, theirs.hash);
      this.recovered();
    }
    this.set(this.dirty ? "dirty" : "external");
  }

  /** ディスク上のファイルが外部で更新された際の同期処理（`STUDIO_EVENT` の `file-changed`）。 */
  async externalChange(hash: string): Promise<void> {
    if (this.disposed || hash === this.base.hash) return;
    // キー入力・IME 変換・範囲選択中は即時反映せず、操作が落ち着いてから最新ディスク内容と統合する
    while (this.host.busy?.()) {
      await new Promise((r) => setTimeout(r, BUSY_RETRY));
      if (this.disposed) return;
    }
    while (this.running) {
      await this.running.catch(() => {
        // 先行する保存処理のエラー通知は先行側で行われているため、ここでは完了待機のみ行う
      });
      if (this.disposed) return;
    }
    if (hash === this.base.hash || this.conflicted) return;
    const task = (async () => {
      const theirs = await this.api.file(this.file);
      if (this.disposed || theirs.hash === this.base.hash) return;
      const pending = this.dirty || this.pendingText !== null;
      await this.reconcile(theirs);
      if (this.disposed) return;
      if (pending && this.dirty) await this.write();
    })();
    this.running = task;
    try {
      await task;
    } finally {
      if (this.running === task) this.running = null;
    }
  }

  /** 開発サーバー自身の操作（シーン名変更など）によるファイル更新を取り込む（「外部アプリによる変更」トーストは出さない）。 */
  async rewritten(hash: string): Promise<void> {
    await this.externalChange(hash);
    if (!this.disposed && this.status === "external") this.set("saved");
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
