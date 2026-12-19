import { checkScreenTemplates } from "@liminalia/lang";
import { screenTemplateRules } from "@liminalia/screens/rules";
import { describe, expect, it } from "vitest";
import { STANDARD_TEMPLATES } from "@liminalia/screens";
import { attrValue, pageLink, safeCss, safeUrl, unsafeUrl } from "../src/system/template.ts";

/**
 * 画面テンプレートの URL バリデーション（src/system/template.ts の safeUrl / pageLink / unsafeUrl）を検証する。
 * ブラウザの URL パーサーが先頭・末尾の制御文字や空白、途中のタブ・改行を除去する挙動を考慮し、難読化された javascript: スキームなどが通過しないことを確認する。
 * 実 DOM 要素・属性（<area>、SVG の <a xlink:href>、data-attr-href）での検証は test/e2e/screen-template-binder.test.ts で行う。
 */

const BASE = "http://localhost:5173/game/index.html";

/** 許可されるべき安全な URL 一覧。 */
const GOOD = ["assets/images/a.png", "./a.png", "../a.png", "/assets/a.png", "a.png?x=1", "#top", "", "data:image/png;base64,AAAA", "DATA:image/webp;base64,AAAA", "blob:http://localhost:5173/0b6f", "a b.png"];

/** 拒否されるべき危険な URL 一覧（外部 URL やスクリプト実行スキーム）。 */
const BAD = [
  "javascript:alert(1)",
  "JaVaScRiPt:alert(1)",
  "\u0001javascript:alert(1)",
  "\u0000\u001fjavascript:alert(1)",
  " javascript:alert(1)",
  "java\tscript:alert(1)",
  "java\nscript:alert(1)",
  "java\rscript:alert(1)",
  "javascript\t:alert(1)",
  "\u0001 java\tscript:alert(1) \u0001",
  "vbscript:msgbox(1)",
  "data:text/html,<script>alert(1)</script>",
  "data:image/svg+xml,<svg onload=alert(1)>",
  "data:image/s\tvg+xml,<svg/>",
  "\u0001data:text/html,x",
  "http://example.com/a.png",
  "https://example.com/a.png",
  "//example.com/a.png",
  " //example.com/a.png",
  "\\\\example.com/a.png",
  "/\\example.com/a.png",
  "\\/example.com/a.png",
  "\u0001//example.com/a.png",
  "/\t/example.com/a.png",
  "file:///etc/passwd",
];

