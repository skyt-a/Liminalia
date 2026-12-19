import { describe, expect, it } from "vitest";
import { mobileErrorEn } from "../src/lang.ts";

describe("モバイル/Web 版 Studio のエラー翻訳表", () => {
  it("Service Worker と shim のエラー文言を英語へ変換できる", () => {
    expect(mobileErrorEn("プロジェクトを開いていません")).toBe("No project is open");
    expect(mobileErrorEn("この操作には対応していません")).toBe("This action is not supported");
    expect(mobileErrorEn("別のページからの操作は許可されていません")).toBe("Requests from other pages are not allowed");
    expect(mobileErrorEn("サーバー側で動くプラグインはブラウザ版では使えません")).toBe("Server-side project plugins can't be used in the browser version");
    expect(mobileErrorEn("フォルダ「demo」に liminalia.json がありません。プロジェクトフォルダを選択してください")).toBe('The folder "demo" has no liminalia.json. Choose a project folder');
    expect(mobileErrorEn("/sw.js をオフライン用に保存できませんでした")).toBe("Couldn't save /sw.js for offline use");
    expect(mobileErrorEn("フォントのスタイルシートが見つかりませんでした")).toBe("Font stylesheet not found");
    expect(mobileErrorEn("ブラウザ版はブラウザ向けの ZIP だけを書き出します。Windows 版と Mac 版は制作アプリの Liminalia Studio で書き出してください")).toBe("Studio on the web exports only the ZIP for browsers. Export Windows and Mac builds with the Liminalia Studio desktop app");
    expect(mobileErrorEn("ブラウザ版ではインポート元へ書き戻せません")).toBe("Can't write back to the import source in the browser version");
  });
});
