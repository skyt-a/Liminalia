// エンジン側プロセスのエントリポイント（Electron の utilityProcess 上で動作する Node.js 環境）。
// エンジン本体およびプロジェクトのプラグインを TypeScript のまま実行できるよう、tsx ローダーを登録してから run.ts を読み込む（packages/cli/bin/lim.mjs と同様）。
// プロジェクトのプラグインが @liminalia/sdk 等を import した際、プロジェクトフォルダ直下に node_modules がなくても解決できるよう、
// 未解決時のみアプリ内蔵の node_modules からフォールバック解決するモジュールフック（hooks.mjs）を登録する。
import { register } from "node:module";
import { register as registerTsx } from "tsx/esm/api";

// Electron 内蔵の Node.js は既定で .asar アーカイブを仮想ディレクトリとして扱うが、ゲームエクスポート処理では .asar の生成や
// Electron アプリ（内部に .asar を含む）のコピー・削除を行うため、noAsar を有効にして通常ファイルとして扱わせる（無効だと macOS 版の一時ディレクトリ削除等で失敗する）。
// Studio 本体自体は .asar 化していないため、エンジンの読み込みには支障ない。
process.noAsar = true;

// バンドラ等のツールが process.execPath（Studio アプリの実行バイナリ）を Node.js 実行ファイルとみなして子プロセス起動することがある
// （例: Windows 版 rollup が `Liminalia Studio.exe -p <スクリプト>` でランタイム環境を検査する）。
// ELECTRON_RUN_AS_NODE がないと Studio アプリの別インスタンスとして起動し、引数をプロジェクトパスと誤認してエラーになるため、子プロセスを Node.js モードで動作させる。
// このプロセス自身は既に起動済みのため、ここで環境変数を設定しても自身の動作には影響しない。
process.env.ELECTRON_RUN_AS_NODE = "1";

registerTsx();
register("./hooks.mjs", import.meta.url, { data: { base: import.meta.url } });
await import("./run.ts");
