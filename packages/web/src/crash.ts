/**
 * クラッシュレポート記録・送信モジュール（ビルド済みゲーム専用）。
 * 未捕捉の例外（error）および未処理の Promise 拒否（unhandledrejection）を、バージョン・シナリオ実行位置・環境情報とともに1件記録する
 * （デスクトップ版ではセーブ保存先の logs/ にもファイル出力する）。次回起動時に liminalia.json の build.crashReport.url が設定されていれば、
 * プレイヤーに送信確認を行った上で開発者のエンドポイントへ送信する。
 * 例外発生箇所（バンドル内のファイル:行:列、build.sourcemap で元ソースへ逆引き可能）に加え、最終表示ページ・実行中コマンド・直近ページ履歴・ランタイム診断を記録する。
 */
export interface CrashRecord {
  message: string;
  stack: string;
  /** クラッシュ時点で最後に表示していた .lim シナリオ位置。 */
  at: string;
  version: string;
  userAgent: string;
  date: string;
  /** クラッシュ種別（"error": 未捕捉例外、"rejection": 未処理の Promise 拒否）。 */
  kind?: "error" | "rejection";
  /** 例外発生箇所のスクリプト位置（バンドルファイル:行:列、error イベント時のみ取得可能）。 */
  source?: string;
  /** 実行中だったコマンドのシナリオ位置（ページ途中のコマンドで停止した場合。at と同一なら省略）。 */
  step?: string;
  /** クラッシュ直前に通過したページ位置の履歴（古い順、最大 TRAIL_SIZE 件）。 */
  trail?: string[];
  /** クラッシュ直前に発生したランタイム診断ログ（古い順、最大 TRAIL_SIZE 件、"ファイル:行 [code] メッセージ" 形式）。 */
  diagnostics?: string[];
  /** 実行プラットフォーム（"browser" / "desktop" / "ios" / "android"）。 */
  platform?: PlayPlatform;
  /** プレイしていた表示言語コード（原文言語なら空文字）。 */
  language?: string;
  /** ビルド日時（project/build.json の値）。 */
  build?: string;
  /** ビルドに使用したエンジンのバージョン（project/build.json の engine）。 */
  engine?: string;
  /** ビューポートサイズ（CSS px、"幅x高さ"）。 */
  screen?: string;
}

/** ゲームの実行プラットフォーム種別。 */
export type PlayPlatform = "browser" | "desktop" | "ios" | "android";

export function playPlatform(): PlayPlatform {
  if (typeof window === "undefined") return "browser";
  const w = window as unknown as { liminaliaDesktop?: unknown; LiminaliaApp?: unknown; webkit?: { messageHandlers?: { liminaliaApp?: unknown } } };
  if (w.liminaliaDesktop) return "desktop";
  if (w.LiminaliaApp) return "android";
  if (w.webkit?.messageHandlers?.liminaliaApp) return "ios";
  return "browser";
}

/** リングバッファに保持する直近ページ数・診断件数の上限。 */
export const TRAIL_SIZE = 10;

/** クラッシュ直前の進行ページ履歴とランタイム診断を保持するトレイルバッファ。 */
export class CrashTrail {
  readonly pages: string[] = [];
  readonly diagnostics: string[] = [];
  page(at: { file: string; line: number }): void {
    const key = `${at.file}:${at.line}`;
    if (this.pages.at(-1) === key) return;
    this.pages.push(key);
    if (this.pages.length > TRAIL_SIZE) this.pages.shift();
  }
  diagnostic(d: { file: string; line: number; code: string; message: string }): void {
    this.diagnostics.push(`${d.file}:${d.line} [${d.code}] ${d.message}`);
    if (this.diagnostics.length > TRAIL_SIZE) this.diagnostics.shift();
  }
}

/**
 * クラッシュ記録の localStorage キー。"liminalia:<id>:" プレフィックスは起動時の IndexedDB 移行処理で削除されてしまうため
 * （system/idb-store.ts）、専用プレフィックスを使う（旧キー OLD_KEY に残っているデータも読み取り対象に含める）。
 */
