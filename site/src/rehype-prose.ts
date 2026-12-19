import { CHOICE_OPTION, COMMANDS } from "./data/commands";

/**
 * ドキュメント本文（チュートリアル、Studio ガイド、やりたいこと別、技術資料の Markdown）の HTML を整形する rehype プラグイン（rehypeImageSize の後に実行）。
 * - テーブルの .table-wrap ラップ、Callout 変換、箇条書き先頭キーの強調、h2/h3 へのアンカーリンク付与
 * - 画像単独の段落を figure でラップし、alt テキストを figcaption に移す（スクリーンリーダーでの重複読み上げ防止のため img の alt は空にする）
 * - 本文中の既知の `@コマンド名` をコマンドリファレンス（英語版は /en/reference/）へのリンクに変換する
 * - プレーンテキストおよび .lim コードブロックの行頭 `@コマンド名` に span.lim-cmd を付与して色分けする
 */
const KNOWN = new Set([...COMMANDS.map((c) => c.name), ...(CHOICE_OPTION ? ["choice"] : [])]);
/** 行頭の @コマンド名を色分けする対象コードブロックの言語名（言語指定なしは plaintext になる）。 */
const LIM_LANGS = new Set(["plaintext", "text", "txt", "lim", ""]);

export function rehypeProse() {
  return (tree: Node, file: { path?: string; history?: string[] }) => {
    const path = file.path ?? file.history?.[0] ?? "";
    const en = path.includes("/content/en/");
    const reference = en ? "/en/reference/" : "/reference/";
    figures(tree);
    callouts(tree, en);
    tables(tree);
    listKeys(tree);
    commandLinks(tree, reference, false);
    headingAnchors(tree);
    visit(tree, (node) => {
      if (node.tagName !== "pre") return;
      const lang = String(node.properties?.dataLanguage ?? "");
      if (!LIM_LANGS.has(lang)) return;
      const code = node.children?.find((c) => c.tagName === "code");
      if (code) markCommands(code);
    });
  };
}

/** Markdown のテーブルを角丸カード枠（.table-wrap）で包む。 */
function tables(node: Node): void {
  const children = node.children;
  if (!children) return;
  for (let i = 0; i < children.length; i++) {
    const c = children[i]!;
    if (c.tagName === "table") {
      children[i] = {
        type: "element",
        tagName: "div",
        properties: { className: ["table-wrap"] },
        children: [c],
      };
      continue;
    }
    tables(c);
  }
}

const CALLOUT_LABELS = {
  ja: { note: "補足", tip: "ヒント", important: "重要", warning: "注意", caution: "警告" },
  en: { note: "Note", tip: "Tip", important: "Important", warning: "Warning", caution: "Caution" },
} as const;

type CalloutKind = keyof typeof CALLOUT_LABELS.ja;

/**
 * Callout 化:
 * 1. GitHub アラート記法（> [!NOTE] / [!TIP] / [!IMPORTANT] / [!WARNING] / [!CAUTION]）
 * 2. 独立段落の「限界: ...」「注意: ...」「補足: ...」「Limitation: ...」「Note: ...」「Warning: ...」
 */
function callouts(node: Node, en: boolean): void {
  const children = node.children;
  if (!children) return;
  const labels = en ? CALLOUT_LABELS.en : CALLOUT_LABELS.ja;
  for (let i = 0; i < children.length; i++) {
    const c = children[i]!;
    if (c.tagName === "blockquote") {
      const firstP = (c.children ?? []).find((x) => x.tagName === "p");
      const firstT = firstP ? firstText(firstP) : null;
      const m = firstT?.node.value?.match(/^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*\n?/i);
      if (m && firstT) {
        const kind = m[1]!.toLowerCase() as CalloutKind;
        firstT.node.value = firstT.node.value!.slice(m[0].length);
        // 最初のテキストが空になり次が <br> なら取り除く
        if (!firstT.node.value && firstT.parent?.children) {
          const idx = firstT.parent.children.indexOf(firstT.node);
          if (idx >= 0) firstT.parent.children.splice(idx, 1);
          if (firstT.parent.children[0]?.tagName === "br") firstT.parent.children.shift();
        }
        const body = (c.children ?? []).filter((x) => !(x.tagName === "p" && !textOf(x).trim()));
        children[i] = makeCallout(kind, labels[kind], body);
        continue;
      }
    }
    if (c.tagName === "p") {
      const firstT = firstText(c);
      const val = firstT?.node.value ?? "";
      const m = val.match(/^(限界|注意|補足|Limitation|Limitations|Warning|Note)\s*[:：]\s*/);
      if (m && firstT && firstT.parent === c) {
        const raw = m[1]!;
        const kind: CalloutKind =
          raw === "限界" || raw === "注意" || raw === "Limitation" || raw === "Limitations" || raw === "Warning"
            ? "warning"
            : "note";
        const title = raw === "限界" ? "制限事項" : raw === "Limitation" || raw === "Limitations" ? "Limitation" : labels[kind];
        firstT.node.value = val.slice(m[0].length);
        children[i] = makeCallout(kind, title, [c]);
        continue;
      }
    }
    callouts(c, en);
  }
}

