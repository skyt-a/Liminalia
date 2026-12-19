import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CLI_ROOT } from "./engine-paths.ts";

/** npm パッケージ版と Studio 同梱版は CLI 直下の LICENSE を読み、モノレポ開発時はリポジトリルートの LICENSE を使う。 */
export function liminaliaLicenseText(): string {
  const packaged = join(CLI_ROOT, "LICENSE");
  const text = readFileSync(existsSync(packaged) ? packaged : join(CLI_ROOT, "../../LICENSE"), "utf8").trim();
  if (!text.startsWith("MIT License") || !text.includes("Copyright") || !text.includes("Permission is hereby granted")) {
    throw new Error("Invalid Liminalia MIT license");
  }
  return text;
}

/** サードパーティライセンス表記のファイル名。ブラウザ版出力先やアプリ内 web/ に配置し、デスクトップ版では Electron の LICENSE と同じ階層にも出力する。 */
export const THIRD_PARTY_LICENSES_FILE = "THIRD_PARTY_LICENSES.txt";

/** THIRD_PARTY_LICENSES.txt の本文を生成する。viteVersion はビルドに使用した Vite のバージョン。 */
export function thirdPartyLicensesText(viteVersion: string): string {
  return `このゲームには、次のオープンソースの部品が入っています。
This game includes the following open source software.

--------------------------------------------------------------------------------
Liminalia (game runtime)
--------------------------------------------------------------------------------

${liminaliaLicenseText()}

--------------------------------------------------------------------------------
Vite ${viteVersion} (the module preload helper added to the build)
https://vite.dev/
--------------------------------------------------------------------------------

MIT License

Copyright (c) 2019-present, VoidZero Inc. and Vite contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;
}
