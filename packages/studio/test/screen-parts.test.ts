import { describe, expect, it } from "vitest";
import { screenPreviewTable } from "../../web/src/screen-preview/samples.ts";

/**
 * 「ゲームの画面」タブの要素スタイル編集欄（src/client/screen-parts.tsx）と画面カタログ（@liminalia/web の system/screen-catalog.ts）の整合性を検証する。
 * カタログにテーマ設定値が追加された際、対応する設定項目（game-view.tsx の SECTIONS）が不足していればテストを失敗させる。
 */

/** 単色またはグラデーションを指定できる背景項目（カラーピッカーでは表現できないためテキスト入力欄のまま扱う）。 */
const GRADIENTS = new Set(["system.titleBg", "ending.background", "chapter.background", "chat.background"]);
/** テキスト入力欄で指定する文字列項目（CSS プロパティ値ではない項目）。 */
const CONTENT = new Set(["glyph.text"]);

describe("ゲームの画面の部品の欄", () => {
  it("部品の値はどれもゲームの設定と同じ欄で直せ、色は色の欄、大きさは数の欄（CSS の生の値を並べない）", async () => {
    const { partField } = await import("../src/client/screen-parts.tsx");
    const table = screenPreviewTable();
    let values = 0;
    for (const e of table) {
      for (const p of e.parts) {
        for (const { path, var: name } of p.values) {
          values++;
          const f = partField(path);
          expect(f, `${e.id} の ${p.selector} の ui.${path} の欄が無い`).not.toBeNull();
          if (f!.type === "text") expect(GRADIENTS.has(path) || CONTENT.has(path), `${e.id} の ${p.selector} の ui.${path} が文字の欄`).toBe(true);
          // 色を表す CSS 変数はカラー入力欄、px 単位のサイズは数値入力欄になる
          if (/(?:color|Color|accent|Bg|border|fg)$/.test(path) && !GRADIENTS.has(path)) expect(f!.type, `${e.id} の ui.${path}`).toBe("color");
          if (/(?:size|Size|radius|Radius|gap|width)$/.test(path) && name) expect(f!.type, `${e.id} の ui.${path}`).toBe("number");
        }
      }
    }
    expect(values).toBeGreaterThan(100);
  });

  it("同じ値が効く、同じ画面のほかの部品と、ほかの画面を出す（ui.system の値はほかのシステム画面にも）", async () => {
    const { alsoAffects } = await import("../src/client/screen-parts.tsx");
    const table = screenPreviewTable();
    const save = table.find((e) => e.id === "saveload")!;
    const name = save.parts.find((p) => p.selector === ".lm-slot-name")!;
    const also = alsoAffects("system.accent", save, name, table, "ja");
    expect(also.parts).toContain("メモ");
    expect(also.parts).not.toContain("スロットの番号");
    expect(also.screens).toEqual(expect.arrayContaining(["メニュー", "コンフィグ", "エンディング画面"]));
    expect(also.screens).not.toContain("セーブとロード");
    // タイトル画面専用の項目は、影響する他画面の一覧に含めない
    const title = table.find((e) => e.id === "title")!;
    const button = title.parts.find((p) => p.selector === ".lm-title-button")!;
    expect(alsoAffects("system.titleButtonBg", title, button, table, "ja").screens).toEqual([]);
  });
});