describe("型の URL の関門", () => {
  it("正しい値は通る", () => {
    for (const v of GOOD) expect(safeUrl(v), JSON.stringify(v)).toBe(true);
  });

  it("外のもの、動くものは、制御文字、空白、途中のタブと改行、大文字と小文字の混ざりがあっても通らない", () => {
    for (const v of BAD) expect(safeUrl(v), JSON.stringify(v)).toBe(false);
  });

  it("ブラウザの読み方を物差しにして: 通した値は、解くと同じオリジンの相対か、絵の data: か blob: になる", () => {
    const heads = ["", " ", "\u0001", "\u0000", "\u001f", "\t", "\n", "\u0001 \u0002"];
    const tails = ["", " ", "\u0001", "\n"];
    const schemes = ["javascript", "JavaScript", "JAVASCRIPT", "vbscript", "VBScript", "data", "http", "https", "file", "blob"];
    const splits = (s: string) => [s, ...[1, 4].filter((i) => i < s.length).flatMap((i) => ["\t", "\n", "\r"].map((c) => s.slice(0, i) + c + s.slice(i)))];
    const rests = [":alert(1)", ":text/html,x", ":image/svg+xml,x", "://example.com/a"];
    let checked = 0;
    for (const head of heads)
      for (const tail of tails)
        for (const scheme of schemes)
          for (const s of splits(scheme))
            for (const rest of rests) {
              const v = head + s + rest + tail;
              const url = new URL(v, BASE);
              const ok = url.origin === new URL(BASE).origin || (url.protocol === "data:" && /^image\/(?!svg)/i.test(url.pathname)) || url.protocol === "blob:";
              if (safeUrl(v)) expect(ok, JSON.stringify(v)).toBe(true);
              if (url.protocol === "javascript:" || url.protocol === "vbscript:") expect(unsafeUrl(v), JSON.stringify(v)).toBe(true);
              checked++;
            }
    // プロトコル相対 URL（// やバックスラッシュ混在）も同様に外部ホスト解決として拒否する
    for (const v of ["//example.com/a", "\\\\example.com/a", "/\\example.com/a", "\\/example.com/a", "\u0001/\t/example.com/a"]) {
      expect(new URL(v, BASE).host, JSON.stringify(v)).toBe("example.com");
      expect(safeUrl(v), JSON.stringify(v)).toBe(false);
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it("リンク（href、xlink:href）はページの中の # だけ。NBSP など、ブラウザが捨てない文字の後の # は通らない", () => {
    for (const v of ["#top", " #top", "\u0001#top", "\t#top\n"]) expect(pageLink(v), JSON.stringify(v)).toBe(true);
    for (const v of ["\u00a0#top", "other.html", "other.html#top", "\u0001javascript:alert(1)", "java\tscript:alert(1)", "", "//example.com/#x"]) expect(pageLink(v), JSON.stringify(v)).toBe(false);
  });

  it("data-attr-* で書く値: 動くもの（javascript:、vbscript:、絵でない data:）は、どの形でも書かない。素材の URL は書く", () => {
    for (const v of ["javascript:alert(1)", "\u0001javascript:alert(1)", " JavaScript:alert(1)", "java\tscript:alert(1)", "vb\nscript:x", "data:text/html,x", "\u0001data:image/svg+xml,x", "data:image/sv\rg+xml,x"]) expect(unsafeUrl(v), JSON.stringify(v)).toBe(true);
    for (const v of ["assets/images/a.png", "/assets/a.png", "http://localhost:5173/assets/a.png", "liminalia://game/assets/a.png", "blob:http://localhost/x", "data:image/png;base64,AAAA"]) expect(unsafeUrl(v), JSON.stringify(v)).toBe(false);
  });
});

/** CSS エスケープシーケンスをブラウザ仕様どおりにデコードする（16 進エスケープ直後の空白 1 文字も消費する）。サニタイズ結果の検証用ヘルパー。 */
const unescapeCss = (css: string) =>
  css.replace(/\\(?:([0-9a-fA-F]{1,6})(?:\r\n|[ \t\n\r\f])?|([^\n\r\f]))/g, (_w, hex: string | undefined, ch: string | undefined) => {
    if (hex === undefined) return ch!;
    const n = Number.parseInt(hex, 16);
    return n === 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff) ? "\ufffd" : String.fromCodePoint(n);
  });

describe("見た目の掃除（safeCss）", () => {
  /** 過去のサニタイズ処理で外部ドメイン（e.example）参照が残存し得た攻撃パターン一覧。 */
  const LOADS = [
    '@im@import x;port "https://e.example/a.css";',
    "@im@import x;port url(https://e.example/a.css);",
    "@i@im@import x;port y;mport 'https://e.example/a.css';",
    "@\\69mport 'https://e.example/a.css';",
    "@IMPORT 'https://e.example/a.css';",
    "a{background:\\75rl(https://e.example/x.png)}",
    "a{background:\\75 rl(https://e.example/x.png)}",
    "a{background:\\55\\52\\4c(https://e.example/x.png)}",
    "a{background:u\\rl(https://e.example/x.png)}",
    'a{background:image-set("https://e.example/x.png" 1x)}',
    "a{background:image-set('https://e.example/x.png' 1x, 'b.png' 2x)}",
    'a{background:-webkit-image-set("https://e.example/x.png" 1x)}',
    'a{background:image("https://e.example/x.png")}',
    'a{background:IMAGE-SET("//e.example/x.png" 1x)}',
    'a{background:image\\2dset("https://e.example/x.png" 1x)}',
    'a{background:image-set(url(https://e.example/x.png) 1x)}',
    "a{background:url(\\2f\\2f e.example/x.png)}",
    'a{background:url("https\\3a //e.example/x.png")}',
    'a{background:url("\\68ttps://e.example/x.png")}',
    'a{background:url("https://e.example/x\'y.png")}',
    'a{background:url("https://e.example/a).png")}',
    "a{background:url('https://e.example/a\"b.png')}",
    "a{background:uexpression(rl(https://e.example/x.png))}",
    "a{background:u-moz-bindingrl(https://e.example/x.png)}",
    '@im-moz-bindingport "https://e.example/a.css";',
    "a{background:url(  https://e.example/x.png  )}",
    'a{background:url(\n"https://e.example/x.png"\n)}',
  ];

  /** サニタイズ後の CSS エスケープを展開し、外部ドメイン（e.example）を読み込む構文が残っていないかを判定する（関数名の先頭が別文字と連結した uexpression( などは関数として解釈されない）。 */
  const loads = (css: string) => /(?<![\w-])(?:url|(?:-webkit-)?image-set|image|src)\([^;}]*e\.example|@import[^;]*e\.example/i.test(unescapeCss(css));

  it("外を読む書き方は、どの形でも残らない（掃除の結果のエスケープを解いても、外を読む形が無い）", () => {
    expect(loads('@import "https://e.example/a.css";') && loads("a{background:url(https://e.example/x.png)}") && loads('a{background:image-set("https://e.example/x.png" 1x)}')).toBe(true);
    for (const css of LOADS) expect(loads(safeCss(css)), JSON.stringify(css)).toBe(false);
  });

  it("image-set() の中で var()、env()、attr() を使ったもの（中の URL を前もって確かめられない）は外す", () => {
    for (const css of ['a{--u:"https://e.example/x.png";background:image-set(var(--u) 1x)}', "a{background:-webkit-image-set(env(x) 1x)}", "a{background:image-set(attr(data-u) 1x)}", "a{background:image-set(\\76 ar(--u) 1x)}"])
      expect(safeCss(css), JSON.stringify(css)).not.toMatch(/image-set\(/i);
  });

  it("正しい書き方は変えない（エスケープ、相対の url()、絵の data:、相対の image-set）", () => {
    const KEEP = [
      'q::before{content:"\\201C"}',
      ".a\\:hover{color:red}",
      ".\\31 0{color:red}",
      'a{font-family:"\\30d2\\30e9\\30ae\\30ce"}',
      "a{background:url(assets/images/a.png)}",
      'a{background:url("assets/images/a b.png")}',
      "a{background:url( './a.png' )}",
      "a{background:url(data:image/png;base64,AAAA)}",
      'a{background:image-set("assets/a.png" 1x, "assets/a@2x.png" 2x)}',
      'a{background:image-set("a.avif" type("image/avif"), "a.png" type("image/png"))}',
      "a{clip-path:url(#m)}",
      'a::after{content:"@import url(x)"}',
      "a{color:red}/* url(https://e.example/x.png) */",
      "a{--url:1px;width:calc(var(--url) * 2)}",
    ];
    for (const css of KEEP) expect(safeCss(css), JSON.stringify(css)).toBe(css);
  });
});

describe("data-attr-* で書く値", () => {
  const BASE_URL = "http://localhost:5173/game/index.html";
  it("style は見た目の掃除を通す", () => {
    expect(unescapeCss(attrValue("style", "background:\\75rl(https://e.example/x.png)", BASE_URL) ?? "")).not.toContain("e.example");
    expect(attrValue("style", "background:url(https://e.example/x.png)", BASE_URL)).toBe("background:none");
    expect(attrValue("STYLE", 'background:image-set("https://e.example/x.png" 1x)', BASE_URL)).toBe("background:none");
    expect(attrValue("style", "color:red", BASE_URL)).toBe("color:red");
  });

  it("URL の属性は、相対、同じオリジン、絵の data:、blob: だけ。外のオリジンは書かない", () => {
    for (const v of ["https://e.example/x.png", "http://localhost:5174/assets/a.png", "//e.example/x.png", "https://localhost:5173/assets/a.png", "javascript:alert(1)", "data:text/html,x", "liminalia://game/assets/a.png"])
      expect(attrValue("src", v, BASE_URL), JSON.stringify(v)).toBe(null);
    for (const v of ["assets/images/a.png", "packs/p/assets/images/a.png", "/__liminalia/studio/api/agents/draft-image?id=1&path=image%2Fa.png", "http://localhost:5173/game/assets/a.png?studioImage=2", "data:image/jpeg;base64,AAAA", "blob:http://localhost:5173/0b6f"])
      expect(attrValue("src", v, BASE_URL), JSON.stringify(v)).toBe(v);
    // デスクトップ版（liminalia://game）およびモバイルアプリ版（https://appassets.androidplatform.net / app://）における同一オリジン絶対 URL
    expect(attrValue("src", "liminalia://game/assets/a.png", "liminalia://game/index.html")).toBe("liminalia://game/assets/a.png");
    expect(attrValue("src", "liminalia://other/assets/a.png", "liminalia://game/index.html")).toBe(null);
    expect(attrValue("src", "https://appassets.androidplatform.net/assets/a.png", "https://appassets.androidplatform.net/index.html")).toBe("https://appassets.androidplatform.net/assets/a.png");
    expect(attrValue("src", "app://game/assets/a.png", "app://game/index.html")).toBe("app://game/assets/a.png");
    expect(attrValue("srcset", "assets/a.png 1x, https://e.example/a.png 2x", BASE_URL)).toBe(null);
    expect(attrValue("srcset", "assets/a.png 1x, assets/a@2x.png 2x", BASE_URL)).toBe("assets/a.png 1x, assets/a@2x.png 2x");
  });
});

describe("標準の画面の型の見た目", () => {
  it("<style> と style 属性は、安全にしても直す前と同じ（外す url() が無い）", () => {
    for (const [name, html] of Object.entries(STANDARD_TEMPLATES)) {
      const css = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g), ...html.matchAll(/\sstyle="([^"]*)"/g)].map((m) => m[1]!);
      for (const c of css) expect(safeCss(c), name).toBe(c);
    }
  });
});

describe("lim check の写し（@liminalia/lang）と、遊ぶ側の判定がそろう", () => {
  const rules = screenTemplateRules();
  const FILE = "ui/screens/confirm/confirm.html";
  /** 文字列を HTML 属性値向けにエスケープする（制御文字や記号を数値文字参照に変換）。 */
  const attr = (v: string) => v.replace(/[\u0000-\u001f"&<>]/g, (c) => `&#${c.charCodeAt(0)};`);
  const warned = (tag: string) => {
    const html = `<template data-part="screen" data-version="2">
<div class="lm-dialog-backdrop"><div class="lm-dialog" role="alertdialog"><p class="lm-dialog-message" data-field="message"></p>${tag}<div class="lm-dialog-buttons"><button class="lm-button" data-role="cancel" data-field="no"></button><button class="lm-button lm-primary" data-role="ok" data-field="yes" data-autofocus></button></div></div></div>
</template>`;
    return checkScreenTemplates({ templates: { confirm: FILE }, rules, read: (f) => (f === FILE ? html : null) }).some((d) => d.code === "template-unsafe");
  };

  it("見た目（<style> と style 属性）: lim check が知らせるのは、遊ぶ側の掃除が変えるときだけ", () => {
    const CSS = ['@im@import x;port "https://e.example/a.css";', "a{background:\\75rl(https://e.example/x.png)}", 'a{background:image-set("https://e.example/x.png" 1x)}', 'a{background:url("https://e.example/a).png")}', "a{background:url(\\2f\\2f e.example/x.png)}", 'q::before{content:"\\201C"}', ".\\31 0{color:red}", "a{background:url(assets/a.png)}", 'a{background:image-set("assets/a.png" 1x)}'];
    for (const css of CSS) {
      expect(warned(`<style>${css}</style>`), `<style> ${JSON.stringify(css)}`).toBe(safeCss(css) !== css);
      const inline = css.replace(/^[^{]*\{|\}$/g, "");
      if (!inline.startsWith("@")) expect(warned(`<p style="${attr(inline)}">x</p>`), `style ${JSON.stringify(inline)}`).toBe(safeCss(inline) !== inline);
    }
  });

  it("src の値", () => {
    for (const v of [...GOOD.filter((g) => g !== ""), ...BAD]) expect(warned(`<img src="${attr(v)}">`), JSON.stringify(v)).toBe(!safeUrl(v));
  });

  it("href と xlink:href は、どの要素でも # だけ（名前つきの文字参照も解く）", () => {
    for (const v of ["#top", "\u0001#top", "other.html", "\u0001javascript:alert(1)", "java\tscript:alert(1)", "https://example.com/"]) {
      expect(warned(`<map name="m"><area href="${attr(v)}"></map>`), `area ${JSON.stringify(v)}`).toBe(!pageLink(v));
      expect(warned(`<svg><a xlink:href="${attr(v)}"><text>x</text></a></svg>`), `svg a ${JSON.stringify(v)}`).toBe(!pageLink(v));
      expect(warned(`<a href="${attr(v)}">x</a>`), `a ${JSON.stringify(v)}`).toBe(!pageLink(v));
    }
    expect(warned(`<area href="java&Tab;script&colon;alert(1)">`)).toBe(true);
    expect(warned(`<img src="java&NewLine;script&colon;alert(1)">`)).toBe(true);
    expect(warned(`<img src="&sol;&bsol;example.com/a.png">`)).toBe(true);
    expect(warned(`<area href="&num;top">`)).toBe(false);
    // HTML の名前付き文字参照は大文字・小文字を区別する（&NUM; は # にデコードされない）
    expect(warned(`<area href="&NUM;top">`)).toBe(true);
  });
});
