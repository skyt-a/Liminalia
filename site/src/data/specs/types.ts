import { CHOICE_OPTION, COMMANDS } from "../commands";
import type { Lang } from "../../i18n/ui";

/** 日英対訳テキスト。 */
export interface BiText {
  ja: string;
  en: string;
}

export const bi = (ja: string, en: string): BiText => ({ ja, en });

export type SpecGroupId = "language" | "runtime" | "tools" | "ai" | "extend" | "release";

export type SpecCodeLang = "lim" | "json" | "ts" | "js" | "bash" | "html" | "css" | "yaml" | "text";

export interface ParagraphBlock {
  kind: "p";
  text: BiText;
}

export interface ListItem {
  key?: BiText;
  text: BiText;
  items?: ListItem[];
}

export interface ListBlock {
  kind: "list";
  ordered?: boolean;
  items: ListItem[];
}

export interface TableBlock {
  kind: "table";
  columns: BiText[];
  rows: BiText[][];
  /** セルの値を <code> で等幅表示する列インデックス（0 始まり）。 */
  monoCols?: number[];
}

export interface CodeBlock {
  kind: "code";
  lang: SpecCodeLang;
  code: string | BiText;
}

export interface DefItem {
  term: BiText;
  meta?: BiText;
  desc: BiText;
}

export interface DefsBlock {
  kind: "defs";
  items: DefItem[];
}

export interface CalloutBlock {
  kind: "callout";
  tone: "note" | "tip" | "warning";
  title?: BiText;
  text: BiText;
}

export type SpecBlock = ParagraphBlock | ListBlock | TableBlock | CodeBlock | DefsBlock | CalloutBlock;

export interface SpecSubSection {
  id: string;
  title: BiText;
  blocks: SpecBlock[];
}

export interface SpecSection {
  id: string;
  title: BiText;
  blocks?: SpecBlock[];
  subsections?: SpecSubSection[];
}

export interface SpecChapter {
  id: string;
  group: SpecGroupId;
  title: BiText;
  /** 一覧カードと meta description に使う要約。 */
  summary: BiText;
  /** ページ冒頭の概要段落。 */
  lead: BiText;
  /** 対象となる実装パッケージ名。 */
  packages: readonly string[];
  sections: SpecSection[];
}

export interface SpecGroup {
  id: SpecGroupId;
  title: BiText;
  chapters: SpecChapter[];
}

const KNOWN_COMMANDS = new Set([...COMMANDS.map((c) => c.name), ...(CHOICE_OPTION ? ["choice"] : [])]);

export function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function localizeHref(href: string, lang: Lang): string {
  if (lang === "en" && href.startsWith("/") && !href.startsWith("/en/") && !href.startsWith("/schemas/")) {
    return `/en${href}`;
  }
  return href;
}

/**
 * インライン記法（`code` と `[label](/href/)`）を HTML エスケープして変換する。
 * 既知の `@コマンド名` はコマンドリファレンスへのリンクに変換する。
 */
export function renderInlineHtml(raw: string, lang: Lang, monoWrap = false): string {
  if (monoWrap) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === "-") return escapeHtml(trimmed);
    const cmd = /^@([a-z][a-z0-9-]*)$/.exec(trimmed)?.[1];
    if (cmd && KNOWN_COMMANDS.has(cmd)) {
      const ref = lang === "en" ? `/en/reference/${cmd}/` : `/reference/${cmd}/`;
      return `<a href="${ref}" class="cmd-link"><code>${escapeHtml(trimmed)}</code></a>`;
    }
    return `<code>${escapeHtml(trimmed)}</code>`;
  }

  const tokenRe = /`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let out = "";
  let last = 0;
  for (let m: RegExpExecArray | null; (m = tokenRe.exec(raw)); ) {
    out += escapeHtml(raw.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1] !== undefined) {
      const code = m[1];
      const cmd = /^@([a-z][a-z0-9-]*)$/.exec(code.trim())?.[1];
      if (cmd && KNOWN_COMMANDS.has(cmd)) {
        const ref = lang === "en" ? `/en/reference/${cmd}/` : `/reference/${cmd}/`;
        out += `<a href="${ref}" class="cmd-link"><code>${escapeHtml(code)}</code></a>`;
      } else {
        out += `<code>${escapeHtml(code)}</code>`;
      }
    } else if (m[2] !== undefined && m[3] !== undefined) {
      const href = localizeHref(m[3], lang);
      out += `<a href="${escapeHtml(href)}">${renderInlineHtml(m[2], lang, false)}</a>`;
    }
  }
  out += escapeHtml(raw.slice(last));
  return out;
}

/** コードブロックを HTML に変換する（.lim の行頭 `@コマンド` は span.lim-cmd で色分けする）。 */
export function renderCodeHtml(code: string, codeLang: SpecCodeLang): string {
  if (codeLang !== "lim") return escapeHtml(code);
  return code
    .split("\n")
    .map((line) => {
      const m = /^(\s*)(@[a-z][a-z0-9-]*)(?=\s|$)(.*)$/.exec(line);
      if (!m) return escapeHtml(line);
      return `${escapeHtml(m[1] ?? "")}<span class="lim-cmd">${escapeHtml(m[2] ?? "")}</span>${escapeHtml(m[3] ?? "")}`;
    })
    .join("\n");
}

/** Doc.astro の目次（h2、h3）に渡す見出し配列を抽出する。 */
export function chapterHeadings(chapter: SpecChapter, lang: Lang): { depth: number; slug: string; text: string }[] {
  const out: { depth: number; slug: string; text: string }[] = [];
  for (const sec of chapter.sections) {
    out.push({ depth: 2, slug: sec.id, text: sec.title[lang] });
    for (const sub of sec.subsections ?? []) {
      out.push({ depth: 3, slug: sub.id, text: sub.title[lang] });
    }
  }
  return out;
}

function inlineMd(raw: string, lang: Lang, monoWrap = false): string {
  if (monoWrap) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === "-") return trimmed;
    return `\`${trimmed.replaceAll("|", "\\|")}\``;
  }
  return raw.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label: string, href: string) => `[${label}](${localizeHref(href, lang)})`);
}

