import { closeSync, existsSync, openSync, readSync } from "node:fs";
import { resolve } from "node:path";

/**
 * public/ 配下を参照する Markdown 画像（/shots/… など）に、実ファイルから読み取った width / height 属性を付与する rehype プラグイン。
 * 画像読み込み時のレイアウトシフト（CLS）を防ぎ、loading="lazy" と 900px 幅の縮小版が存在する場合の srcset も付与する。
 * 外部 URL や未対応フォーマットの画像は width / height を付けずにそのまま残す。
 */
// Astro ビルド時のカレントディレクトリ（site/）配下の public/ を参照する
const PUBLIC = resolve(process.cwd(), "public") + "/";
const cache = new Map<string, { width: number; height: number } | null>();

export function rehypeImageSize() {
  return (tree: Node) => {
    visit(tree, (node) => {
      if (node.tagName !== "img") return;
      const props = (node.properties ??= {});
      props.loading ??= "lazy";
      props.decoding ??= "async";
      const src = typeof props.src === "string" ? props.src : "";
      if (!src.startsWith("/") || src.startsWith("//") || props.width !== undefined) return;
      const path = decodeURIComponent(src.split(/[?#]/)[0]!);
      const size = sizeOf(path);
      if (size) {
        props.width = size.width;
        props.height = size.height;
      }
      // 900px 幅の縮小版（scripts/shots-small.mjs で生成）があれば srcset に追加する
      const small = path.replace(/^\/shots\/((?!w900\/)[^?#]+\.webp)$/, "/shots/w900/$1");
      if (size && small !== path && size.width > 1000 && existsSync(PUBLIC + small.slice(1))) {
        props.srcset = `${small} 900w, ${path} ${size.width}w`;
        props.sizes = "(max-width: 860px) calc(100vw - 32px), 720px";
      }
    });
  };
}

function sizeOf(path: string): { width: number; height: number } | null {
  if (cache.has(path)) return cache.get(path)!;
  let size: { width: number; height: number } | null = null;
  try {
    const fd = openSync(PUBLIC + path.slice(1), "r");
    const head = Buffer.alloc(32);
    readSync(fd, head, 0, 32, 0);
    closeSync(fd);
    size = webpSize(head) ?? pngSize(head);
  } catch {
    size = null;
  }
  cache.set(path, size);
  return size;
}

/** WebP（VP8 / VP8L / VP8X）バイナリから画像の幅と高さを読み取る。 */
function webpSize(b: Buffer): { width: number; height: number } | null {
  if (b.toString("ascii", 0, 4) !== "RIFF" || b.toString("ascii", 8, 12) !== "WEBP") return null;
  const chunk = b.toString("ascii", 12, 16);
  if (chunk === "VP8 ") return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  if (chunk === "VP8L") {
    const bits = b.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8X") return { width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
  return null;
}

function pngSize(b: Buffer): { width: number; height: number } | null {
  if (b.readUInt32BE(0) !== 0x89504e47 || b.toString("ascii", 12, 16) !== "IHDR") return null;
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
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
