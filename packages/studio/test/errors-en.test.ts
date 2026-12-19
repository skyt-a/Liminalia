import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { JAPANESE, japaneseStrings } from "../../lang/test/source-strings.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { englishServerText, localizedError, rememberLanguage } from "../src/server/errors-en.ts";

const PACKAGES = resolve(import.meta.dirname, "../..");
/** エラー翻訳テーブルの対象外ファイル（プロファイル計測出力、素材依頼 CSV、欠損画像プレースホルダなど独自に英語表記を持つモジュール）。 */
const SKIP_FILES = new Set(["profile.ts", "asset-requests.ts", "missing-placeholder.ts"]);
/** ユーザー向けエラーメッセージではない日本語文字列（ログ接頭辞、新規プラグインのテンプレート、句読点区切り、CLI メッセージ補足、バイリンガル案内ページなど）。 */
const NOT_MESSAGES = [/^Studio: /, /^\[プラグイン\]/, /^素材について\.txt$/, /^使っていないテーマ素材を/, /^\s*(\/\*\*|summary:|text: t\.string|example:|p\.textContent)/, /^[・、]$/, /^（(書き直すなら --force|今のファイルにパーツを追加するなら)/, /^制作画面は入っていません$/, /^この lim には制作画面/];

describe("開発サーバーの断りの文の英語", () => {
  it("開発サーバーの日本語の文が、すべて表で英語になる", () => {
    const files = readdirSync(resolve(PACKAGES, "studio/src/server"))
      .filter((f) => f.endsWith(".ts") && f !== "errors-en.ts" && !SKIP_FILES.has(f))
      .map((f) => `studio/src/server/${f}`)
      // 開発サーバーからも参照される共有モデル（シーン移動処理）
      .concat(["studio/src/model/scene-move.ts"]);
    const missing = japaneseStrings(PACKAGES, files)
      .filter(({ text }) => !NOT_MESSAGES.some((re) => re.test(text)))
      .filter(({ text }) => JAPANESE.test(englishServerText(text.trim())))
      .map(({ where, text }) => `${where} ${text}`);
    expect(missing).toEqual([]);
  });

  it("差し込んだ名前は残し、入れ子の文も訳す", () => {
    expect(englishServerText("シナリオ x がありません（あるのは a、b）")).toBe("The script x doesn't exist (available: a, b)");
    expect(englishServerText("file、line、show（stage-show か stage-still）を送ってください")).toBe("Send file, line, show (stage-show or stage-still)");
    expect(englishServerText("画像の名前として使えません: ../x")).toBe("Not a usable images name: ../x");
    // 翻訳テーブルに未登録の文字列（プラグイン由来の例外メッセージなど）はそのまま返す
    expect(englishServerText("プラグインが投げた文")).toBe("プラグインが投げた文");
  });

  it("要求に x-liminalia-lang: en が付いていれば英語、無ければ日本語のまま返す", () => {
    const en = {} as ServerResponse;
    rememberLanguage({ headers: { "x-liminalia-lang": "en" } } as unknown as IncomingMessage, en);
    expect(localizedError(en, "コメントが空です")).toBe("The comment is empty");
    const ja = {} as ServerResponse;
    rememberLanguage({ headers: {} } as unknown as IncomingMessage, ja);
    expect(localizedError(ja, "コメントが空です")).toBe("コメントが空です");
  });
});
