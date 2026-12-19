import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { STANDARD_TEMPLATES } from "@liminalia/screens";
import { browsers, e2e, openPlayer, startProject, type TestProject } from "./harness.ts";

/**
 * 画面 HTML テンプレートのパース・属性バインディング・サニタイズ処理（src/system/template.ts）を実ブラウザの DOM 環境で検証する。
 * 一覧と行パーツの展開、単一パーツのみの部分差し替え、状態データ属性の付与、旧バージョン互換パーツ、および XSS / DOM Clobbering / パストラバーサル防御を確認する。
 */

const SCENARIO = `@window show
はじめ。
`;

/** 標準の画面テンプレート（画面全体パーツと 1 行パーツのペア）。 */
const STANDARD = `<template data-part="screen" data-version="2">
<section class="lm-x">
  <h2 class="lm-x-title" data-text="confirm.yes"></h2>
  <ol class="lm-x-list" data-list="rows" data-item="row"></ol>
  <button class="lm-x-close" data-role="close">x</button>
</section>
</template>
<template data-part="row" data-version="3">
<li class="lm-x-row"><span class="lm-x-name" data-field="name"></span><button class="lm-x-pick" data-role="pick" data-field="label"></button></li>
</template>`;

/** 行パーツ（row）のみをコピーして改変したテンプレート（外部 URL や javascript: リンクのサニタイズ検証を含む）。 */
const ROW_ONLY = `<style>.my-row { color: rgb(1, 2, 3); }</style>
<template data-part="row" data-version="2">
<li class="lm-x-row my-row"><style>.my-row b { background: url(http://example.com/b.png); }</style><b data-field="name"></b> <a href="javascript:alert(1)" data-role="pick">選ぶ</a><a class="away" href="other.html">外</a><a class="here" href="#top">上</a></li>
</template>`;

const run = (p: Page, code: string) => p.evaluate(`(async () => { const t = await import("/src/system/template.ts"); ${code} })()`);

