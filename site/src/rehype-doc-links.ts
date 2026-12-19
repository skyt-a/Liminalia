import { englishHref } from "./i18n/anchors";

/**
 * 英語版の Markdown 本文（チュートリアル、Studio ガイド、やりたいこと別）に含まれる
 * 見出しアンカーリンク（#…）を、対応する英語見出しの ID に変換する rehype プラグイン。
 */
export function rehypeDocLinks() {
  return (tree: Node, file: { path?: string; history?: string[] }) => {
    const path = file.path ?? file.history?.[0] ?? "";
    if (!path.includes("/content/en/")) return;
    visit(tree, (node) => {
      if (node.tagName === "a" && typeof node.properties?.href === "string") {
        node.properties.href = englishHref(node.properties.href);
      }
    });
  };
}

interface Node {
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
}

function visit(node: Node, fn: (n: Node) => void): void {
  fn(node);
  for (const c of node.children ?? []) visit(c, fn);
}
