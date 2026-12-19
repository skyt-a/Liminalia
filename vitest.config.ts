import { configDefaults, defineConfig } from "vitest/config";
import { solidTestConfig, studioSolid } from "./packages/studio/src/vite-solid.ts";

const solid = solidTestConfig();

/**
 * リポジトリ全体の Vitest 設定（ルート直下の npx vitest run および pnpm test 用）。
 * - .claude/ 配下は作業用 git worktree が置かれるため検索対象から除外する（重複実行を防ぐ）
 * - 子プロセス（lim, sh, git, JDK, ffmpeg など）を起動するテストは並列実行時に数秒〜十数秒かかるため、
 *   Vitest 既定の 5 秒ではタイムアウトする。既定の testTimeout を 30 秒とし、さらに時間のかかるテストは個別に指定する
 * - ブラウザ E2E テスト（LIMINALIA_E2E_BROWSER=1）は beforeAll / afterAll で開発サーバーとブラウザを起動・終了するため
 *   hookTimeout を 60 秒とし、最大並列数を 3 ワーカー（CI 4 コア環境と同等）に制限してローカル実行時の高負荷を防ぐ。
 *   モバイル版 E2E テストはビルド成果物を配信するため、未ビルドまたは古い場合は事前ビルドする（scripts/e2e-mobile-dist.mjs）
 * - LIMINALIA_TEST_TIMES=<path> 指定時はテストファイルごとの実行時間を記録する（scripts/vitest-flaky.mjs でシャード分割の重み更新に使用）
 * - lim CLI の出力言語は LIMINALIA_LANG=ja に固定し、英語ロケール環境でも日本語出力を検証するテストが決定的に動くようにする
 *   （英語出力のテストは子プロセス起動時に LIMINALIA_LANG を上書きまたは削除して検証する）
 */
const browser = !!process.env.LIMINALIA_E2E_BROWSER;

export default defineConfig({
  // Studio の .tsx コンポーネント（Solid 2）をインポートするテスト向けの設定
  plugins: [studioSolid()],
  resolve: { alias: solid.alias },
  test: {
    server: { deps: { inline: solid.inline } },
    exclude: [...configDefaults.exclude, ".claude/**", ".official-plugins/**", "**/out/**", "**/dist/**", ...(browser ? [] : ["packages/web/test/e2e/**"])],
    env: { LIMINALIA_LANG: "ja" },
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // ブラウザ E2E テスト実行前に、モバイル版のビルド成果物（packages/studio-mobile/dist）が未生成または古ければ再ビルドする
    globalSetup: [
      "./site/scripts/prepare-reference.mjs",
      ...(browser && !process.env.LIMINALIA_E2E_SKIP_MOBILE ? ["./scripts/e2e-mobile-dist.mjs"] : []),
    ],
    ...(browser ? { maxWorkers: 3 } : {}),
    ...(process.env.LIMINALIA_TEST_TIMES ? { reporters: ["default", "./scripts/vitest-flaky.mjs"] } : {}),
  },
});
