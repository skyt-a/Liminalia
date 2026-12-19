/**
 * 指定パスが macOS の TCC（Transparency, Consent, and Control）によってアプリ単位のアクセス許可確認が求められる保護領域
 * （書類、デスクトップ、ダウンロード、iCloud Drive 等のクラウドストレージ、外部／ネットワークボリューム）配下かどうかを判定する。
 *
 * ad-hoc 署名のローカルビルドでは再ビルドのたびにコード署名ハッシュが変化するため、過去の許可記録が一致せず（tccd の `Failed to match existing code requirement`）、
 * macOS の確認ダイアログが再表示される。ユーザーが許可するまで開発サーバーのファイル読み取りがブロックされ、ダイアログがウィンドウ背面に隠れやすいため案内に使用する。
 */
export function macProtectedFolder(path: string, home: string): boolean {
  const clean = (p: string) => p.replace(/\/+$/, "");
  const target = clean(path);
  const under = (dir: string) => target === dir || target.startsWith(`${dir}/`);
  const base = clean(home);
  return ["Documents", "Desktop", "Downloads", "Library/Mobile Documents", "Library/CloudStorage"].some((d) => under(`${base}/${d}`)) || under("/Volumes");
}

/** 開発サーバーの起動がこの時間（ミリ秒）を超えて遅延した場合に、macOS のフォルダアクセス許可ダイアログ確認案内を表示するしきい値。 */
export const MAC_ACCESS_WAIT_MS = 4000;
