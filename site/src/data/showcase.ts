/**
 * ショーケースページ（src/pages/showcase.astro および英語版）の掲載データ。
 *
 * - WORKS: Liminalia で制作された公開作品一覧（制作者の許諾を得た上で手動追加する。空配列の間はセクション自体を非表示にする）。
 *   サムネイル画像は幅 1280px の WebP として public/showcase/ に配置し、image にはそこからの相対パスを指定する。
 * - EXAMPLES: 公式サンプルプロジェクト一覧（リポジトリの examples/）。Web 体験版と配布用 ZIP は scripts/prepare.mjs、スクリーンショットは scripts/shots-demo.mjs で生成する。
 */

export interface ShowcaseWork {
  title: string;
  /** 英語版ページでの表示タイトル（未指定時は title を使用）。 */
  titleEn?: string;
  /** 制作者・サークル名。 */
  author: string;
  /** 作品の公開・頒布ページ URL（ストア、itch.io、公式サイトなど）。 */
  url: string;
  /** public/showcase/ からのサムネイル画像パス。 */
  image: string;
  /** サムネイル画像の代替テキスト（alt）。 */
  alt: string;
  altEn?: string;
  /** 対応言語コード一覧（"ja", "en" など）。 */
  languages: string[];
  /** 配信プラットフォーム一覧（ブラウザ、Windows、Mac、Android、iOS、Steam など）。 */
  platforms: string[];
  /** 1行の紹介文。 */
  summary: string;
  summaryEn?: string;
}

export const WORKS: ShowcaseWork[] = [];

export interface ShowcaseExample {
  /** examples/ 配下のディレクトリ名（Web 体験版は /play-examples/<名前>/、配布用 ZIP は /downloads/example-<名前>.zip）。 */
  name: string;
  title: string;
  /** サンプルの原文言語。 */
  language: "ja" | "en";
  /** public/shots/ 配下のスクリーンショット画像名。 */
  shot: string;
  summary: string;
  summaryEn: string;
  alt: string;
  altEn: string;
}

export const EXAMPLES: ShowcaseExample[] = [
  {
    name: "lighthouse",
    title: "灯台の最後の夜",
    language: "ja",
    shot: "/shots/showcase-lighthouse.webp",
    summary: "灯台が人の手を離れる前の夜に、灯台守と訪ねてきた人が話す。選択肢二つでエンディングが三通りに変わる（5 分ほど）。",
    summaryEn: "On the night before a lighthouse stops being run by hand, its keeper talks with a visitor. Two choices lead to three endings (about five minutes).",
    alt: "夕方の岬の灯台を背に、ユイカとハルが並んでいる。メッセージウィンドウに「わっ。すみません、勝手に近くまで来てしまって」と表示されている",
    altEn: "Yuika and Haru stand side by side in front of the lighthouse on the cape at dusk. The text box reads, in Japanese, \"Oh! I'm sorry, I didn't mean to wander so close.\"",
  },
  {
    name: "lighthouse-en",
    title: "The Last Night at the Lighthouse",
    language: "en",
    shot: "/shots/showcase-lighthouse-en.webp",
    summary: "同じ物語を英語で書いた作品。英語作品の台詞の書き方、システム画面、既定のフォントを確認できる。",
    summaryEn: "The same story written in English. Shows how dialogue is written in an English game, along with the system screens and default fonts.",
    alt: "夕方の岬の灯台を背に、Yuika と Haru が並んでいる。メッセージウィンドウに英語の台詞が表示されている",
    altEn: "Yuika and Haru stand side by side in front of the lighthouse on the cape at dusk. The text box reads, \"Oh! I'm sorry, I didn't mean to wander so close.\"",
  },
];
