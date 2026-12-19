import { STUDIO_PAGE } from "@liminalia/studio/protocol";

/** アプリに同梱する画面の固定部分。ゲーム側は Studio 専用パスとは別の配信先を使う。 */
export const STUDIO_BUNDLES = {
  editor: { html: "studio.html", base: STUDIO_PAGE + "/ui/" },
  preview: { html: "index.html", base: "/liminalia-preview/" },
} as const;
