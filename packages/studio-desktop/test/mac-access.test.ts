import { describe, expect, it } from "vitest";
import { macProtectedFolder } from "../src/shared/mac-access.ts";

/** macOS の TCC アクセス許可確認対象ディレクトリ判定（src/shared/mac-access.ts）の単体テスト。 */

describe("macOS がアクセスを確認する場所", () => {
  const home = "/Users/a";
  it("書類、デスクトップ、ダウンロード、iCloud Drive、クラウドのフォルダ、外付けのボリュームの下", () => {
    for (const path of ["/Users/a/Documents/Liminalia/作品", "/Users/a/Documents", "/Users/a/Desktop/x/", "/Users/a/Downloads/x", "/Users/a/Library/Mobile Documents/com~apple~CloudDocs/x", "/Users/a/Library/CloudStorage/Dropbox/x", "/Volumes/外付け/x"]) {
      expect(macProtectedFolder(path, home), path).toBe(true);
    }
  });

  it("ホームのほかの場所と、名前が前だけ同じフォルダは確認しない", () => {
    for (const path of ["/Users/a/workspace/作品", "/Users/a/DocumentsOld/x", "/Users/a/Library/Application Support/x", "/Users/b/Documents/x", "/tmp/x", "/Users/a"]) {
      expect(macProtectedFolder(path, home), path).toBe(false);
    }
    expect(macProtectedFolder("/Users/a/Documents/x", "/Users/a/")).toBe(true);
  });
});
