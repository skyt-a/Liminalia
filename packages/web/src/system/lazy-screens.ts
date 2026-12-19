/**
 * ゲーム開始前には不要な標準画面テンプレート群の遅延読み込みエントリポイント。
 * system/standard-templates.ts から、メニュー・操作説明・エンディング・選択肢・セーブ／ロード・バックログ・タイトル・設定画面のいずれかを
 * 初めて開くタイミングで動的 import され、ビルド時は別チャンク（engine/lazy-screens-<hash>.js）に分割される。
 * チャンク分割を維持するため、ここで再エクスポートするモジュールを初期ロード側のコアバンドルから静的 import しないこと。
 */
export { STANDARD_TEMPLATES } from "./screens/index.ts";
