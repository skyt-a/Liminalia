import { TEXT } from "./strings.ts";

/**
 * デスクトップ版のアップデート確認・適用フロー（liminalia.json の build.update 設定時）。
 * Electron メインプロセス（main.cjs）が取得・算出した更新プランに基づき、プレイヤーへ確認ダイアログを表示して更新を実行する
 * （追加パックはダウンロード後に再起動を案内し、本体更新はインストーラー起動・自己入れ替え［macOS / Linux］・配布ページのいずれかへ誘導する）。
 * 確認ダイアログには標準システム画面（またはプロジェクトのカスタム confirm 画面）を使用する。
 */

/** リリースノート文字列（単一文字列、または言語コード → 文字列のマップ）。 */
export type UpdateNotes = string | Record<string, string>;

export interface UpdatePlan {
  app: { version: string; page?: string; notes?: UpdateNotes; file?: { url: string; sha256: string; size?: number } } | null;
  packs: { id: string; version: string; title?: string; notes?: UpdateNotes; size?: number }[];
}

/** アップデート失敗時の種別（生の技術エラーをプレイヤーへ出さない）。 */
export type UpdateErrorCode = "network" | "corrupted" | "verify" | "disk" | "unknown";

/** デスクトップ版の preload スクリプトが公開するアップデート API（window.liminaliaDesktop.update）。 */
export interface DesktopUpdate {
  /** アプリ起動時に自動更新確認を行うか（build.update.startup）。 */
  startup: boolean;
  /** 更新を確認する（fresh が true の場合はマニフェストを再取得）。更新がない場合は plan: null を返す。 */
  check(fresh?: boolean): Promise<{ ok: true; plan: UpdatePlan | null } | { ok: false; error?: string; code?: UpdateErrorCode }>;
  /** 確認済みの更新（追加パックまたはアプリ本体）を適用する。 */
  apply(what: "packs" | "app"): Promise<{ ok: true; action: "packs" | "page" | "installer" | "opened" | "restart" } | { ok: false; error?: string; code?: UpdateErrorCode }>;
  /** ダウンロード進捗イベントを購読する。 */
  onProgress?(listener: (p: { name: string; done: number; total: number }) => void): void;
  /** アプリを再起動する。 */
  relaunch(): void;
}

export interface UpdateUi {
  /** はい／いいえの確認ダイアログを表示する。 */
  ask(message: string, kind: string): Promise<boolean>;
  /** トースト通知を表示する。 */
  toast(message: string): void;
  /** 現在のプレイ言語コード（リリースノートの言語選択に使用）。 */
  language: string;
  /** 起動時の自動確認で見送った更新キーの保存・取得（同一バージョンの更新を毎回再確認しないため）。 */
  declined?: { get(): string | null; set(key: string): void };
}

/** 指定言語に対応するリリースノートを選択する（単一文字列はそのまま、辞書形式は指定言語 → 英語 → 先頭項目の順にフォールバック）。 */
export function pickNotes(notes: UpdateNotes | undefined, language: string): string {
  if (notes === undefined) return "";
  if (typeof notes === "string") return notes;
  const lang = language.toLowerCase();
  return notes[lang] ?? notes[lang.split("-")[0]!] ?? notes.en ?? Object.values(notes)[0] ?? "";
}

/** 更新プランの内容を一意に識別するキー文字列を生成する（見送り状態の記録用）。 */
export function planKey(plan: UpdatePlan): string {
  return [plan.app ? `app@${plan.app.version}` : "", ...plan.packs.map((p) => `${p.id}@${p.version}`)].filter(Boolean).join(",");
}

/** 進捗リスナー登録済みの DesktopUpdate インスタンス集合と、現在有効な進捗ハンドラ。 */
const listening = new WeakSet<DesktopUpdate>();
let onProgress: ((p: { name: string; done: number; total: number }) => void) | null = null;

