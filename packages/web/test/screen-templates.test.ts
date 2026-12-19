import { checkScreenTemplates, checkUi } from "@liminalia/lang";
import { describe, expect, it } from "vitest";
import { SCREEN_CATALOG } from "../src/system/screen-catalog.ts";
import { STANDARD_TEMPLATES } from "@liminalia/screens";
import { screenTemplateRules, STANDARD_SCREENS } from "@liminalia/screens/rules";

/**
 * 標準画面テンプレート（src/system/screens）の規約を検証する（docs/design/screen-templates.md）。
 * - 画面カタログ（screen-catalog.ts の classes と parts）に定義されたクラス名をテンプレートが保持していること（複製した画面にもプロジェクト CSS が適用されるようにするため）
 * - 各パーツが data-part と data-version を持つこと（複製したテンプレートに元の標準バージョンを記録するため）
 * テンプレートの読み込みとバインディング動作（ブラウザ環境が必要）は test/e2e/confirm-template.test.ts と screen-template-binder.test.ts で検証する。
 */

/**
 * テンプレート側には記述せず、エンジンが実行時に付与する画面別クラス一覧。
 * 状態に応じて動的に付与するクラス（既存 CSS 互換用。テンプレート側では data-lm-* 属性でも参照可能）およびステージ要素に付与するクラスのうち、
 * テンプレートに静的に書くと意味が変わってしまうものだけを登録する。
 */
const ENGINE_CLASSES: Readonly<Record<string, readonly string[]>> = {
  // 既読・選択不可の選択肢状態クラス（data-lm-read / data-lm-disabled も同時に付与される）およびカスタム screens.choice 表示中のレイヤークラス
  choice: ["is-read", "is-locked", "lm-choices-custom"],
  // エンディング表記の配置クラス（ui.ending.mark）はステージ要素に付与される
  ending: ["lm-ending-mark-above", "lm-ending-mark-none"],
};

/** HTML テンプレート内の全クラス名（class="…" のトークン）を抽出する。 */
const classesOf = (html: string): Set<string> => new Set([...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1]!.split(/\s+/)).filter(Boolean));

describe("標準の画面の型", () => {
  for (const [name, html] of Object.entries(STANDARD_TEMPLATES)) {
    it(`${name}: 部品の一覧のクラス名をすべて持つ`, () => {
      const entry = SCREEN_CATALOG.find((s) => s.id === name);
      expect(entry, `${name} が screen-catalog.ts に無い`).toBeDefined();
      const have = classesOf(html);
      const wanted = [...entry!.classes, ...entry!.parts.map((p) => p.selector)].flatMap((s) => [...s.matchAll(/\.([\w-]+)/g)].map((m) => m[1]!));
      expect(wanted.filter((c) => !have.has(c) && !ENGINE_CLASSES[name]?.includes(c))).toEqual([]);
    });

    it(`${name}: 部品はどれも名前と版を持ち、screen がある`, () => {
      // <template data-list> はパーツ定義ではなくリスト展開用のプレースホルダ
      const parts = [...html.matchAll(/<template\b([^>]*)>/g)].map((m) => m[1]!).filter((a) => !a.includes("data-list="));
      expect(parts.length).toBeGreaterThan(0);
      for (const attrs of parts) {
        expect(attrs).toMatch(/data-part="[\w-]+"/);
        expect(attrs).toMatch(/data-version="\d+"/);
      }
      expect(parts.some((a) => a.includes('data-part="screen"'))).toBe(true);
    });
  }
});

describe("標準の画面の決まり（lim check がテンプレートを確かめるのに読む。screens/rules.ts）", () => {
  const rules = screenTemplateRules();
  it("テンプレートのある画面には、どれも決まりがあり、同じ字面を持つ", () => {
    expect(Object.keys(rules.screens).sort()).toEqual(Object.keys(STANDARD_TEMPLATES).sort());
    for (const [name, html] of Object.entries(STANDARD_TEMPLATES)) expect(rules.screens[name]!.template, name).toBe(html);
  });

  for (const [name, screen] of Object.entries(STANDARD_SCREENS)) {
    it(`${name}: 標準のテンプレートをそのまま写したものは、検査で何も出ない（使う値は決まりにあり、要る data-role を持つ）`, () => {
      const file = `ui/screens/${name}/${name}.html`;
      expect(checkScreenTemplates({ templates: { [name]: file }, rules, read: (f) => (f === file ? screen.template : null) })).toEqual([]);
    });
  }

  it("data-text に書ける鍵は、標準の文言の文字の鍵", () => {
    expect(rules.textKeys).toEqual(expect.arrayContaining(["confirm.yes", "confirm.no", "close"]));
    // 関数型の文言キー（confirm.overwrite など）は data-text に指定できない
    expect(rules.textKeys).not.toContain("confirm.overwrite");
  });
});

describe("liminalia.json の ui.templates", () => {
  const messages = (ui: unknown) => checkUi(ui).map((d) => d.message);
  it("画面の名前 → 作品のフォルダの中の .html", () => {
    expect(messages({ templates: { confirm: "ui/screens/confirm/confirm.html" } })).toEqual([]);
  });
  it("形の誤りを知らせる", () => {
    expect(messages({ templates: "ui/screens" })).toHaveLength(1);
    expect(messages({ templates: { confirm: "ui/screens/confirm/confirm.css" } })).toEqual(["ui.templates.confirm は .html のファイルのパスで書きます"]);
    expect(messages({ templates: { confirm: "../other/confirm.html" } })).toHaveLength(1);
    expect(messages({ templates: { confirm: "/abs/confirm.html" } })).toHaveLength(1);
    expect(messages({ templates: { confirm: 1 } })).toHaveLength(1);
  });
});
