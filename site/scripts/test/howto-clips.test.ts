import { describe, expect, it } from "vitest";
import { rehypeProse } from "../../src/rehype-prose.ts";

function render(href?: string) {
  const img = { type: "element", tagName: "img", properties: { src: "/video/howto/test.webp", width: 960, height: 540, alt: "背景が切り替わる" } };
  const child = href ? { type: "element", tagName: "a", properties: { href }, children: [img] } : img;
  const tree = { children: [{ tagName: "p", children: [child] }] };
  rehypeProse()(tree, {});
  return tree.children[0];
}

describe("演出の見本", () => {
  it("動画の再生前も見本と説明を表示し、手動で再生できる", () => {
    expect(render("/video/howto/test.mp4")).toMatchObject({
      tagName: "figure",
      children: [
        {
          tagName: "video",
          properties: {
            src: "/video/howto/test.mp4", poster: "/video/howto/test.webp", width: 960, height: 540,
            ariaLabel: "背景が切り替わる", controls: true, muted: true, playsInline: true, preload: "none",
          },
        },
        { tagName: "figcaption", children: [{ value: "背景が切り替わる" }] },
      ],
    });
  });

  it("静止画と他のリンクの表示は変えない", () => {
    expect(render()).toMatchObject({ tagName: "figure", children: [{ tagName: "img", properties: { alt: "" } }, { tagName: "figcaption" }] });
    expect(render("/other.mp4")).toMatchObject({ tagName: "p", children: [{ tagName: "a" }] });
  });
});
