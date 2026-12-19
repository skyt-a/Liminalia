/**
 * How-to 記事「はじめてのコマンドを作る」（howto/plugin-command.md）のスクリーンショット（h-plugin-command-*）を撮影するスクリプト。
 * サンプルプロジェクト上で Studio のプラグイン画面から新規プラグインを作成し、記事掲載のコマンド定義・Web 描画コードに書き換えたあと、
 * Studio を再起動してパーツ一覧からコマンドを挿入し、ゲーム画面での表示結果を撮影する。
 *
 *   npx tsx site/scripts/shots-plugin-command.ts [--lang en]
 *
 * 英語版（--lang en）では英語記事（src/content/en/howto/plugin-command.md）内の TypeScript コードブロック
 * （1 つ目が src/commands.ts、2 つ目が src/web.ts）をそのまま抽出し、public/shots/en/ に出力する。
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { join } from "node:path";
import { baseProject } from "./shots/howto.ts";
import { outDir, Studio } from "./shots/lib.ts";
import type { Lang } from "./shots/story.ts";

const args = process.argv.slice(2);
const LANG: Lang = args.includes("--lang") && args[args.indexOf("--lang") + 1] === "en" ? "en" : "ja";
const OUT = outDir(LANG);
const EN = LANG === "en";

// 一時プロジェクトには node_modules が無いため、プラグインが import する @liminalia/* をエンジン側のパッケージから解決するフックを登録する
const lim = new URL("../../packages/cli/bin/lim.mjs", import.meta.url).href;
register(new URL("../../packages/cli/bin/hooks.mjs", import.meta.url).href, import.meta.url, { data: { base: lim } });

/** 日本語記事に掲載している src/commands.ts のサンプルコード（記事本文と一致させる）。 */
export const COMMANDS = `import { defineCommandPlugin, t, type CommandDefinition } from "@liminalia/sdk";

/** 画面の中央に短い文（テロップ）を表示するコマンド。 */
const caption: CommandDefinition = {
  name: "caption",
  summary: "テロップを表示する。画面の中央に短い文を出し、time のあいだ表示してから消す",
  positional: ["text"],
  params: {
    text: t.required(t.text("表示する文")),
    time: t.duration("表示しておく時間", "2s"),
    wait: t.bool("消えるまで次に進まない", true),
  },
  example: "@caption 三日後",
  waits: true,
  category: "screen",
  keywords: ["テロップ", "字幕"],
};

export default defineCommandPlugin({ name: "caption", commands: [caption] });
`;

/** 日本語記事に掲載している src/web.ts のサンプルコード。 */
export const WEB = `import { defineWebPlugin } from "@liminalia/web";

/** @caption の描画。文を出して、time のあいだ表示してから消す。 */
export default defineWebPlugin({
  name: "caption",
  extensions: {
    renderers: {
      caption: async (ctx, args, wait) => {
        const el = document.createElement("div");
        el.textContent = String(args.text);
        Object.assign(el.style, {
          position: "absolute", left: "50%", top: "40%", translate: "-50% 0",
          padding: "12px 32px", background: "rgb(0 0 0 / 0.6)", color: "#fff", fontSize: "32px", borderRadius: "8px",
        });
        ctx.layers.overlay.append(el);
        // ctx.time は、スキップ中は 0 を返す（演出が一瞬で終わる）
        const shown = el
          .animate([{ opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 1, offset: 0.85 }, { opacity: 0 }], { duration: ctx.time(Number(args.time)) })
          .finished.catch(() => {})
          .then(() => el.remove());
        if (wait) await shown;
      },
    },
  },
});
`;

/** 英語記事内の TypeScript コードブロック（```ts ... ```）を出現順に抽出する。 */
function englishCode(): string[] {
  const md = readFileSync(new URL("../src/content/en/howto/plugin-command.md", import.meta.url), "utf8");
  return [...md.matchAll(/```ts\n([\s\S]*?)```/g)].map((m) => m[1]!);
}
const [COMMANDS_EN, WEB_EN] = EN ? englishCode() : [];

mkdirSync(OUT, { recursive: true });
const dir = baseProject(LANG);
const port = 5961;
console.log(`● plugin-command（${dir}）`);

// 1. Studio のプラグインタブの「新規作成」からプラグイン雛形を生成する
let s = await Studio.launch(dir, port, LANG);
try {
  s.page.setDefaultNavigationTimeout(120000);
  await s.open();
  const p = s.page;
  await s.view("プラグイン");
  const name = p.getByPlaceholder(s.t("名前（英小文字、数字、-）"));
  await name.fill("caption");
  await p.locator(".plg-part", { hasText: "Studio" }).locator("input").setChecked(false);
  const create = p.getByRole("button", { name: EN ? "Create" : "作成", exact: true });
  const parts = p.locator(".plg-parts");
  await s.shot("h-plugin-command-create", { mark: [name, create, parts] });
  await create.click();
  await p.waitForTimeout(1500);
  await s.shot("h-plugin-command-created", { mark: [p.locator(".proj-banner"), p.locator(".proj-items").first()] });
} finally {
  await s.close();
}

// 2. 生成されたコマンド定義と Web 描画コードを記事の実装で上書きする
writeFileSync(join(dir, "plugins/caption/src/commands.ts"), EN ? COMMANDS_EN! : COMMANDS);
writeFileSync(join(dir, "plugins/caption/src/web.ts"), EN ? WEB_EN! : WEB);

// 3. Studio を再起動してカスタムコマンドを読み込ませ、パーツパネルからシナリオへ挿入する
s = await Studio.launch(dir, port, LANG);
try {
  s.page.setDefaultNavigationTimeout(120000);
  await s.open();
  const p = s.page;
  await s.blocks();
  if (EN) {
    // カスタムプラグインのパーツラベル（summary 先頭文）は Studio 標準辞書を通らないため、英語 summary 文字列で直接検索する
    await s.searchParts("caption");
    const part = p.locator(".blk-part").filter({ has: p.locator(".blk-part-label", { hasText: /^Show a caption$/ }) }).first();
    await s.select("library.webp");
    await part.dblclick();
    await p.mouse.move(1300, 4);
    await p.waitForTimeout(700);
    await s.setText("text", "After school");
    await s.save();
    await s.shot("h-plugin-command-parts", { mark: [part, s.row("After school"), s.fields] });
  } else {
    await s.searchParts("テロップ");
    await s.addPart("テロップを表示する", "library.webp");
    await s.setText("text", "放課後");
    await s.save();
    await s.shot("h-plugin-command-parts", { mark: [s.part("テロップを表示する"), s.row("放課後"), s.fields] });
  }
  console.log(s.scenario().split("\n").slice(0, 8).join("\n"));
  // 4. ゲーム画面でテロップが表示されている瞬間をキャプチャする
  await s.play("h-plugin-command-game", { start: "start", skip: 0, wait: 1000 });
} finally {
  await s.close();
}
