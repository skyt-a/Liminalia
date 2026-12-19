/**
 * プレイ統計（analytics.ts）送信に対するプレイヤーの同意状態管理。
 * システム画面（初回確認ダイアログおよびコンフィグの「プレイ統計を送信」）から常時参照されるため、
 * build.analytics 設定時のみバンドルされる送信本体（analytics.ts）から分離して軽量に保つ。
 */

/**
 * 同意状態を保存する localStorage キー。"liminalia:<id>:" プレフィックスはセーブストレージ初期化時に
 * IndexedDB へ移行・削除されるため（system/idb-store.ts）、別プレフィックスを使用する。
 */
const consentKey = (projectId: string) => `liminalia-analytics:${projectId}`;

/** 同意確認ダイアログを表示して統計送信を行ってよい実行環境か判定する（WebDriver や自動プレイテスト実行時は確認も送信も行わない）。 */
export function analyticsAskable(host: { automated?: boolean }): boolean {
  if (typeof navigator !== "undefined" && navigator.webdriver) return false;
  return !host.automated;
}

/** プレイヤーの同意状態を取得する（同意済み: true、拒否: false、未回答: null）。 */
export function analyticsConsent(projectId: string): boolean | null {
  try {
    const v = localStorage.getItem(consentKey(projectId));
    return v === "on" ? true : v === "off" ? false : null;
  } catch {
    // プライベートブラウジング等で localStorage にアクセスできない場合は未回答として扱う
    return null;
  }
}

export function setAnalyticsConsent(projectId: string, on: boolean): void {
  try {
    localStorage.setItem(consentKey(projectId), on ? "on" : "off");
  } catch {
    // localStorage への書き込みに失敗した場合は永続化を諦め、次回起動時に再度確認する
  }
}