function makeCallout(kind: CalloutKind, title: string, body: Node[]): Node {
  return {
    type: "element",
    tagName: "aside",
    properties: { className: ["callout", `callout-${kind}`] },
    children: [
      { type: "element", tagName: "p", properties: { className: ["callout-title"] }, children: [{ type: "text", value: title }] },
      ...body,
    ],
  };
}

/**
 * 箇条書き（ul > li）の先頭が「項目名: 説明」形式なら、項目名を strong.li-key で強調する。
 * 例: `- パック（--pack）: ...` / `- 人がすること: ...` / `- build.encrypt: ...`
 */
function listKeys(node: Node): void {
  const children = node.children;
  if (!children) return;
  if (node.tagName === "ul") {
    for (const li of children) {
      if (li.tagName !== "li") continue;
      highlightListItemKey(li);
      listKeys(li);
    }
    return;
  }
  for (const c of children) listKeys(c);
}

function highlightListItemKey(li: Node): void {
  const container = li.children?.find((c) => c.tagName === "p") ?? li;
  const kids = container.children;
  if (!kids || kids.length === 0) return;
  // 先頭がすでに strong なら触らない
  if (kids[0]?.tagName === "strong") return;
  // 先頭から最大 4 ノード（テキストとインラインコード）を走査し、32 文字以内の区切りコロン（: / ：）を探す
  let acc = "";
  for (let i = 0; i < Math.min(kids.length, 4); i++) {
    const k = kids[i]!;
    if (k.type === "text") {
      const val = k.value ?? "";
      // URL（http:// 等）や時刻（12:00）を避けつつ、区切りコロンを探す
      const m = val.match(/^(.*?)([:：])(\s+|$)/);
      if (m) {
        const before = m[1]!;
        const colon = m[2]!;
        const after = val.slice(before.length + colon.length);
        const keyLen = (acc + before).trim().length;
        // 後ろに本文が続き、キー名が短く、URL スキームでない場合のみ強調する
        const hasMoreText = after.trim().length > 0 || i + 1 < kids.length;
        if (keyLen >= 1 && keyLen <= 32 && hasMoreText && !/https?$|file$/i.test(acc + before)) {
          const prefixNodes: Node[] = kids.slice(0, i);
          if (before) prefixNodes.push({ type: "text", value: before });
          const strong: Node = {
            type: "element",
            tagName: "strong",
            properties: { className: ["li-key"] },
            children: [...prefixNodes, { type: "text", value: colon }],
          };
          const rest: Node[] = [];
          if (after) rest.push({ type: "text", value: after });
          kids.splice(0, i + 1, strong, ...rest);
          return;
        }
      }
      acc += val;
      if (acc.length > 36) return;
    } else if (k.tagName === "code") {
      acc += textOf(k);
      if (acc.length > 36) return;
    } else {
      return;
    }
  }
}

/** h2 / h3 に空のアンカーリンクを添える（# は CSS で描画し、見出しテキストに含めない）。 */
function headingAnchors(node: Node): void {
  visit(node, (n) => {
    if (n.tagName !== "h2" && n.tagName !== "h3") return;
    const id = typeof n.properties?.id === "string" ? n.properties.id : "";
    if (!id) return;
    n.children ??= [];
    n.children.push({
      type: "element",
      tagName: "a",
      properties: { href: `#${id}`, className: ["h-anchor"], ariaHidden: "true", tabIndex: -1 },
      children: [],
    });
  });
}

