import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { STD_WEB_FEATURE_NAMES, STD_WEB_FEATURE_OF, STD_WEB_FEATURES } from "../src/features.ts";

/**
 * チャンク分割用の機能マッピング（features.ts の STD_WEB_FEATURES）が、各描画モジュール（web/<機能>.ts）の renderers と一致しているか検証する。
 * マッピングから漏れると遅延ロード対象にならず、逆に描画側に実装がないと実行時に描画できない。DOM 非依存で検証するためソース文字列からキーを抽出する。
 */

const WEB = join(import.meta.dirname, "../src/web");
const read = (file: string) => readFileSync(join(WEB, file), "utf8");

/** ソース文字列中の "export const <名前>: Record<string, Renderer> = { ... };" からコマンド名キーの一覧を抽出する。 */
function rendererKeys(source: string, name = "renderers"): string[] {
  const start = source.indexOf(`export const ${name}: Record<string, Renderer> = {`);
  if (start < 0) return [];
  const body = source.slice(start, source.indexOf("\n};", start));
  return [...body.matchAll(/^ {2}(?:"([a-z-]+)"|([a-z]+)):/gm)].map((m) => m[1] ?? m[2]!);
}

describe("部品に分けた標準の命令の描画", () => {
  it("表の命令は、部品のファイルの renderers と同じ", () => {
    for (const f of STD_WEB_FEATURE_NAMES) {
      // movie 機能は movie.ts の bgMovieRenderers と index.ts 側でラップされる movie コマンドで構成される
      const keys = f === "movie" ? [...rendererKeys(read("movie.ts"), "bgMovieRenderers"), "movie"] : rendererKeys(read(`${f}.ts`));
      expect([...keys].sort(), f).toEqual([...STD_WEB_FEATURES[f]].sort());
    }
  });

  it("いつも読む描画とは名前がぶつからず、入口（web/index.ts）がどの部品も読める", () => {
    const eager = ["image.ts", "anim.ts", "screen.ts", "text.ts", "html.ts", "notify.ts"].flatMap((f) => rendererKeys(read(f)));
    expect(eager.length).toBeGreaterThan(10);
    expect(eager.filter((name) => STD_WEB_FEATURE_OF.has(name))).toEqual([]);
    const index = read("index.ts");
    for (const f of STD_WEB_FEATURE_NAMES) {
      const key = /^[a-z]+$/.test(f) ? f : `"${f}"`;
      expect(index, f).toMatch(new RegExp(`\\n {2}${key}: \\(\\) =>\\s*(?:\\n\\s*)?import\\("\\./${f}\\.ts"\\)`));
      // エントリポイント（web/index.ts）が機能モジュールを静的 import してしまうとチャンク分割が効かなくなるため、動的 import のみであることを検証する
      expect(index, f).not.toMatch(new RegExp(`^import [^\\n]*from "\\./${f}\\.ts";`, "m"));
    }
  });
});