/** バイト数を人間向けのサイズ文字列（MB または KB）に整形する。 */
function megabytes(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** エラー種別に応じたプレイヤー向けの文言（生の例外文字列は表示しない。デスクトップ専用の遅延チャンク内に置く）。 */
export function updateErrorMessage(code: string | undefined, language: string): string {
  const ja = language.toLowerCase().startsWith("ja");
  if (code === "network") return ja ? "アップデートできませんでした。接続を確認してもう一度お試しください" : "Couldn't update. Check your connection and try again";
  if (code === "corrupted") return ja ? "更新データが破損しているため適用できませんでした" : "Couldn't apply the update because the update data is damaged";
  if (code === "verify") return ja ? "更新ファイルの確認に失敗しました" : "Couldn't verify the update file";
  if (code === "disk") return ja ? "アップデートを保存できませんでした。空き容量や書き込み権限を確認してください" : "Couldn't save the update. Check your free space and write permissions";
  return TEXT.update.failed;
}

/**
 * アップデートを確認し、更新があれば確認ダイアログを出して適用する。
 * manual が true の場合（メニュー等からの手動確認）は「最新です」等の結果も必ず通知し、過去に見送った更新も再度案内する。
 * いずれかの更新処理を実行した場合は true を返す。
 */
export async function runUpdate(update: DesktopUpdate, ui: UpdateUi, manual: boolean): Promise<boolean> {
  const r = await update.check(manual);
  if (!r.ok) {
    if (manual) ui.toast(TEXT.update.checkFailed);
    return false;
  }
  const plan = r.plan;
  if (!plan || (!plan.app && plan.packs.length === 0)) {
    if (manual) ui.toast(TEXT.update.latest);
    return false;
  }
  const key = planKey(plan);
  if (!manual && ui.declined?.get() === key) return false;
  let progress = -1;
  if (!listening.has(update)) {
    listening.add(update);
    update.onProgress?.((p) => onProgress?.(p));
  }
  onProgress = (p) => {
    const percent = p.total > 0 ? Math.floor((p.done / p.total) * 100) : 0;
    // 進捗が 10% 進むごとにトーストを更新表示する
    if (Math.floor(percent / 10) !== Math.floor(progress / 10)) ui.toast(TEXT.update.progress(p.name, percent));
    progress = percent;
  };
  if (plan.app) {
    if (await ui.ask(TEXT.update.app(plan.app.version, pickNotes(plan.app.notes, ui.language)), "update")) {
      const done = await update.apply("app");
      if (!done.ok) ui.toast(updateErrorMessage(done.code, ui.language));
      else ui.toast(done.action === "page" ? TEXT.update.page : done.action === "installer" ? TEXT.update.installer : done.action === "restart" ? TEXT.update.swapping : TEXT.update.opened);
      return done.ok;
    }
    // 本体更新を見送った場合は、現在の本体バージョンに対応する追加パックのみ案内へ進む
  }
  if (plan.packs.length > 0) {
    const sep = ui.language.toLowerCase().startsWith("ja") ? "、" : ", ";
    const names = plan.packs.map((p) => `${p.title ?? p.id} ${p.version}`).join(sep);
    const size = plan.packs.reduce((n, p) => n + (p.size ?? 0), 0);
    const notes = plan.packs.map((p) => pickNotes(p.notes, ui.language)).filter(Boolean).join("\n");
    if (await ui.ask(TEXT.update.packs(size > 0 ? `${names}${sep}${megabytes(size)}` : names, notes), "update")) {
      progress = -1;
      const done = await update.apply("packs");
      if (!done.ok) {
        ui.toast(updateErrorMessage(done.code, ui.language));
        return false;
      }
      if (await ui.ask(TEXT.update.restart, "update-restart")) update.relaunch();
      else ui.toast(TEXT.update.nextLaunch);
      return true;
    }
  }
  ui.declined?.set(key);
  return false;
}
