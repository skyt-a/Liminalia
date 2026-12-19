import { siteIds, writeVerificationFiles } from "./scripts/site-ids.mjs";
import { defineConfig } from "astro/config";
import { rehypeDocLinks } from "./src/rehype-doc-links";
import { rehypeImageSize } from "./src/rehype-image-size";
import { rehypeProse } from "./src/rehype-prose";

const ids = siteIds();

export default defineConfig({
  vite: { define: { "import.meta.env.PUBLIC_SITE_BEACON": JSON.stringify(ids.analytics ?? "") } },
  integrations: [{
    name: "site-verification",
    hooks: { "astro:build:done": ({ dir }) => writeVerificationFiles(dir, ids) },
  }],
  site: "https://liminalia.skyta.dev",
  output: "static",
  trailingSlash: "ignore",
  devToolbar: { enabled: false },
  // 初回描画（FCP）をブロックする外部 CSS リクエストを省くため、スタイルシートは常に HTML へインライン埋め込みする
  build: { inlineStylesheets: "always" },
  markdown: {
    // 画像に width/height を付与してから figure 要素でラップする（rehype-prose.ts）
    rehypePlugins: [rehypeDocLinks, rehypeImageSize, rehypeProse],
    // コードブロックの配色は site.css の CSS 変数（Radix Colors）で適用する
    shikiConfig: { theme: "css-variables" },
  },
});
