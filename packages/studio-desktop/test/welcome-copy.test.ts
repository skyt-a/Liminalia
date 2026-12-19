import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** 初期画面（プロジェクト新規作成画面）の HTML テンプレート。 */
const html = readFileSync(join(import.meta.dirname, "../src/pages/welcome.html"), "utf8");

describe("新規作成のサンプルの説明", () => {
  it("サンプルは原文の言語の見本（日本語なら星を待つ丘、English なら Waiting for Stars）から作るので、説明に一つの言語を書かない", () => {
    const sample = /<label class="choice"><input[^>]*id="start-sample"[^>]*\/><span>.*?<\/span><\/label>/s.exec(html)?.[0];
    expect(sample).toBeDefined();
    const small = /<small data-en="([^"]*)">([^<]*)<\/small>/.exec(sample!);
    expect(small).not.toBeNull();
    expect(small![1]).not.toMatch(/Japanese|English/i);
    expect(small![2]).not.toMatch(/日本語|英語/);
  });
});
