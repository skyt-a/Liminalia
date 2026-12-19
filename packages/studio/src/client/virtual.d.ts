// 開発サーバー（packages/web/vite.config.ts の studioModule）が生成する仮想モジュール型定義（導入済みプラグインの "./studio" エクスポート配列）
declare module "virtual:liminalia/studio" {
  export const studioPlugins: import("../plugin.ts").StudioPlugin[];
}
