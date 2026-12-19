import type { JSX } from "@solidjs/web";
import { truncSplit } from "../model/trunc.ts";

/**
 * 長いファイル名が狭い列幅で末尾省略されて識別不能になるのを防ぐため、前半と後半の2つの `<span>` に分割して中央省略表示にする（分割位置は `model/trunc.ts`）。
 * `chapter_001.lim` と `chapter_002.lim` や `IMG_…_v11.webp` と `IMG_…_v12.webp` のように末尾だけが異なる兄弟一覧（`siblings`）でも、
 * 共通プレフィックスの後ろにある識別部分を後半側に残して判別できるようにする。
 */
export function middleTruncated(name: string, siblings: readonly string[] = []): JSX.Element {
  const at = truncSplit(name, siblings);
  if (at === null) {
    return (
      <span class="trunc-mid">
        <span class="trunc-head">{name}</span>
      </span>
    );
  }
  const chars = [...name];
  return (
    <span class="trunc-mid">
      <span class="trunc-head">{chars.slice(0, at).join("")}</span>
      <span class="trunc-tail">{chars.slice(at).join("")}</span>
    </span>
  );
}
