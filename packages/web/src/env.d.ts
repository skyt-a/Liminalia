/// <reference types="vite/client" />

/** フィードバック付きテストビルドかどうか（lim build --feedback で vite.config.ts の define により注入。開発サーバーおよび製品ビルドでは false）。 */
declare const __LIMINALIA_FEEDBACK__: boolean;
/** プレイ統計収集を有効にするか（liminalia.json の build.analytics から vite.config.ts の define により注入。未指定時および開発サーバーでは false）。 */
declare const __LIMINALIA_ANALYTICS__: boolean;