describe.skipIf(!e2e)("画面の型の読み方と印（ブラウザ）", { timeout: 180_000 }, () => {
  let project: TestProject;
  let list: { name: string; browser: Browser }[];
  beforeAll(async () => {
    project = await startProject({ scenario: { a: SCENARIO }, config: { entry: "a" } });
    list = await browsers();
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
  });

  it("一覧は一行の部品を並べ、印に値と働きと状態を付ける", async () => {
    for (const { name, browser } of list) {
      const p = await openPlayer(browser, project.url, "a");
      const out = await run(
        p,
        `const picked = [];
        const reg = new t.ScreenTemplates({ x: ${JSON.stringify(STANDARD)} });
        const v = reg.render("x", "screen", {
          roles: { close: () => picked.push("close") },
          lists: { rows: [
            { fields: { name: "一", label: "A" }, roles: { pick: () => picked.push("一") }, state: { read: true } },
            { fields: { name: "二", label: "B" }, roles: { pick: () => picked.push("二") }, state: { disabled: true, current: "page" } },
          ] },
        });
        document.body.append(v.el);
        const rows = [...v.el.querySelectorAll(".lm-x-row")];
        rows[0].querySelector("button").click();
        v.el.querySelector(".lm-x-close").click();
        const shape = {
          title: v.el.querySelector(".lm-x-title").textContent,
          rows: rows.map((r) => [r.querySelector(".lm-x-name").textContent, r.querySelector("button").textContent, r.hasAttribute("data-lm-read"), r.hasAttribute("data-lm-disabled"), r.getAttribute("data-lm-current")]),
          types: [...v.el.querySelectorAll("button")].map((b) => b.type),
          picked,
          stale: t.staleParts(t.parseTemplate(${JSON.stringify(STANDARD)}), t.parseTemplate(${JSON.stringify(STANDARD)})),
        };
        v.el.remove();
        return shape;`,
      );
      expect(out, name).toEqual({
        title: "はい",
        rows: [
          ["一", "A", true, false, null],
          ["二", "B", false, true, "page"],
        ],
        types: ["button", "button", "button"],
        picked: ["一", "close"],
        stale: [],
      });
      await p.close();
    }
  });

  it("部品一つだけを差し替えた型は残りを標準のまま使い、古い版を知らせ、安全にする", async () => {
    for (const { name, browser } of list) {
      const p = await openPlayer(browser, project.url, "a");
      const out = await run(
        p,
        `const picked = [];
        const reg = new t.ScreenTemplates({ x: ${JSON.stringify(STANDARD)} });
        reg.setAuthor({ x: ${JSON.stringify(ROW_ONLY)} });
        const v = reg.render("x", "screen", { lists: { rows: [{ fields: { name: "一" }, roles: { pick: () => picked.push("一") } }] } });
        document.body.append(v.el);
        const row = v.el.querySelector(".lm-x-row");
        const link = row.querySelector("a[data-role]");
        link.click();
        const shape = {
          screen: !!v.el.querySelector(".lm-x-close"),
          row: row.className,
          name: row.querySelector("b").textContent,
          href: [link.hasAttribute("href"), row.querySelector(".away").hasAttribute("href"), row.querySelector(".here").getAttribute("href")],
          innerStyle: row.querySelector("style").textContent,
          color: getComputedStyle(row).color,
          picked,
          stale: t.staleParts(t.parseTemplate(${JSON.stringify(STANDARD)}), t.parseTemplate(${JSON.stringify(ROW_ONLY)})),
          css: t.safeCss("a { background: url('https://example.com/a.png'); } @import url(x.css); b { background: url(assets/images/b.png); }"),
        };
        v.el.remove();
        return shape;`,
      );
      expect(out, name).toEqual({
        screen: true,
        row: "lm-x-row my-row",
        name: "一",
        href: [false, false, "#top"],
        innerStyle: ".my-row b { background: none; }",
        color: "rgb(1, 2, 3)",
        picked: ["一"],
        stale: [{ part: "row", from: 2, now: 3 }],
        css: "a { background: none; }  b { background: url(assets/images/b.png); }",
      });
      await p.close();
    }
  });

  it("data-if、data-attr-*、data-sound、包まない一覧、使えない働き、押せない働き、一覧の作り直し（フォーカスを同じ番目に残す）", async () => {
    const shapes = `<template data-part="screen" data-version="1">
<div class="lm-y" data-attr-data-kind="kind">
  <p class="lm-y-note" data-if="note" data-field="note"></p>
  <p class="lm-y-gone" data-if="none">x</p>
  <img class="lm-y-img" data-attr-src="image" data-attr-alt="label" data-attr-onclick="label">
  <a class="lm-y-link" data-attr-href="bad">a</a>
  <button class="lm-y-off" data-role="off">off</button>
  <button class="lm-y-lock" data-role="lock">lock</button>
  <button class="lm-y-quiet" data-role="close" data-sound="none">q</button>
  <template data-list="rows" data-item="row"></template>
</div>
</template>
<template data-part="row" data-version="1">
<button class="lm-y-row" data-role="pick" data-field="label"></button>
</template>
<template data-part="wide" data-version="1">
<button class="lm-y-row lm-y-wide" data-role="pick" data-field="label"></button>
</template>`;
    for (const { name, browser } of list) {
      const p = await openPlayer(browser, project.url, "a");
      const out = await run(
        p,
        `const picked = [];
        const reg = new t.ScreenTemplates({ y: ${JSON.stringify(shapes)} });
        const row = (label, part) => ({ ...(part ? { part } : {}), fields: { label }, roles: { pick: () => picked.push(label) } });
        const v = reg.render("y", "screen", {
          fields: { kind: "bad", note: "メモ", image: "assets/images/a.png", label: "絵", bad: "javascript:alert(1)" },
          roles: { off: null, lock: () => picked.push("lock"), close: () => picked.push("close") },
          disabled: { lock: true },
          lists: { rows: [row("一"), row("二", "wide"), row("三")] },
        });
        document.body.append(v.el);
        v.el.querySelector(".lm-y-lock").click();
        const before = [...v.el.children].map((e) => e.className || e.localName);
        v.items("rows")[1].focus();
        v.list("rows", [row("甲"), row("乙")]);
        const img = v.el.querySelector(".lm-y-img");
        const shape = {
          before,
          after: [...v.el.children].map((e) => e.textContent),
          kind: v.el.getAttribute("data-kind"),
          img: [img.getAttribute("src"), img.getAttribute("alt"), img.hasAttribute("onclick")],
          href: v.el.querySelector(".lm-y-link").hasAttribute("href"),
          lock: [v.el.querySelector(".lm-y-lock").disabled, v.el.querySelector(".lm-y-lock").hasAttribute("data-lm-disabled")],
          focused: document.activeElement.textContent,
          picked,
        };
        v.el.remove();
        return shape;`,
      );
      expect(out, name).toEqual({
        // data-if が false と評価される要素や無効アクション（off）は除去され、ラッパーなしリストは親要素直下に展開される
        before: ["lm-y-note", "lm-y-img", "lm-y-link", "lm-y-lock", "lm-y-quiet", "lm-y-row", "lm-y-row lm-y-wide", "lm-y-row"],
        after: ["メモ", "", "a", "lock", "q", "甲", "乙"],
        kind: "bad",
        img: ["assets/images/a.png", "絵", false],
        href: false,
        lock: [true, true],
        focused: "乙",
        picked: [],
      });
      await p.close();
    }
  });

  it("値だけを書き直す（update）: 渡した名前の data-field と data-attr-* だけを替え、一覧の一行の中と data-if で外した要素はそのまま", async () => {
    const shape = `<template data-part="screen" data-version="1">
<div class="lm-z">
  <span class="lm-z-count" data-field="count"></span>
  <span class="lm-z-name" data-field="name" data-attr-title="name"></span>
  <p class="lm-z-gone" data-if="none" data-field="count"></p>
  <ul data-list="rows" data-item="row"></ul>
</div>
</template>
<template data-part="row" data-version="1">
<li class="lm-z-row" data-field="count"></li>
</template>`;
    for (const { name, browser } of list) {
      const p = await openPlayer(browser, project.url, "a");
      const out = await run(
        p,
        `const reg = new t.ScreenTemplates({ z: ${JSON.stringify(shape)} });
        const v = reg.render("z", "screen", { fields: { count: "", name: "甲" }, lists: { rows: [{ fields: { count: "行" } }] } });
        v.update({ count: "3 件" });
        const read = () => [v.el.querySelector(".lm-z-count").textContent, v.el.querySelector(".lm-z-name").textContent, v.el.querySelector(".lm-z-name").getAttribute("title"), v.el.querySelector(".lm-z-row").textContent, v.el.querySelectorAll(".lm-z-gone").length];
        const first = read();
        v.update({ name: "" });
        return [first, read()];`,
      );
      expect(out, name).toEqual([
        ["3 件", "甲", "甲", "行", 0],
        ["3 件", "", null, "行", 0],
      ]);
      await p.close();
    }
  });

  it("URL の関門: 制御文字、途中のタブと改行、大文字と小文字の混ざりでも javascript: を残さない。リンクはどの要素でも # だけ", async () => {
    // HTML 文字参照をブラウザがデコードした後にサニタイザへ渡るようテンプレート文字列に直接記述し、javascript: スキームが完全に除去されることを検証する
    const links = [
      ["area", '<map name="m"><area class="u" shape="rect" coords="0,0,10,10" href="&#1;javascript:document.documentElement.dataset.m3=1"></map>'],
      ["area-tab", '<map name="m2"><area class="u" href="java&#9;script:document.documentElement.dataset.m3=1"></map>'],
      ["area-named", '<map name="m3"><area class="u" href="java&Tab;script&colon;document.documentElement.dataset.m3=1"></map>'],
      ["area-space", '<map name="m4"><area class="u" href=" JaVaScRiPt:document.documentElement.dataset.m3=1"></map>'],
      ["svg-a", '<svg><a class="u" xlink:href="&#1;javascript:document.documentElement.dataset.m3=1"><text>x</text></a></svg>'],
      ["svg-a-href", '<svg><a class="u" href="&#10;javascript:document.documentElement.dataset.m3=1"><text>x</text></a></svg>'],
      ["svg-a-page", '<svg><a class="u" href="other.html"><text>x</text></a></svg>'],
      ["a-nl", '<a class="u" href="java&#13;script:document.documentElement.dataset.m3=1">x</a>'],
      ["a-nbsp", '<a class="u" href="&nbsp;#top">x</a>'],
      ["img-ctrl", '<img class="u" src="&#1;//example.com/a.png">'],
      ["img-bsol", '<img class="u" src="/\\example.com/a.png">'],
      ["img-data-svg", '<img class="u" src="data:image/sv&#9;g+xml,%3Csvg/%3E">'],
    ];
    const kept = [
      ["area-page", '<map name="k"><area class="u" href="&#1;#top"></map>'],
      ["svg-a-page", '<svg><a class="u" xlink:href="#top"><text>x</text></a></svg>'],
      ["img-rel", '<img class="u" src="assets/images/a.png">'],
      ["img-data", '<img class="u" src="data:image/png;base64,AAAA">'],
      ["img-blob", '<img class="u" src="blob:http://localhost/x">'],
    ];
    const part = (body: string) => `<template data-part="screen" data-version="1"><div class="lm-u">${body}</div></template>`;
    const attrs = `<template data-part="screen" data-version="1"><div class="lm-v">
<a class="h1" data-attr-href="bad1">a</a><a class="h2" data-attr-href="bad2">a</a><a class="h3" data-attr-href="page">a</a><a class="h4" data-attr-href="away">a</a>
<img class="s1" data-attr-src="bad3"><img class="s2" data-attr-src="bad4"><img class="s3" data-attr-src="asset"><img class="s4" data-attr-src="abs">
</div></template>`;
    for (const { name, browser } of list) {
      const p = await openPlayer(browser, project.url, "a");
      const out = (await run(
        p,
        `const one = (html) => {
          const v = t.renderPart(t.parseTemplate(html), "screen");
          const el = v.el.querySelector(".u");
          return el ? (el.getAttribute("href") ?? el.getAttribute("xlink:href") ?? el.getAttribute("src")) : "(none)";
        };
        const links = Object.fromEntries(${JSON.stringify(links.map(([k, b]) => [k, part(b!)]))}.map(([k, h]) => [k, one(h)]));
        const kept = Object.fromEntries(${JSON.stringify(kept.map(([k, b]) => [k, part(b!)]))}.map(([k, h]) => [k, one(h)]));
        // 残った値は、ページの読み方でも javascript: にならない
        const protocols = Object.values(kept).filter((u) => typeof u === "string").map((u) => new URL(u, location.href).protocol);
        const v = t.renderPart(t.parseTemplate(${JSON.stringify(attrs)}), "screen", { fields: {
          bad1: "\\u0001javascript:document.documentElement.dataset.m3=1", bad2: "java\\tscript:x", page: "#top", away: "https://example.com/",
          bad3: "\\u0001 JavaScript:x", bad4: "data:image/sv\\ng+xml,x", asset: "assets/images/a.png", abs: location.origin + "/assets/a.png",
        } });
        const at = (c, a) => v.el.querySelector("." + c).getAttribute(a);
        // 押しても動かない（残っていれば動く形）
        document.body.append(v.el);
        for (const a of v.el.querySelectorAll("a")) a.click();
        v.el.remove();
        return { links, kept, protocols, attrs: [at("h1", "href"), at("h2", "href"), at("h3", "href"), at("h4", "href"), at("s1", "src"), at("s2", "src"), at("s3", "src"), at("s4", "src") === location.origin + "/assets/a.png"], ran: document.documentElement.dataset.m3 ?? null };`,
      )) as Record<string, unknown>;
      expect(out, name).toEqual({
        links: Object.fromEntries(links.map(([k]) => [k, null])),
        kept: { "area-page": "\u0001#top", "svg-a-page": "#top", "img-rel": "assets/images/a.png", "img-data": "data:image/png;base64,AAAA", "img-blob": "blob:http://localhost/x" },
        protocols: ["http:", "http:", "http:", "data:", "blob:"],
        attrs: [null, null, "#top", null, null, null, "assets/images/a.png", true],
        ran: null,
      });
      await p.close();
    }
  });

  it("form の欄の name で要素のプロパティを上書きしても（DOM clobbering）、on* の属性を外し、値を書ける", async () => {
    const mark = (k: string) => `document.documentElement.dataset.clob${k}=1`;
    // form 内の同名 input が複数（form.attributes が RadioNodeList 化）、単一（HTMLInputElement 化）、およびサニタイズ・バインド処理が参照する DOM プロパティ群を上書きするケース、
    // さらに form 属性で外部から関連付けられる input を網羅して DOM Clobbering 耐性を検証する
    const screen = `<template data-part="screen" data-version="1"><div class="lm-c">
<form class="f2" onclick="${mark("A")}" onanimationstart="${mark("B")}" style="animation: lm-clob 1ms"><input name="attributes"><input name="attributes"></form>
<form class="f1" onclick="${mark("C")}"><input name="attributes"></form>
<form class="fm" onclick="${mark("D")}" data-attr-aria-label="label"><input name="attributes"><input name="attributes"><input name="getAttributeNames"><input name="getAttribute"><input name="removeAttribute"><input name="setAttribute"><input name="remove"><input name="localName"><input name="textContent"></form>
<form id="lm-clob-owner" class="fo" onclick="${mark("E")}"></form><input form="lm-clob-owner" name="attributes"><input form="lm-clob-owner" name="attributes">
<form class="fv" data-field="name"><input name="textContent"></form>
</div></template>`;
    for (const { name, browser } of list) {
      const p = await openPlayer(browser, project.url, "a");
      const out = await run(
        p,
        `const names = (el) => Element.prototype.getAttributeNames.call(el).sort();
        const v = t.renderPart(t.parseTemplate(${JSON.stringify(screen)}), "screen", { fields: { label: "ラベル", name: "名前" } });
        document.body.append(v.el);
        const forms = Object.fromEntries([...v.el.querySelectorAll("form")].map((f) => [Element.prototype.getAttribute.call(f, "class"), names(f)]));
        for (const f of v.el.querySelectorAll("form")) HTMLElement.prototype.click.call(f);
        await new Promise((r) => setTimeout(r, 50));
        const label = Element.prototype.getAttribute.call(v.el.querySelector(".fm"), "aria-label");
        const text = Object.getOwnPropertyDescriptor(Node.prototype, "textContent").get.call(v.el.querySelector(".fv"));
        v.el.remove();
        const ran = Object.keys(document.documentElement.dataset).filter((k) => k.startsWith("clob"));
        return { forms, label, text, ran };`,
      );
      expect(out, name).toEqual({
        forms: {
          f2: ["class", "style"],
          f1: ["class"],
          fm: ["aria-label", "class", "data-attr-aria-label"],
          fo: ["class", "id"],
          fv: ["class", "data-field"],
        },
        label: "ラベル",
        text: "名前",
        ran: [],
      });
      await p.close();
    }
  });

  it("ping は、相対の URL でも外す（型に書いたものも、data-attr-ping で書くものも。押すと同じオリジンへ POST が出るため）", async () => {
    const screen = `<template data-part="screen" data-version="1"><div class="lm-p">
<a class="s" href="#x" ping="log">x</a><a class="m" href="#x" PING="/log other">x</a><a class="d" href="#y" data-attr-ping="where">y</a>
</div></template>`;
    for (const { name, browser } of list) {
      const p = await openPlayer(browser, project.url, "a");
      const out = await run(
        p,
        `const v = t.renderPart(t.parseTemplate(${JSON.stringify(screen)}), "screen", { fields: { where: "log" } });
        return Object.fromEntries([...v.el.querySelectorAll("a")].map((a) => [a.className, a.getAttributeNames().sort()]));`,
      );
      expect(out, name).toEqual({ s: ["class", "href"], m: ["class", "href"], d: ["class", "data-attr-ping", "href"] });
      await p.close();
    }
  });

  it("選択肢の型のいちばん外の要素を form にして、欄の id で attributes を上書きしても、層に写すのは掃除した属性だけ", async () => {
    // 選択肢テンプレートの最外殻を <form> にして子要素の id="attributes" でプロパティを汚染しても、コンテナへコピーされるのはサニタイズ済み属性のみであることを確認する
    const choice = `<template data-part="screen" data-version="1">
<form class="choices my-choices" data-kind="k" onclick="void 0" style="color: rgb(1, 2, 3); background: url(http://example.com/x.png)">
<input hidden id="attributes" name="data-clob" value="1"><input hidden id="attributes" name="onpointerdown" value="void 0">
<template data-list="options" data-item="option"></template>
</form>
</template>`;
    for (const { name, browser } of list) {
      const p = await openPlayer(browser, project.url, "a");
      const out = await run(
        p,
        `const c = await import("/src/system/choice-view.ts");
        const reg = new t.ScreenTemplates({ choice: ${JSON.stringify(STANDARD_TEMPLATES.choice)} });
        reg.setAuthor({ choice: ${JSON.stringify(choice)} });
        const layer = document.createElement("div");
        layer.className = "choices";
        document.body.append(layer);
        const view = c.showChoices(reg, layer, { options: ["一", "二"], read: [false, false], locked: () => false, time: 0, asset: (_k, path) => path, choose: () => {} });
        const shown = { names: layer.getAttributeNames().sort(), kind: layer.getAttribute("data-kind"), mine: layer.classList.contains("my-choices"), style: layer.getAttribute("style"), buttons: view.buttons.length };
        view.remove();
        const after = layer.getAttributeNames().sort();
        layer.remove();
        return { shown, after };`,
      );
      expect(out, name).toEqual({
        shown: { names: ["class", "data-kind", "style"], kind: "k", mine: true, style: expect.not.stringContaining("example.com"), buttons: 2 },
        after: ["class"],
      });
      expect((out as { shown: { style: string } }).shown.style, name).toContain("rgb(1, 2, 3)");
      await p.close();
    }
  });

  it("<form> は残すが、送信してもページを移らない（送信のボタン、欄で Enter、requestSubmit。欄の name で addEventListener を上書きしても）", async () => {
    const screen = `<template data-part="screen" data-version="1"><form class="lm-f" method="get"><input name="q" value="x"><input name="addEventListener"><button class="go">送る</button></form></template>
<template data-part="row" data-version="1"><div><form class="lm-g"><input name="r" value="y"><button class="go2">送る</button></form></div></template>`;
    for (const { name, browser } of list) {
      const p = await openPlayer(browser, project.url, "a");
      const before = p.url();
      const out = await run(
        p,
        `const tpl = t.parseTemplate(${JSON.stringify(screen)});
        const v = t.renderPart(tpl, "screen", {});
        const row = t.renderPart(tpl, "row", {});
        document.body.append(v.el, row.el);
        let seen = 0;
        EventTarget.prototype.addEventListener.call(v.el, "submit", () => seen++);
        HTMLElement.prototype.click.call(v.el.querySelector(".go"));
        HTMLFormElement.prototype.requestSubmit.call(v.el);
        HTMLElement.prototype.click.call(row.el.querySelector(".go2"));
        await new Promise((r) => setTimeout(r, 300));
        const left = Element.prototype.getAttribute.call(v.el, "method");
        v.el.remove();
        row.el.remove();
        return { seen, left };`,
      );
      await p.waitForTimeout(300);
      expect(out, name).toEqual({ seen: 2, left: "get" });
      expect(p.url(), name).toBe(before);
      await p.close();
    }
  });

  it("標準の画面の型は、安全にしても要素も属性も一つも外れない（直す前と同じ）", async () => {
    for (const { name, browser } of list) {
      const p = await openPlayer(browser, project.url, "a");
      const out = await run(
        p,
        `const count = (node) => {
          let n = 0;
          for (const el of node.querySelectorAll("*")) {
            n += 1 + el.attributes.length;
            if (el instanceof HTMLTemplateElement) n += count(el.content);
          }
          return n;
        };
        const out = {};
        for (const [screen, html] of Object.entries(${JSON.stringify(STANDARD_TEMPLATES)})) {
          const raw = document.createElement("template");
          raw.innerHTML = html;
          const before = [...raw.content.children].filter((e) => e instanceof HTMLTemplateElement && e.dataset.part).map((e) => count(e.content));
          const after = [...t.parseTemplate(html).parts.values()].map((e) => count(e.content));
          out[screen] = before.length > 0 && before.join() === after.join();
        }
        return out;`,
      );
      expect(out, name).toEqual(Object.fromEntries(Object.keys(STANDARD_TEMPLATES).map((k) => [k, true])));
      await p.close();
    }
  });
});