const key = (projectId: string) => `liminalia-crash:${projectId}`;
const OLD_KEY = (projectId: string) => `liminalia:${projectId}:crash`;

/** クラッシュ記録に付与するランタイム実行コンテキスト。 */
export interface CrashContext {
  /** 現在実行中のコマンド位置。 */
  step?: string | null;
  trail?: CrashTrail;
  language?: string;
  build?: string;
  engine?: string;
}

/** CrashRecord オブジェクトを組み立てる（単体テスト用に分離）。 */
export function crashRecord(o: { version: string; where(): string; context?(): CrashContext }, error: { message: string; stack: string; kind: "error" | "rejection"; source?: string }): CrashRecord {
  let c: CrashContext = {};
  try {
    c = o.context?.() ?? {};
  } catch {
    // コンテキスト収集自体が例外を投げてもエラーメッセージ本体の記録は続行する
  }
  const at = o.where();
  return {
    message: error.message,
    stack: error.stack,
    at,
    version: o.version,
    userAgent: typeof navigator === "undefined" ? "" : navigator.userAgent,
    date: new Date().toISOString(),
    kind: error.kind,
    ...(error.source ? { source: error.source } : {}),
    ...(c.step && c.step !== at ? { step: c.step } : {}),
    ...(c.trail && c.trail.pages.length > 0 ? { trail: [...c.trail.pages] } : {}),
    ...(c.trail && c.trail.diagnostics.length > 0 ? { diagnostics: [...c.trail.diagnostics] } : {}),
    platform: playPlatform(),
    ...(c.language !== undefined ? { language: c.language } : {}),
    ...(c.build ? { build: c.build } : {}),
    ...(c.engine ? { engine: c.engine } : {}),
    ...(typeof window !== "undefined" ? { screen: `${window.innerWidth}x${window.innerHeight}` } : {}),
  };
}

export function installCrashRecorder(o: { projectId: string; version: string; where(): string; context?(): CrashContext }): void {
  let written = false;
  const record = (error: Parameters<typeof crashRecord>[1]) => {
    // 連鎖的な二次エラーで最初の原因が上書きされないよう、1回の起動につき最初の1件のみ記録する
    if (written) return;
    written = true;
    const r = crashRecord(o, error);
    try {
      localStorage.setItem(key(o.projectId), JSON.stringify(r));
    } catch {
      // ストレージ書き込みに失敗してもゲーム実行は妨げない
    }
    window.liminaliaDesktop?.crash?.(JSON.stringify(r, null, 2));
  };
  window.addEventListener("error", (e) => {
    // <img> 等のリソース読み込み失敗イベントは ErrorEvent ではないため除外する
    if (!(e instanceof ErrorEvent)) return;
    record({ message: e.message, stack: e.error instanceof Error ? (e.error.stack ?? "") : "", kind: "error", ...(e.filename ? { source: `${e.filename}:${e.lineno}:${e.colno}` } : {}) });
  });
  window.addEventListener("unhandledrejection", (e) => {
    const reason = e.reason as unknown;
    record({ message: reason instanceof Error ? reason.message : String(reason), stack: reason instanceof Error ? (reason.stack ?? "") : "", kind: "rejection" });
  });
}

/** 前回起動時に保存されたクラッシュ記録を取り出してストレージから削除する。 */
export function takeCrashRecord(projectId: string): CrashRecord | null {
  try {
    const raw = localStorage.getItem(key(projectId)) ?? localStorage.getItem(OLD_KEY(projectId));
    if (!raw) return null;
    localStorage.removeItem(key(projectId));
    localStorage.removeItem(OLD_KEY(projectId));
    return JSON.parse(raw) as CrashRecord;
  } catch {
    return null;
  }
}

/** プレイヤーの同意を得た上でクラッシュ記録を開発者のエンドポイントへ POST 送信する。 */
export async function sendCrashRecord(url: string, projectId: string, r: CrashRecord): Promise<boolean> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project: projectId, ...r }),
      signal: controller.signal,
      credentials: "omit",
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}
