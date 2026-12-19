import type { Value } from "@liminalia/runtime";
import type { StagePlayed } from "../protocol.ts";
import { sameVarValue, StageOverrides } from "./model/stage-vars.ts";
import { S } from "./strings.ts";

/** 変数ペイン（panes/facts.tsx）からプレビュー実行中の変数を参照・一時変更するインターフェース。 */
export interface FactsVarEdit {
  /** 現在プレビュー上の変数を変更可能か（本文または選択肢を表示中でランタイムが稼働しているとき true）。 */
  editable(): boolean;
  /** 一時上書き中の変数であれば変更前の元の値（{ was }）を返す。未上書きなら null。 */
  overridden(path: string): { was: Value } | null;
  /** 変数の値を一時変更する（current は変更前の現在値）。 */
  change(path: string, value: Value, current: Value): void;
  /** ランタイムが保持する system 変数マップを返す（未取得時は null）。used にはシナリオ内で参照されている "system.x" 形式の集合を渡す。 */
  system(used?: ReadonlySet<string>): Record<string, Value> | null;
  /** 変数ペイン上部に表示する一時変更状態の案内文（該当なしは null）。 */
  note(): string | null;
}

interface Host {
  /** プレビュー側ランタイムへ変数変更リクエストを送信する（送信不可時は false）。 */
  send(path: string, value: Value): boolean;
  canEdit(): boolean;
  system(): Record<string, Value> | null;
  /** シナリオ内で参照されている system 変数名（"system.x" 形式）の集合を返す。 */
  usedSystem(): ReadonlySet<string>;
  /** シナリオエディタのカーソルをプレビューの現在行へ移動し、プレイ実行状態として右ペインを更新する。 */
  moveTo(at: { file: string; line: number }, played: StagePlayed | null): Promise<void>;
  /** 右ペインの表示を再描画する。 */
  redraw(): void;
  /** 現在プレビューのプレイ実行状態を右ペインに表示しているか。 */
  driven(): boolean;
  notify(text: string): void;
}

/** エンジンが内部設定する既定の system 変数名。全プロジェクトで常時表示されて煩雑にならないよう、シナリオで参照中または変更時のみ表示する。 */
const ENGINE_SYSTEM = new Set(["content_filter", "packs"]);

/**
 * プレビュー実行中に変数の値を一時変更して挙動を試すコントローラ。
 * 変更対象はプレビュー内ランタイムのメモリ値のみで、シナリオファイルや初期値定義は書き換えない。
 * 値変更時はエディタカーソルをプレビュー現在行へ同期してプレイ状態表示へ移行し、カーソル移動等でプレビューが再構築されると元の現在地計算値へ戻る。
 */
export class StageVarControl implements FactsVarEdit {
  private readonly overrides = new StageOverrides();
  /** 一時変更で設定した値マップ（シナリオ進行によって別値へ上書きされた際に変更マーカーを解除するために保持）。 */
  private readonly values = new Map<string, Value>();
  /** プレイヤーからの応答待ちリクエスト（変数パス → 変更前の値）。 */
  private readonly waiting = new Map<string, Value>();

  constructor(private readonly host: Host) {}

  editable(): boolean {
    return this.host.canEdit();
  }

  overridden(path: string): { was: Value } | null {
    return this.host.driven() && this.overrides.has(path) ? { was: this.overrides.original(path)! } : null;
  }

  change(path: string, value: Value, current: Value): void {
    if (sameVarValue(value, current)) return;
    if (!this.host.send(path, value)) {
      this.host.notify(S.stageVars.failed);
      return;
    }
    this.waiting.set(path, current);
  }

  system(used: ReadonlySet<string> = this.host.usedSystem()): Record<string, Value> | null {
    const all = this.host.system();
    if (!all) return null;
    return Object.fromEntries(Object.entries(all).filter(([k]) => !ENGINE_SYSTEM.has(k) || used.has(`system.${k}`) || this.overrides.has(`system.${k}`)));
  }

  note(): string | null {
    if (this.overrides.reverted) return S.stageVars.reverted;
    return this.overrides.active && this.host.driven() ? S.stageVars.note : null;
  }

  /** プレイヤー側からの変数変更完了レスポンスを処理する。 */
  async answered(msg: { path: string; value: Value; at: { file: string; line: number } | null; played: StagePlayed | null; error?: string }): Promise<void> {
    const current = this.waiting.get(msg.path);
    this.waiting.delete(msg.path);
    if (msg.error || !msg.at || current === undefined) {
      this.host.notify(S.stageVars.failed);
      return;
    }
    this.overrides.set(msg.path, msg.value, current);
    if (this.overrides.has(msg.path)) this.values.set(msg.path, msg.value);
    else this.values.delete(msg.path);
    await this.host.moveTo(msg.at, msg.played);
    this.host.redraw();
  }

  /** プレビュー進行時に、シナリオ側のコマンドで上書きされた変数の一時変更マーカーを解除する。 */
  progressed(played: StagePlayed | null): void {
    if (!played || !this.overrides.active) return;
    this.overrides.sync(played, this.values);
    for (const path of this.values.keys()) if (!this.overrides.has(path)) this.values.delete(path);
  }

  /** プレビュー再構築時に一時変更状態をすべてクリアする。 */
  rebuilt(): void {
    this.overrides.rebuilt();
    this.values.clear();
  }

  get active(): boolean {
    return this.overrides.active;
  }
}