/** 画像のみの段落を figure に変換する。演出動画へのリンク付き画像は動画のポスターにする。 */
function figures(node: Node): void {
  const children = node.children;
  if (!children) return;
  for (let i = 0; i < children.length; i++) {
    const p = children[i]!;
    const inner = p.tagName === "p" ? (p.children ?? []).filter((c) => !(c.type === "text" && !c.value?.trim())) : [];
    const item = inner.length === 1 ? inner[0] : undefined;
    const href = item?.properties?.href;
    const clip = item?.tagName === "a" && typeof href === "string" && /^\/video\/howto\/[\w-]+\.mp4$/.test(href);
    const img = clip && item.children?.length === 1 ? item.children[0] : item;
    if (img?.tagName !== "img") {
      figures(p);
      continue;
    }
    const alt = typeof img.properties?.alt === "string" ? img.properties.alt.trim() : "";
    if (!alt) continue;
    if (!clip) img.properties!.alt = "";
    const media: Node = clip ? {
      type: "element",
      tagName: "video",
      properties: {
        src: href, poster: img.properties!.src, width: img.properties!.width, height: img.properties!.height,
        controls: true, muted: true, playsInline: true, preload: "none", ariaLabel: alt,
      },
      children: [item],
    } : img;
    children[i] = {
      type: "element",
      tagName: "figure",
      properties: {},
      children: [media, { type: "element", tagName: "figcaption", properties: {}, children: [{ type: "text", value: alt }] }],
    };
  }
}

/** 本文中の既知の `@コマンド名` をリファレンスへのリンクに変換する（既存リンク、見出し、コードブロック内は対象外）。 */
function commandLinks(node: Node, reference: string, inside: boolean): void {
  const children = node.children;
  if (!children) return;
  for (let i = 0; i < children.length; i++) {
    const c = children[i]!;
    if (c.tagName === "pre") continue;
    const skip = inside || c.tagName === "a" || /^h[1-6]$/.test(c.tagName ?? "");
    if (c.tagName === "code" && !skip) {
      const name = /^@([a-z][a-z0-9-]*)$/.exec(textOf(c).trim())?.[1];
      if (name && KNOWN.has(name)) children[i] = { type: "element", tagName: "a", properties: { href: `${reference}${name}/`, className: ["cmd-link"] }, children: [c] };
      continue;
    }
    commandLinks(c, reference, skip);
  }
}

/** コードブロックの各行（Shiki が分割した span.line）の先頭にある `@コマンド名` を span.lim-cmd で囲む。 */
function markCommands(code: Node): void {
  for (const line of code.children ?? []) {
    const first = firstText(line);
    if (!first?.parent || !first.node.value) continue;
    const m = /^(\s*)(@[a-z][a-z0-9-]*)(?=\s|$)/.exec(first.node.value);
    if (!m) continue;
    const { node, parent } = first;
    const rest = node.value!.slice(m[0].length);
    const parts: Node[] = [
      ...(m[1] ? [{ type: "text", value: m[1] }] : []),
      { type: "element", tagName: "span", properties: { className: ["lim-cmd"] }, children: [{ type: "text", value: m[2] }] },
      ...(rest ? [{ type: "text", value: rest }] : []),
    ];
    parent.children!.splice(parent.children!.indexOf(node), 1, ...parts);
  }
}

function firstText(node: Node, parent?: Node): { node: Node; parent?: Node } | null {
  if (node.type === "text") return { node, parent };
  for (const c of node.children ?? []) {
    const found = firstText(c, node);
    if (found) return found;
  }
  return null;
}

interface Node {
  type?: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
}

function visit(node: Node, fn: (n: Node) => void): void {
  fn(node);
  for (const c of node.children ?? []) visit(c, fn);
}

function textOf(node: Node): string {
  return node.type === "text" ? (node.value ?? "") : (node.children ?? []).map(textOf).join("");
}
