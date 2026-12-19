import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { asStudioTheme, themeSheetColor } from "../src/shared/theme.ts";

describe("デスクトップ版の配色設定", () => {
  it("有効な配色（auto / light / dark）だけを受け取る", () => {
    expect(asStudioTheme("auto")).toBe("auto");
    expect(asStudioTheme("light")).toBe("light");
    expect(asStudioTheme("dark")).toBe("dark");
    expect(asStudioTheme("sepia")).toBeNull();
    expect(asStudioTheme(undefined)).toBeNull();
    expect(asStudioTheme(null)).toBeNull();
  });

  it("ウィンドウの地の色は light / dark と OS の配色に従う", () => {
    expect(themeSheetColor("light", false)).toBe("#f5f4fb");
    expect(themeSheetColor("light", true)).toBe("#f5f4fb");
    expect(themeSheetColor("dark", false)).toBe("#0c0d18");
    expect(themeSheetColor("dark", true)).toBe("#0c0d18");
    expect(themeSheetColor("auto", false)).toBe("#f5f4fb");
    expect(themeSheetColor("auto", true)).toBe("#0c0d18");
  });

  it("はじめの画面（body.on-start）にダークモード用のスタイルが定義されている", () => {
    const css = readFileSync(join(import.meta.dirname, "../src/pages/pages.css"), "utf8");
    expect(css).toContain(":root.dark-theme body.on-start");
    expect(css).toContain(":root.dark-theme .hero-media::after");
    expect(css).toContain(":root.dark-theme .shelf");
    expect(css).toContain(":root.dark-theme .action");
  });
});
