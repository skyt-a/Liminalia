import { describe, expect, it } from "vitest";
import { browsers, e2e, openPlayer, startProject } from "./harness.ts";

describe.skipIf(!e2e)("ボタンの透過判定", () => {
  it("同じ画像のしきい値を別々に判定し、透過画素では背面を選ぶ", async () => {
    const project = await startProject({ scenario: { test: "{speed 0ms 本文。}\n@stop" }, config: { entry: "test" } });
    const clients = await browsers();
    try {
      for (const { browser } of clients) {
        const page = await openPlayer(browser, project.url, "test");
        const result = await page.evaluate(`(async () => {
          const { button } = await import("/src/ui-parts.ts");
          const canvas = document.createElement("canvas");
          canvas.width = 3;
          canvas.height = 513;
          const g = canvas.getContext("2d");
          g.fillStyle = "rgba(0,0,0,0.5)";
          g.fillRect(1, 0, 1, 513);
          g.fillStyle = "black";
          g.fillRect(2, 0, 1, 513);
          const image = canvas.toDataURL();
          const hits = [];
          const add = (label, threshold) => {
            const el = document.createElement("button");
            el.style.cssText = "position:fixed;left:0;top:0;width:120px;height:60px;z-index:2147483647";
            document.body.append(el);
            return button(el, { onPress: () => hits.push(label), hit: threshold == null ? "box" : { alpha: true, threshold, image } });
          };
          const bottom = add("bottom");
          const middle = add("middle", 80);
          const top = add("top", 180);
          const click = (x) => top.el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: 50 }));
          for (let i = 0; i < 100; i++) {
            click(20);
            if (hits.at(-1) === "bottom") break;
            await new Promise((resolve) => requestAnimationFrame(resolve));
          }
          hits.length = 0;
          for (const x of [20, 60, 100]) click(x);
          for (const b of [top, middle, bottom]) { b.dispose(); b.el.remove(); }
          return hits;
        })()`);
        expect(result).toEqual(["bottom", "middle", "top"]);
        await page.close();
      }
    } finally {
      for (const { browser } of clients) await browser.close();
      await project.close();
    }
  }, 120_000);
});
