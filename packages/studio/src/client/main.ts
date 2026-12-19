/// <reference types="vite/client" />
/**
 * Liminalia Studio クライアントのエントリポイント。開発サーバーの `packages/web/studio.html` からプロジェクトプラグインの `"./studio"`
 * （`virtual:liminalia/studio`）とともに `mountStudio` が呼び出される。サーバー通信型は `../protocol.ts`、プラグイン SDK 実装は `../plugin.ts` を参照。
 */
import "./style.css";
// 各画面専用スタイルシート（style.css のカスタムプロパティを参照するため style.css の後に読み込む）
import "./views-map.css";
import "./views-cast.css";
import "./views-check.css";
import "./views-timeline.css";
import "./views-reviews.css";
import "./views-camera.css";
import "./views-agents.css";
import "./views-agent-routines.css";
import "./views-agent-playtest.css";
import "./views-agent-character.css";
import "./views-agent-pick.css";
import "./views-agent-assets.css";
import "./views-agent-plan.css";
import "./views-voice.css";
import "./views-assets.css";
import "./views-lists.css";
import "./views-screens.css";
import "./views-write.css";
import "./work-screen.css";
import "./object-ui.css";
import "./views-mobile.css";
import "./views-phone-agents.css";
import "./motion.css";
import type { StudioPlugin } from "../plugin.ts";
// プラグイン SDK（@liminalia/sdk/studio）向けの UI ブリッジ実装を初期登録する
import "../plugin.ts";
import { Studio } from "./app.ts";
import { registerPluginUi } from "../plugin/api.ts";
import { splitter } from "./splitter.tsx";
import { assetField } from "./plugin-asset-field.tsx";
import { askConfirm, askText } from "./confirm-dialog.tsx";
import type { MobileHost } from "./mobile.tsx";

/** 開発モードの Solid ランタイムで動作中か（`packages/studio/src/vite-solid.ts` がリポジトリ開発時のみ `true` に設定）。 */
declare const __LIMINALIA_SOLID_DEV__: boolean;

// 開発モード中は Solid のリアクティブ診断警告（[STRICT_READ_UNTRACKED] など）を console.error へ昇格させる。
// 自動検証スクリプト（dev/verify*.ts）やブラウザ E2E テストが console.error を検知して見落とさないようにするため
if (__LIMINALIA_SOLID_DEV__) {
  const warn = console.warn.bind(console);
  console.warn = (...args: unknown[]) => {
    // 呼び出し元の位置情報が含まれない警告（不正な flush 呼び出しなど）にはスタックトレースも付与する
    if (typeof args[0] === "string" && /^\[[A-Z][A-Z_]+\]/.test(args[0])) console.error(...args, ...(/\bat https?:/.test(args[0]) ? [] : [new Error("呼び出しの経路").stack]));
    else warn(...args);
  };
}

/** 指定された `root` 要素（省略時は `document.body`）に Studio アプリケーションをマウントする。 */
export function mountStudio(root: HTMLElement | null, options: { plugins?: StudioPlugin[]; mobile?: MobileHost; casterUrl?: string; layout?: "touch" | "wide" } = {}): Studio {
  // プラグイン公開用 UI コンポーネント（../plugin/api.ts）の実体をプラグインのマウント前に注入する
  registerPluginUi({ splitter, assetField, askConfirm, askText });
  const studio = new Studio(root ?? document.body, { plugins: options.plugins ?? [], ...(options.mobile ? { mobile: options.mobile, layout: options.layout ?? "touch" } : {}), ...(options.casterUrl ? { casterUrl: options.casterUrl } : {}) });
  (window as unknown as { __liminaliaStudioApp?: Studio }).__liminaliaStudioApp = studio;
  void studio.start();
  return studio;
}

export { Studio };
export { S } from "./strings.ts";
export type { MobileContext, MobileHost } from "./mobile.tsx";
