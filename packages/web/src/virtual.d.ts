// 開発サーバーおよびビルド時に生成されるプロジェクト仮想モジュール（packages/web/vite.config.ts の projectModule）
declare module "virtual:liminalia/project" {
  export const project: import("@liminalia/web").PlayerProject;
  export const commandPlugins: import("@liminalia/plugin-host").CommandPlugin[];
  export const webPlugins: import("@liminalia/web").WebPlugin[];
}

// プロジェクト固有のカスタム CSS（liminalia.json の ui.css、vite.config.ts の workCssModule）。file はプロジェクトルートからの相対パス、css は url() 解決済みのスタイル文字列
declare module "virtual:liminalia/work-css" {
  export const workCss: { file: string; css: string }[];
}

// カスタム画面スクリプト（packages/web/screen-scripts-module.ts）。画面名から各モジュールの default エクスポートへのマップ
declare module "virtual:liminalia/screen-scripts" {
  export const screenScripts: Record<string, unknown>;
}
