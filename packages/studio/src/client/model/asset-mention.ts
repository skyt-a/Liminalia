import type { AssetIndex } from "../../protocol.ts";
import { mediaOf } from "./asset-kind.ts";

/**
 * AI 応答内のインラインコード（`素材名`）等の文字列をプロジェクト内の実在素材へ解決するモデル（UI 非依存）。
 * 素材として扱える拡張子を持つ文字列のみを対象とし、以下の形式を受け付ける:
 * - カテゴリ付きのパス（`backgrounds/room/day.png`、または `assets/` や作業コピー絶対パスが前置されたもの）
 * - カテゴリ内の相対パス（`room/day.png`）またはファイル名単体（`day.png`）で、プロジェクト内で一意に特定できるもの
 * 多言語差し替え素材（`@<言語>/` 配下）とベース素材の両方に一致する場合はベース素材を優先し、複数候補に曖昧一致する場合やフォルダ名（末尾 `/`）は誤表示防止のため解決しない。
 */

export interface AssetRef {
  /** 素材カテゴリフォルダ名（`"backgrounds"`・`"characters"` など）。 */
  kind: string;
  /** カテゴリフォルダからの相対パス。 */
  path: string;
}

interface Lookup {
  /** `"カテゴリ/相対パス"` 完全一致の検索マップ。 */
  full: Map<string, AssetRef>;
  /** 末尾セグメント（ファイル名単体や `"サブフォルダ/ファイル名"`）からのサフィックス検索マップ。 */
  tail: Map<string, AssetRef[]>;
}

const lookups = new WeakMap<AssetIndex, Lookup>();

function lookupOf(index: AssetIndex): Lookup {
  let l = lookups.get(index);
  if (l) return l;
  l = { full: new Map(), tail: new Map() };
  for (const [kind, files] of Object.entries(index)) {
    for (const path of files) {
      const ref = { kind, path };
      l.full.set(`${kind}/${path}`, ref);
      const segs = path.split("/");
      for (let i = 0; i < segs.length; i++) {
        const key = segs.slice(i).join("/");
        const list = l.tail.get(key);
        if (list) list.push(ref);
        else l.tail.set(key, [ref]);
      }
    }
  }
  lookups.set(index, l);
  return l;
}

/** テキスト中の素材表記を素材インデックスと照合し、一意に定まる `AssetRef` を返す（該当なし・曖昧一致時は `null`）。 */
export function resolveAssetMention(text: string, index: AssetIndex): AssetRef | null {
  const t = text.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (t === "" || t.endsWith("/") || /\s/.test(t) || mediaOf(t) === null) return null;
  const l = lookupOf(index);
  const segs = t.split("/").filter((s) => s !== "");
  // 先頭に assets/ や作業コピーの絶対パスが付いていても解決できるよう、外側のセグメントから最長一致で探索する
  for (let i = 0; i <= segs.length - 2; i++) {
    const ref = l.full.get(segs.slice(i).join("/"));
    if (ref) return ref;
  }
  // カテゴリ省略の相対パス・ファイル名一致（候補が1件のみ、またはベース素材＋多言語差し替えの組のみの場合に解決）
  const hits = l.tail.get(segs.join("/")) ?? [];
  if (hits.length === 1) return hits[0]!;
  const base = hits.filter((h) => !h.path.startsWith("@"));
  return base.length === 1 ? base[0]! : null;
}
