/**
 * エクスポート完了画面に表示する公開・配布手順ガイドの定義。
 * ブラウザ版出力時は Web 公開手順（itch.io, GitHub Pages, 自前サーバー等）、デスクトップ版出力時は配布手順（アーカイブ化や未署名アプリの起動案内）を提示し、
 * メインプロセス側（export.ts の openGuide）で許可リスト内の URL のみを外部ブラウザで開く。
 */

export type GuideId = "web" | "desktop";

/** 公式ドキュメントサイト内のガイドパス（英語表示時は `/en` プレフィックスが付与される）。 */
export const GUIDE_PAGES: Record<GuideId, string> = {
  web: "/howto/export-web/",
  desktop: "/tutorial/publish/",
};

/** 出力ファイルパス一覧から表示すべきガイド ID を判定して返す（ブラウザ版があれば "web"、デスクトップ版があれば "desktop" の順）。 */
export function guidesFor(outputs: readonly string[]): GuideId[] {
  const out: GuideId[] = [];
  if (outputs.some((p) => /[\\/]browser[\\/][^\\/]+$/.test(p))) out.push("web");
  if (outputs.some((p) => /[\\/](?:mac|windows|linux)[\\/]/.test(p))) out.push("desktop");
  return out;
}

export const isGuideId = (v: unknown): v is GuideId => typeof v === "string" && Object.hasOwn(GUIDE_PAGES, v);
