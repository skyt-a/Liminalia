/**
 * プレイ統計（analytics.ts）送信に対するプレイヤーの同意状態管理。
 * システム画面（初回確認ダイアログおよびコンフィグの「プレイ統計を送信」）から常時参照されるため、
 * build.analytics 設定時のみバンドルされる送信本体（analytics.ts）から分離して軽量に保つ。
 */

/**
 * 同意状態を保存する localStorage キー。"liminalia:<id>:" プレフィックスはセーブストレージ初期化時に
 * IndexedDB へ移行・削除されるため（system/idb-store.ts）、別プレフィックスを使用する。
 */
export const consentKey = (projectId: string) => `liminalia-analytics:${projectId}`;

// 同じページでは storage イベントが発火しない。イベントの合間にオフ→オンになっても古いキューを捨てる。
const revisions = new Map<string, number>();
const denied = new Set<string>();
export const consentRevision = (projectId: string) => revisions.get(projectId) ?? 0;

/** 同意確認ダイアログを表示して統計送信を行ってよい実行環境か判定する（WebDriver や自動プレイテスト実行時は確認も送信も行わない）。 */
export function analyticsAskable(host: { automated?: boolean }): boolean {
  if (typeof navigator !== "undefined" && navigator.webdriver) return false;
  return !host.automated;
}

/** プレイヤーの同意状態を取得する（同意済み: true、拒否: false、未回答: null）。 */
export function analyticsConsent(projectId: string): boolean | null {
  if (denied.has(projectId)) return false;
  try {
    const v = localStorage.getItem(consentKey(projectId));
    return v === "on" ? true : v === "off" ? false : null;
  } catch {
    // プライベートブラウジング等で localStorage にアクセスできない場合は未回答として扱う
    return null;
  }
}

export function setAnalyticsConsent(projectId: string, on: boolean): void {
  if (analyticsConsent(projectId) !== on) revisions.set(projectId, consentRevision(projectId) + 1);
  try {
    localStorage.setItem(consentKey(projectId), on ? "on" : "off");
    denied.delete(projectId);
  } catch {
    // 古い「オン」が残っていても、このページでは撤回を優先する。
    denied.add(projectId);
    if (!on) {
      try {
        localStorage.removeItem(consentKey(projectId));
      } catch {
        // ストレージ自体が使えない場合も、ページを閉じるまで拒否を維持する。
      }
    }
  }
}
