/**
 * サイトの対応言語（既定は日本語、英語は /en/ 配下）と共通 UI（ヘッダー、フッター、目次など）の翻訳辞書。
 * 各ページの本文は言語ごとの .astro ページまたは content 配下の Markdown で管理する。
 */
import { RELEASES } from "../data/version";

export type Lang = "ja" | "en";
export const LANGS: Lang[] = ["ja", "en"];

/** URL パスに言語プレフィックスを付与する（例: "/tutorial/" → "/en/tutorial/"）。 */
export function localePath(lang: Lang, path: string): string {
  if (lang === "ja") return path;
  return path === "/" ? "/en/" : `/en${path}`;
}

/** URL パスから言語コードと言語プレフィックスを除いたパスを分離する。 */
export function splitLang(pathname: string): { lang: Lang; path: string } {
  if (pathname === "/en" || pathname.startsWith("/en/")) return { lang: "en", path: pathname.slice(3) || "/" };
  return { lang: "ja", path: pathname };
}

interface UI {
  siteTitle: string;
  defaultDescription: string;
  skip: string;
  brandLabel: string;
  navLabel: string;
  footNavLabel: string;
  menu: string;
  search: string;
  theme: { label: (name: string) => string; title: string; auto: string; light: string; dark: string };
  toTop: string;
  copy: string;
  copied: string;
  copyFailed: string;
  scrollable: string;
  toc: string;
  crumbs: string;
  prevChapter: string;
  nextChapter: string;
  chapterNav: string;
  switchTo: string;
  switchLabel: string;
  /** ヘッダーナビゲーションのリンク一覧（[href, ラベル]）。 */
  nav: [string, string][];
  /** ヘッダー右端のダウンロードボタン（[href, ラベル]）。 */
  download: [string, string];
  /** フッターの各カラム（見出しとリンク一覧）。 */
  foot: { title: string; links: [string, string][] }[];
  /** フッター左カラムの案内文（[前文, 後文] の間に X リンクを挟む）。 */
  footNote: [string, string];
  legal: [string, string][];
}

export const UI: Record<Lang, UI> = {
  ja: {
    siteTitle: "Liminalia | AI と相談して書けるノベルゲームのエンジンと制作ツール",
    defaultDescription: "AI 連携に対応したノベルゲームのエンジンと制作ツール。シナリオ執筆、構文チェック、テストプレイ、各プラットフォームへの書き出しができます。",
    skip: "本文へ移動",
    brandLabel: "Liminalia（トップへ）",
    navLabel: "サイト",
    footNavLabel: "サイトの案内",
    menu: "メニュー",
    search: "サイト内を検索",
    theme: { label: (n) => `配色: ${n}`, title: "配色を切り替える", auto: "OS に合わせる", light: "ライト", dark: "ダーク" },
    toTop: "ページの先頭へ",
    copy: "コピー",
    copied: "コピーしました",
    copyFailed: "コピーできませんでした",
    scrollable: "横にスクロールできる内容",
    toc: "このページの目次",
    crumbs: "パンくずリスト",
    prevChapter: "前の章",
    nextChapter: "次の章",
    chapterNav: "前後の章",
    switchTo: "EN",
    switchLabel: "英語のページへ",
    nav: [
      ["/try/", "試し書き"],
      ["/tutorial/", "チュートリアル"],
      ["/guide/", "ガイド"],
      ["/reference/", "リファレンス"],
      ["/features/", "機能"],
    ],
    download: ["/download/", "ダウンロード"],
    foot: [
      { title: "はじめる、学ぶ", links: [["/start/", "はじめての方へ"], ["/tutorial/", "チュートリアル"], ["/guide/", "ガイド"], ["/try/", "試し書き"]] },
      { title: "仕様とリファレンス", links: [["/features/", "機能一覧"], ["/reference/", "コマンドリファレンス"], ["/reference/functions/", "式の関数"], ["/docs/", "仕様と技術資料"], ["/glossary/", "用語集"], ["/faq/", "よくある質問"]] },
      { title: "ツールと配布", links: [["/download/", "ダウンロード"], ["/ai-test-play/", "AI でテストプレイ"], ["/docs/mcp/", "AI 連携（MCP）"], ["/vscode/", "VS Code 拡張機能"], ["/plugins/", "公式プラグイン"], ["/migrate/", "移行ガイド"], ["/platforms/", "書き出し先とストア"], ["/showcase/", "作品紹介"], [RELEASES, "GitHub"]] },
    ],
    footNote: ["最新情報は X の ", " でお知らせしています。"],
    legal: [
      ["/license/", "ライセンスと利用条件"],
      ["/privacy/", "プライバシーポリシー"],
      ["/about/", "Liminalia について"],
      ["/contact/", "お問い合わせ"],
    ],
  },
  en: {
    siteTitle: "Liminalia — A visual novel engine and editor you can talk your story through with AI",
    defaultDescription: "A visual novel engine and editor designed to work with AI. Write scenarios, check for errors, test play, and export for web, desktop, and mobile.",
    skip: "Skip to content",
    brandLabel: "Liminalia (home)",
    navLabel: "Site",
    footNavLabel: "Site map",
    menu: "Menu",
    search: "Search this site",
    theme: { label: (n) => `Color theme: ${n}`, title: "Switch the color theme", auto: "Match the OS", light: "Light", dark: "Dark" },
    toTop: "Back to top",
    copy: "Copy",
    copied: "Copied",
    copyFailed: "Couldn't copy",
    scrollable: "Scrollable content",
    toc: "On this page",
    crumbs: "Breadcrumb",
    prevChapter: "Previous",
    nextChapter: "Next",
    chapterNav: "Chapters",
    switchTo: "JA",
    switchLabel: "Japanese page",
    nav: [
      ["/en/try/", "Playground"],
      ["/en/tutorial/", "Tutorial"],
      ["/en/guide/", "Guide"],
      ["/en/reference/", "Reference"],
      ["/en/features/", "Features"],
    ],
    download: ["/en/download/", "Download"],
    foot: [
      { title: "Get started and learn", links: [["/en/start/", "Getting started"], ["/en/tutorial/", "Tutorial"], ["/en/guide/", "Guide"], ["/en/try/", "Try it in the browser"]] },
      { title: "Reference and specs", links: [["/en/features/", "Features"], ["/en/reference/", "Command reference"], ["/en/reference/functions/", "Expression functions"], ["/en/docs/", "Technical docs"], ["/en/glossary/", "Glossary"], ["/en/faq/", "FAQ"]] },
      { title: "Tools and publishing", links: [["/en/download/", "Download"], ["/en/ai-test-play/", "AI test play"], ["/en/docs/mcp/", "AI assistants (MCP)"], ["/en/vscode/", "VS Code extension"], ["/en/plugins/", "Official plugins"], ["/en/migrate/", "Migration guide"], ["/en/platforms/", "Export targets and stores"], ["/en/showcase/", "Showcase"], [RELEASES, "GitHub"]] },
    ],
    footNote: ["Release news is posted on X at ", "."],
    legal: [
      ["/en/license/", "License and terms"],
      ["/en/privacy/", "Privacy policy"],
      ["/en/about/", "About"],
      ["/en/contact/", "Contact"],
    ],
  },
};
