/**
 * 任意のプレイ統計送信モジュール（liminalia.json に build.analytics.url を設定したプロジェクトのビルド成果物でのみ有効、既定は送信なし）。
 *
 * - 初回起動時にプレイヤーへ送信可否を確認し（system/default.ts）、端末に同意状態を記録する（コンフィグからいつでも変更可）。未回答または拒否時は一切送信しない。
 * - 送信対象は選択した選択肢（シナリオ位置、選択肢インデックス、選択肢総数、ジャンプ先）と離脱位置（画面クローズ・バックグラウンド移行時の最終表示行）のみ。
 *   入力されたプレイヤー名・本文・セーブデータ・変数値・端末識別子は送信せず、起動ごとにランダム生成する一時セッション ID のみ付与する。
 * - 送信先は作品開発者が指定したエンドポイントのみで、CORS プリフライトを避けるため Content-Type: text/plain で JSON を POST する（仕様は docs/distribution.md を参照）。
 * このモジュールは build.analytics 設定時のみバンドルに含まれ（main.ts の __LIMINALIA_ANALYTICS__）、同意状態の読み書きは analytics-consent.ts が担う。
 */
import { consentKey, consentRevision } from "./analytics-consent.ts";
export { analyticsAskable, analyticsConsent, setAnalyticsConsent } from "./analytics-consent.ts";

/** バッチ送信するプレイ統計ペイロード。 */
export interface AnalyticsBatch {
  /** プロジェクト ID とバージョン。 */
  project: string;
  version: string;
  /** 起動ごとに生成する一時セッション ID（端末や個人を特定しない）。 */
  session: string;
  /** 実行プラットフォーム（"browser" / "desktop" / "ios" / "android"）。 */
  platform: string;
  /** 現在のプレイ言語コード（原文言語の場合は空文字）。 */
  language: string;
  events: AnalyticsEvent[];
}

export type AnalyticsEvent =
  /** 選択肢の決定イベント。at は選択肢行の位置、option は選択したインデックス（0始まり）、options は表示選択肢数、target はジャンプ先ラベル。 */
  | { type: "choice"; at: string; option: number; options: number; target?: string; time: number }
  /** 画面クローズ・バックグラウンド移行時の離脱イベント。at は最後に表示したページ位置、time は起動からの経過秒数。 */
  | { type: "leave"; at: string; time: number };

/** 自動フラッシュするイベント蓄積件数の閾値。 */
export const ANALYTICS_BATCH = 20;

export interface AnalyticsOptions {
  url: string;
  projectId: string;
  version: string;
  platform: string;
  language(): string;
  /** 現在の送信同意状態を返す関数（コンフィグでオフに切り替えられたら即座に送信停止できるよう記録時と送信時に評価する）。 */
  consent(): boolean;
  /** HTTP 送信関数（テスト差し替え用、既定は keepalive 付き fetch）。 */
  send?(url: string, body: string): void;
  now?(): number;
}

function defaultSend(url: string, body: string): void {
  // 統計送信の失敗はゲーム進行に影響させないためエラーを握りつぶす
  void fetch(url, { method: "POST", body, keepalive: true, headers: { "content-type": "text/plain;charset=UTF-8" }, credentials: "omit" }).catch(() => undefined);
}

export class PlayAnalytics {
  private readonly queue: AnalyticsEvent[] = [];
  private readonly session: string;
  private readonly started: number;
  private readonly now: () => number;
  /** 直前に送信した離脱位置（その後に進行がないまま複数回 hide/unload イベントが発火した際の重複送信を防ぐ）。 */
  private lastLeave: string | null = null;

  private revision: number;

  constructor(private readonly o: AnalyticsOptions) {
    this.revision = consentRevision(o.projectId);
    this.now = o.now ?? (() => Date.now());
    this.started = this.now();
    this.session = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${this.started.toString(36)}${Math.random().toString(36).slice(2)}`;
  }

  discard(): void {
    this.queue.length = 0;
    this.lastLeave = null;
  }

  private allowed(): boolean {
    const consent = this.o.consent();
    const revision = consentRevision(this.o.projectId);
    if (!consent || revision !== this.revision) this.discard();
    this.revision = revision;
    return consent;
  }

  private time(): number {
    return Math.round((this.now() - this.started) / 1000);
  }

  choice(at: { file: string; line: number }, option: number, options: number, target: string | null): void {
    if (!this.allowed()) return;
    this.push({ type: "choice", at: `${at.file}:${at.line}`, option, options, ...(target ? { target } : {}), time: this.time() });
  }

  /** 画面クローズまたはバックグラウンド移行時に離脱イベントを記録し、未送信キューと合わせて即座にフラッシュする。 */
  leave(at: { file: string; line: number } | null): void {
    if (!this.allowed()) return;
    const key = at ? `${at.file}:${at.line}` : null;
    if (key && !(this.lastLeave === key && this.queue.length === 0)) this.queue.push({ type: "leave", at: key, time: this.time() });
    this.lastLeave = key;
    this.flush();
  }

  private push(e: AnalyticsEvent): void {
    this.lastLeave = null;
    this.queue.push(e);
    if (this.queue.length >= ANALYTICS_BATCH) this.flush();
  }

  /** キューに溜まったイベントを送信する（未同意状態なら破棄する）。 */
  flush(): void {
    if (!this.allowed() || this.queue.length === 0) return;
    const events = this.queue.splice(0);
    const batch: AnalyticsBatch = { project: this.o.projectId, version: this.o.version, session: this.session, platform: this.o.platform, language: this.o.language(), events };
    (this.o.send ?? defaultSend)(this.o.url, JSON.stringify(batch));
  }
}

/**
 * プレイヤーにプレイ統計フックを組み込む。ページの非表示・アンロード時に最終表示位置を離脱イベントとして送信し、
 * 返却インスタンスの choice メソッドから選択肢決定イベントを記録できるようにする。
 */
export function installAnalytics(o: AnalyticsOptions & { where(): { file: string; line: number } | null }): PlayAnalytics {
  const a = new PlayAnalytics(o);
  const leave = () => a.leave(o.where());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") leave();
  });
  window.addEventListener("pagehide", leave);
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key === consentKey(o.projectId)) a.discard();
  });
  return a;
}