function listItemsToMd(items: ListItem[], lang: Lang, ordered = false, indent = ""): string {
  const lines: string[] = [];
  for (let idx = 0; idx < items.length; idx++) {
    const it = items[idx]!;
    const bullet = ordered ? `${idx + 1}. ` : "- ";
    const head = it.key ? `**${inlineMd(it.key[lang], lang)}**: ` : "";
    lines.push(`${indent}${bullet}${head}${inlineMd(it.text[lang], lang)}`);
    if (it.items?.length) {
      lines.push(listItemsToMd(it.items, lang, false, `${indent}${ordered ? "   " : "  "}`));
    }
  }
  return lines.join("\n");
}

function blockToMd(block: SpecBlock, lang: Lang): string {
  switch (block.kind) {
    case "p":
      return inlineMd(block.text[lang], lang);
    case "list":
      return listItemsToMd(block.items, lang, block.ordered);
    case "table": {
      const mono = new Set(block.monoCols ?? []);
      const esc = (s: string) => s.replaceAll("|", "\\|").replace(/\n+/g, " ");
      const head = `| ${block.columns.map((c) => esc(c[lang])).join(" | ")} |`;
      const sep = `| ${block.columns.map(() => "---").join(" | ")} |`;
      const rows = block.rows.map(
        (r) => `| ${r.map((cell, ci) => esc(inlineMd(cell[lang], lang, mono.has(ci)))).join(" | ")} |`,
      );
      return [head, sep, ...rows].join("\n");
    }
    case "code": {
      const text = typeof block.code === "string" ? block.code : block.code[lang];
      const fence = block.lang === "text" ? "" : block.lang;
      return `\`\`\`${fence}\n${text}\n\`\`\``;
    }
    case "defs":
      return block.items
        .map((d) => {
          const meta = d.meta ? ` (${inlineMd(d.meta[lang], lang)})` : "";
          return `- **${inlineMd(d.term[lang], lang)}**${meta}: ${inlineMd(d.desc[lang], lang)}`;
        })
        .join("\n");
    case "callout": {
      const defaultTitle =
        block.tone === "warning"
          ? lang === "en"
            ? "Warning"
            : "注意"
          : block.tone === "tip"
            ? lang === "en"
              ? "Tip"
              : "ヒント"
            : lang === "en"
              ? "Note"
              : "補足";
      const label = block.title ? block.title[lang] : defaultTitle;
      return `> **${label}**: ${inlineMd(block.text[lang], lang)}`;
    }
  }
}

/** TypeScript の構造化章データから機械可読 Markdown（/docs/<id>.md、Accept: text/markdown 用）を生成する。 */
export function specToMarkdown(chapter: SpecChapter, lang: Lang): string {
  const lines: string[] = [
    `# ${chapter.title[lang]}`,
    "",
    inlineMd(chapter.lead[lang], lang),
    "",
    `${lang === "en" ? "Packages" : "対象パッケージ"}: ${chapter.packages.map((p) => `\`${p}\``).join(", ")}`,
  ];
  for (const sec of chapter.sections) {
    lines.push("", `## ${sec.title[lang]}`);
    for (const b of sec.blocks ?? []) {
      lines.push("", blockToMd(b, lang));
    }
    for (const sub of sec.subsections ?? []) {
      lines.push("", `### ${sub.title[lang]}`);
      for (const b of sub.blocks) {
        lines.push("", blockToMd(b, lang));
      }
    }
  }
  lines.push("");
  return lines.join("\n");
}
