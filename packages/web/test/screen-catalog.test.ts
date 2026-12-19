import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { SCREEN_CATALOG_DOCS } from "../scripts/screen-catalog.ts";
import { SCREEN_CATALOG, SHARED_TEXT_GROUPS, SYSTEM_SCREEN_VARS, withScreenCatalog } from "../src/system/screen-catalog.ts";
import { withScreenTemplates } from "../src/system/screens/table.ts";
import { TEXT } from "../src/system/strings.ts";

/**
 * 標準画面カタログ（src/system/screen-catalog.ts）と実装コードおよび設計ドキュメントの整合性を検証する。
 * 新規画面、文言グループ、テーマ設定項目、または差し替えフックを追加した際にカタログが未更新であればテストを失敗させ、どの層が不足しているかを検出できるようにする。
 */

const repo = resolve(import.meta.dirname, "../../..");
const read = (p: string) => readFileSync(resolve(repo, p), "utf8");
const files = (dir: string, ext: string): string[] =>
  readdirSync(resolve(repo, dir), { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(join(dir, d.name), ext) : d.name.endsWith(ext) ? [join(dir, d.name)] : []));

/** 指定した interface 定義のトップレベルプロパティ名一覧を抽出する。 */
function interfaceKeys(source: string, name: string): string[] {
  const start = source.indexOf(`export interface ${name} {`);
  expect(start, name).toBeGreaterThanOrEqual(0);
  let depth = 0;
  let body = "";
  for (let i = source.indexOf("{", start); i < source.length; i++) {
    const c = source[i];
    if (c === "{") depth++;
    if (c === "}") depth--;
    body += c;
    if (depth === 0) break;
  }
  const keys: string[] = [];
  let level = 0;
  for (const line of body.split("\n")) {
    if (level === 1) {
      const m = /^\s*([A-Za-z]+)\??[(:]/.exec(line);
      if (m) keys.push(m[1]!);
    }
    for (const c of line) {
      if (c === "{" || c === "(") level++;
      if (c === "}" || c === ")") level--;
    }
  }
  return keys;
}

const plugin = read("packages/web/src/plugin.ts");
const css = [...files("packages/web/src", ".css"), ...files("packages/std/src/web", ".css")].map(read).join("\n");
const uiStyle = read("packages/web/src/ui-style.ts");
const schema = JSON.parse(read("packages/project/schemas/liminalia.schema.json")) as { properties: { ui: { properties: Record<string, unknown> } } };

describe("標準の画面の一覧", () => {
  it("画面ごとに四つの段のどれかを持たないなら、その理由を書いてある", () => {
    const ids = new Set<string>();
    for (const e of SCREEN_CATALOG) {
      expect(ids.has(e.id), `${e.id} が二つある`).toBe(false);
      ids.add(e.id);
      for (const tier of ["texts", "theme", "replace"] as const) {
        if (e[tier].length === 0) expect(e.without?.[tier], `${e.id} の ${tier} が空で、理由も無い`).toBeDefined();
        else expect(e.without?.[tier], `${e.id} の ${tier} は持っているのに理由がある`).toBeUndefined();
      }
      expect(e.classes.length, `${e.id} の CSS の部品が無い`).toBeGreaterThan(0);
    }
  });

  it("差し替えの口（WebPlugin.screens）をすべて一覧に書いてあり、一覧の口は WebPlugin にある", () => {
    const screens = interfaceKeys(plugin, "StandardScreens");
    expect(screens.length).toBeGreaterThan(10);
    const listed = new Set(SCREEN_CATALOG.flatMap((e) => e.replace));
    for (const k of screens) expect(listed.has(`screens.${k}`), `screens.${k} を一覧に書いていない`).toBe(true);
    const web = interfaceKeys(plugin, "WebPlugin");
    const text = interfaceKeys(read("packages/web/src/dom-host.ts"), "TextTheme");
    const extensions = interfaceKeys(read("packages/web/src/dom-host.ts"), "Extensions");
    const renderers = files("packages/std/src/web", ".ts").map(read).join("\n");
    for (const r of listed) {
      const [head, sub, leaf] = r.split(".");
      expect(web, r).toContain(head);
      if (head === "screens") expect(screens, r).toContain(sub);
      if (head === "extensions") expect(extensions, r).toContain(sub);
      if (head === "extensions" && sub === "text" && leaf) expect(text, r).toContain(leaf);
      // コマンド描画の差し替え項目（extensions.renderers.*）は、標準コマンド側に対応するレンダラーが存在することを確認する
      if (head === "extensions" && sub === "renderers") expect(renderers, r).toMatch(new RegExp(`(["'])${leaf}\\1\\s*:|[{,\\s]${leaf}\\s*:`));
    }
  });

  it("作品の文言の表の群をすべて、どれかの画面か共有の群に書いてあり、書いた鍵は表にある", () => {
    const listed = SCREEN_CATALOG.flatMap((e) => e.texts);
    const groups = new Set([...listed.map((k) => k.split(".")[0]!), ...Object.keys(SHARED_TEXT_GROUPS)]);
    for (const k of Object.keys(TEXT)) expect(groups.has(k), `文言の ${k} を一覧に書いていない`).toBe(true);
    for (const key of listed) {
      let o: unknown = TEXT;
      for (const part of key.replace(/\.\*$/, "").split(".")) o = (o as Record<string, unknown>)?.[part];
      expect(o, `文言の鍵 ${key} が表に無い`).toBeDefined();
      if (key.endsWith(".*")) expect(typeof o, key).toBe("object");
    }
  });

  it("テーマが扱う ui の群をすべて一覧に書いてあり、書いた値は liminalia.json の ui にある", () => {
    const themes = read("packages/lang/src/themes/index.ts");
    const pick = /export type UiThemeValues = Pick<UiConfig, ([^>]+)>/.exec(themes);
    expect(pick).not.toBeNull();
    const groups = [...pick![1]!.matchAll(/"([A-Za-z]+)"/g)].map((m) => m[1]!).concat(["system", "title.menu"]);
    const listed = SCREEN_CATALOG.flatMap((e) => e.theme);
    for (const g of groups) expect(listed.some((p) => p === g || p.startsWith(`${g}.`)), `テーマの値の ${g} を一覧に書いていない`).toBe(true);
    for (const path of listed) {
      let node: { properties?: Record<string, unknown> } | undefined = schema.properties.ui;
      for (const part of path.split(".")) node = node?.properties?.[part] as typeof node;
      expect(node, `ui.${path} が設定の形に無い`).toBeDefined();
    }
  });

  it("CSS の部品はエンジンの CSS か画面を作るソースにあり、変数はエンジンの CSS にある", () => {
    const sources = [...files("packages/web/src", ".ts"), ...files("packages/screens/src", ".ts"), ...files("packages/std/src/web", ".ts")].map(read).join("\n");
    for (const e of SCREEN_CATALOG) {
      for (const c of e.classes) {
        const name = c.slice(1).replace(/-/g, "\\-");
        const inCss = new RegExp(`\\.${name}(?![A-Za-z0-9_-])`).test(css);
        const inSource = new RegExp(`["'\`\\s]${name}(?![A-Za-z0-9_-])`).test(sources);
        expect(inCss || inSource, `${e.id} の ${c}`).toBe(true);
      }
      for (const v of e.vars) expect(css.includes(v) || uiStyle.includes(v), `${e.id} の ${v}`).toBe(true);
    }
    for (const v of SYSTEM_SCREEN_VARS) expect(css, v).toContain(v);
  });

  it("標準の画面を開く所と画面の根の部品は、どれも一覧の画面にある", () => {
    const opens = new Set(SCREEN_CATALOG.flatMap((e) => e.opens ?? []));
    const classes = new Set(SCREEN_CATALOG.flatMap((e) => e.classes));
    const sources = [...files("packages/web/src", ".ts"), ...files("packages/screens/src", ".ts"), ...files("packages/std/src/web", ".ts")].map((f) => [f, read(f)] as const);
    const found: string[] = [];
    for (const [file, src] of sources) {
      for (const m of src.matchAll(/openStandard\("([a-z-]+)"/g)) {
        found.push(m[1]!);
        expect(opens.has(m[1]!), `${file} が開く画面 ${m[1]} を一覧に書いていない`).toBe(true);
      }
      // 標準コマンドが system.openScreen で開く画面（{ name: "archive", closeOnBack: true } など）
      if (file.includes("std/src")) for (const m of src.matchAll(/\{ name: "([a-z-]+)",? (?:allowMenu|closeOnBack)/g)) {
        found.push(m[1]!);
        expect(opens.has(m[1]!), `${file} が開く画面 ${m[1]} を一覧に書いていない`).toBe(true);
      }
      for (const m of src.matchAll(/["`]lm-screen lm-([a-z-]+)/g)) expect(classes.has(`.lm-${m[1]}`), `${file} の画面 .lm-${m[1]} を一覧に書いていない`).toBe(true);
    }
    // 画面名の抽出ロジック自体が期待どおり機能していることを確認する
    expect(found).toEqual(expect.arrayContaining(["ending", "confirm", "help", "items", "archive", "investigate", "map-choice"]));
  });

  describe("部品の表", () => {
    /** CSS ルール一覧（セレクタと宣言ブロック）。ネストされた @layer や @media は内側のルールのみを抽出する。 */
    const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1]!.trim(), body: m[2]! }));
    /** セレクタ文字列からクラス名一覧を抽出する（例: ".lim-chat-row.is-me .lim-chat-bubble" → ["lim-chat-row", "is-me", "lim-chat-bubble"]）。 */
    const classesOf = (selector: string) => [...selector.matchAll(/\.([A-Za-z][\w-]*)/g)].map((m) => m[1]!);
    const mentions = (selector: string, cls: string) => new RegExp(`\\.${cls.replace(/-/g, "\\-")}(?![\\w-])`).test(selector);
    /** フォントやカラー変数を継承するルート要素のクラス名（システム画面レイヤー、システム画面コンテナ、ステージ）。 */
    const ROOTS = ["lm-sys", "lm-screen", "stage"];
    /** ui 設定パスに対応する JSON Schema ノードを取得する。 */
    const schemaNode = (path: string) => {
      let node: { type?: string; anyOf?: { type?: string }[]; properties?: Record<string, unknown> } | undefined = schema.properties.ui;
      for (const part of path.split(".")) node = node?.properties?.[part] as typeof node;
      return node;
    };

    it("どの画面にも部品があり、セレクタのクラスはエンジンの CSS か画面を作るソースにある", () => {
      const sources = [...files("packages/web/src", ".ts"), ...files("packages/screens/src", ".ts"), ...files("packages/std/src/web", ".ts")].map(read).join("\n");
      for (const e of SCREEN_CATALOG) {
        expect(e.parts.length, `${e.id} に部品が無い`).toBeGreaterThan(0);
        const seen = new Set<string>();
        for (const p of e.parts) {
          expect(seen.has(p.selector), `${e.id} の ${p.selector} が二つある`).toBe(false);
          seen.add(p.selector);
          expect(p.name.ja && p.name.en, `${e.id} の ${p.selector} の名前`).toBeTruthy();
          expect(p.name.ja, `${e.id} の ${p.selector} の名前に中点`).not.toMatch(/[・·]/);
          const classes = classesOf(p.selector);
          expect(classes.length, p.selector).toBeGreaterThan(0);
          for (const c of classes) {
            const name = c.replace(/-/g, "\\-");
            expect(new RegExp(`\\.${name}(?![A-Za-z0-9_-])`).test(css) || new RegExp(`["'\`\\s]${name}(?![A-Za-z0-9_-])`).test(sources), `${e.id} の ${p.selector} の .${c}`).toBe(true);
          }
        }
      }
    });

    it("部品のテーマの値は liminalia.json の ui にあり、その画面のテーマの値の段に入っている", () => {
      for (const e of SCREEN_CATALOG) {
        for (const p of e.parts) {
          for (const { path } of p.values) {
            expect(schemaNode(path), `${e.id} の ${p.selector} の ui.${path} が設定の形に無い`).toBeDefined();
            // 画面エントリの theme 一覧（グループまたは個別パス）に含まれるか、システム画面共通の ui.system 配下であることを確認する
            const listed = e.theme.some((t) => path === t || path.startsWith(`${t}.`)) || (!!e.systemVars && path.startsWith("system."));
            expect(listed, `${e.id} の ${p.selector} の ui.${path} が画面のテーマの値の段（theme）に無い`).toBe(true);
          }
        }
      }
    });

    it("部品の CSS の変数は、ui-style.ts がその値から当て、その部品か画面か根の要素の CSS が読む", async () => {
      const { applyUiStyle } = await import("../src/ui-style.ts");
      const fake = () => {
        const vars = new Map<string, string>();
        return { vars, offsetWidth: 1280, offsetHeight: 720, style: { setProperty: (k: string, x: string) => void vars.set(k, x), removeProperty: (k: string) => void vars.delete(k), getPropertyValue: (k: string) => vars.get(k) ?? "" }, classList: { toggle: () => undefined } };
      };
      vi.stubGlobal("document", { getElementById: () => null });
      try {
        for (const e of SCREEN_CATALOG) {
          for (const p of e.parts) {
            for (const { path, var: name } of p.values) {
              if (!name) continue;
              // 該当パスのみにセンチネル値を設定し、対応する CSS 変数へ反映されるかを確認する
              const node = schemaNode(path);
              const sentinel = node?.type === "number" ? 37 : "#010203";
              const ui: Record<string, unknown> = {};
              const keys = path.split(".");
              let at = ui;
              for (const k of keys.slice(0, -1)) at = (at[k] = {}) as Record<string, unknown>;
              at[keys.at(-1)!] = sentinel;
              const stage = fake();
              applyUiStyle({ stage: stage as unknown as HTMLElement, message: fake() as unknown as HTMLElement, name: fake() as unknown as HTMLElement, asset: (kind, file) => `/assets/${kind}/${file}` }, ui);
              expect(stage.vars.get(name) ?? "", `${e.id} の ${p.selector}: ui.${path} を ${name} に当てていない`).toContain(String(sentinel));
              // 対象パーツ自身、同一画面内のパーツ、またはルート要素の CSS ルールでその変数が参照されていることを確認する
              const owners = [...classesOf(p.selector), ...e.classes.flatMap(classesOf), ...e.parts.flatMap((q) => classesOf(q.selector)), ...ROOTS];
              const read = rules.some((r) => r.body.includes(`var(${name}`) && owners.some((c) => mentions(r.selector, c)));
              expect(read, `${e.id} の ${p.selector}: ${name} を読む CSS が無い`).toBe(true);
            }
          }
        }
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  it("docs の表（日本語と英訳）は一覧から作ったものと同じ（違えば npx tsx packages/web/scripts/screen-catalog.ts）", () => {
    for (const { file, lang } of SCREEN_CATALOG_DOCS) {
      const doc = read(file);
      expect(withScreenCatalog(doc, lang), file).toBe(doc);
      expect(withScreenTemplates(doc, lang), file).toBe(doc);
    }
  });
});
