/** エントリ画面フッターのリンク定義（MIT ライセンス、プライバシーポリシー、サードパーティライセンス。プライバシーポリシーは公式サイト、ライセンス2種は同梱ファイルを新規タブかつ noopener で開く）。 */
export interface EntryLink {
  label: string;
  href: string;
  target: "_blank";
  rel: "noopener";
}

const SITE = "https://liminalia.skyta.dev";

/**
 * ブラウザ版の保存データをすべて消去するリセット画面（配信側 Worker が提供する src/worker/index.ts の /reset）へのリンクを返す。
 * 同一タブで開き、同意済みプラグインによる保存データ改ざんが疑われる場合の復旧手段として機能する（監査 W-5）。
 */
export function resetLink(english: boolean): { label: string; href: string } {
  return { label: english ? "Delete browser data" : "ブラウザの保存を消す", href: "/reset" };
}

export function entryLinks(english: boolean): EntryLink[] {
  const site = english ? `${SITE}/en` : SITE;
  const open = { target: "_blank", rel: "noopener" } as const;
  return [
    { label: english ? "MIT License" : "MIT ライセンス", href: "/LICENSE.txt", ...open },
    { label: english ? "Privacy policy" : "プライバシーポリシー", href: `${site}/privacy`, ...open },
    { label: english ? "Open source licenses" : "オープンソースのライセンス", href: "/THIRD-PARTY-NOTICES.txt", ...open },
  ];
}
