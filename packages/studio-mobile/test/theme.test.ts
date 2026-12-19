import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyDocumentTheme, asStudioTheme, readStoredTheme, THEME_STORAGE_KEY } from "../src/app/theme.ts";

function fakeDocument() {
  const classes = new Set<string>();
  const dataset: Record<string, string> = {};
  let themeColor = "#121113";
  const doc = {
    documentElement: {
      dataset,
      removeAttribute(name: string) {
        if (name === "data-theme") delete dataset.theme;
      },
      classList: {
        toggle(cls: string, force: boolean) {
          if (force) classes.add(cls);
          else classes.delete(cls);
        },
      },
    },
    querySelector(sel: string) {
      if (sel !== 'meta[name="theme-color"]') return null;
      return {
        setAttribute(name: string, value: string) {
          if (name === "content") themeColor = value;
        },
      };
    },
  } as unknown as Document;
  return { doc, classes, dataset, getThemeColor: () => themeColor };
}

describe("ブラウザ版・スマホ版の入口と読み込み画面の配色", () => {
  it("localStorage の liminalia.studio.theme を読み取り、未設定や不正値は auto にする", () => {
    expect(asStudioTheme("light")).toBe("light");
    expect(asStudioTheme("dark")).toBe("dark");
    expect(asStudioTheme("auto")).toBe("auto");
    expect(asStudioTheme("unknown")).toBe("auto");
    expect(readStoredTheme({ getItem: (k) => (k === THEME_STORAGE_KEY ? "light" : null) })).toBe("light");
    expect(readStoredTheme({ getItem: (k) => (k === THEME_STORAGE_KEY ? "dark" : null) })).toBe("dark");
    expect(readStoredTheme({ getItem: () => null })).toBe("auto");
    expect(readStoredTheme({ getItem: () => { throw new Error("blocked"); } })).toBe("auto");
  });

  it("html の dark-theme / light-theme・data-theme・meta[name=theme-color] を選択値に合わせて更新する", () => {
    const { doc, classes, dataset, getThemeColor } = fakeDocument();

    expect(applyDocumentTheme(doc, "light", true)).toBe(false);
    expect(classes.has("light-theme")).toBe(true);
    expect(classes.has("dark-theme")).toBe(false);
    expect(dataset.theme).toBe("light");
    expect(getThemeColor()).toBe("#f5f4fb");

    expect(applyDocumentTheme(doc, "dark", false)).toBe(true);
    expect(classes.has("dark-theme")).toBe(true);
    expect(classes.has("light-theme")).toBe(false);
    expect(dataset.theme).toBe("dark");
    expect(getThemeColor()).toBe("#0c0d18");

    expect(applyDocumentTheme(doc, "auto", true)).toBe(true);
    expect(classes.has("dark-theme")).toBe(true);
    expect(dataset.theme).toBeUndefined();
    expect(getThemeColor()).toBe("#0c0d18");

    expect(applyDocumentTheme(doc, "auto", false)).toBe(false);
    expect(classes.has("light-theme")).toBe(true);
    expect(classes.has("dark-theme")).toBe(false);
    expect(dataset.theme).toBeUndefined();
    expect(getThemeColor()).toBe("#f5f4fb");
  });

  it("入口の CSS（entry.css）と書き出し進捗（export-progress.css）がライトモード既定と dark-theme の両方を持つ", () => {
    const entryCss = readFileSync(join(import.meta.dirname, "../src/app/entry.css"), "utf8");
    expect(entryCss).toContain("color-scheme: light;");
    expect(entryCss).toContain(":root.dark-theme");
    expect(entryCss).toContain(":root.dark-theme .project-entry-panel");

    const exportCss = readFileSync(join(import.meta.dirname, "../src/app/export-progress.css"), "utf8");
    expect(exportCss).toContain(":root.dark-theme .export-progress");
  });
});