describe.skipIf(!e2e)("制限付きで開いた作品のゲームのページ（ブラウザ）", { timeout: 180_000 }, () => {
  let project: TestProject;
  let restricted: TestProject;
  let outside: string;
  let list: { name: string; browser: Browser }[];
  const prepare = (dir: string) => {
    mkdirSync(join(dir, "lang", ".dot"), { recursive: true });
    writeFileSync(join(dir, "lang", ".dot", "secret"), "DOT-SECRET");
    // プロジェクト直下および assets 配下にプロジェクト外ディレクトリへのシンボリックリンクを作成し、/@fs/ 経由でも読み取れないことを検証する
    symlinkSync(outside, join(dir, "linked"));
    mkdirSync(join(dir, "assets", "images"), { recursive: true });
    symlinkSync(outside, join(dir, "assets", "images", "linked"));
  };
  beforeAll(async () => {
    outside = mkdtempSync(join(tmpdir(), "liminalia-outside-"));
    writeFileSync(join(outside, "secret.json"), JSON.stringify({ secret: "OUTSIDE-SECRET" }));
    // プロジェクト外を指す paths.lang 設定が拒否されることの検証
    const config = { entry: "a", paths: { lang: outside } };
    project = await startProject({ scenario: { a: SCENARIO }, config, before: prepare });
    const before = process.env.LIMINALIA_RESTRICTED;
    process.env.LIMINALIA_RESTRICTED = "1";
    try {
      restricted = await startProject({ scenario: { a: SCENARIO }, config, before: prepare });
    } finally {
      if (before === undefined) delete process.env.LIMINALIA_RESTRICTED;
      else process.env.LIMINALIA_RESTRICTED = before;
    }
    list = await browsers();
  });
  afterAll(async () => {
    for (const b of list ?? []) await b.browser.close();
    await project?.close();
    await restricted?.close();
    rmSync(outside, { recursive: true, force: true });
  });

  /** ページ上から各パスを fetch した結果（拒否時は HTML フォールバックとなるため null 扱い）とイベント属性スクリプトの発火有無を取得する。 */
  const probe = (p: Page) =>
    p.evaluate(`(async () => {
      const read = async (u) => { const r = await fetch(u); const t = await r.text(); return r.ok && !t.includes("<html") ? t : null; };
      const b = document.createElement("div");
      b.innerHTML = '<button onclick="document.documentElement.dataset.attrRan = 1">x</button>';
      document.body.append(b);
      b.querySelector("button").click();
      b.remove();
      return {
        csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content") ?? null,
        attr: document.documentElement.dataset.attrRan ?? null,
        outside: await read("/project/lang/secret.json"),
        dot: await read("/project/lang/.dot/secret"),
        dotEncoded: await read("/project/lang/%2Edot/secret"),
      };
    })()`);

  it("制限付きでは、属性のスクリプトを CSP で止め、作品の外の paths.lang と . で始まる区切りを配らない", async () => {
    for (const { name, browser } of list) {
      const p = await openPlayer(browser, restricted.url, "a");
      expect(await probe(p), name).toEqual({ csp: "script-src-attr 'none'", attr: null, outside: null, dot: null, dotEncoded: null });
      // 制限モード（restricted）では Vite の /@fs/ 経由でもシンボリックリンク先を含むプロジェクト外ファイルを一切読み取れないことを確認する
      const real = realpathSync.native(restricted.dir);
      const urls = [`${real}/linked/secret.json`, `${real}/linked/secret.json?raw`, `${real}/assets/images/linked/secret.json`, `${real}/assets/images/linked/secret.json?raw`, `${realpathSync.native(outside)}/secret.json`, `${realpathSync.native(outside)}/secret.json?raw`].map((u) => `/@fs${u}`);
      const leaked = await p.evaluate(`Promise.all(${JSON.stringify(urls)}.map(async (u) => { const r = await fetch(u); const t = await r.text(); return r.ok && t.includes("OUTSIDE-SECRET") ? u : null; }))`);
      expect(leaked, name).toEqual(urls.map(() => null));
      await p.close();
    }
  });

  it("制限なしは CSP を入れず、作品の外を指す paths.lang は書いたとおり配る（. で始まる区切りはどちらも配らない）", async () => {
    for (const { name, browser } of list) {
      const p = await openPlayer(browser, project.url, "a");
      expect(await probe(p), name).toEqual({ csp: null, attr: "1", outside: JSON.stringify({ secret: "OUTSIDE-SECRET" }), dot: null, dotEncoded: null });
      await p.close();
    }
  });
});
