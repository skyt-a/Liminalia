import { describe, expect, it, vi } from "vitest";
import { CHROMIUM_MISSING_STATUS } from "../src/protocol.ts";
import { ApiError } from "../src/client/api.ts";
import { errorText } from "../src/client/errors.ts";
import { S } from "../src/client/strings.ts";

describe("errorText", () => {
  it("API 契約違反や内部プロトコルエラーを日英どちらもマスクする", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const masked: [number, string][] = [
        [400, "id を送ってください"],
        [400, "file、text、baseHash（新しいファイルは null）を送ってください"],
        [400, "code は診断の code（英小文字、数字、-）で送ってください"],
        [400, "file を指定してください"],
        [400, "text と line が必要です"],
        [400, "build はオブジェクトで指定します"],
        [400, "titleScreen、allowScript は true か false で指定します"],
        [400, "build の exclude、forbid は文字列の配列で指定します"],
        [400, "JSON として読み込めません"],
        [400, "dir の指定が正しくありません"],
        [400, '設定のファイルとして扱えません: foo（"@config"、"@lang/en" など）'],
        [400, "Send id"],
        [400, "Send file, text, baseHash (null for a new file)"],
        [400, "Specify file"],
        [400, "text and line are required"],
        [400, "build must be an object"],
        [400, "titleScreen and allowScript must be true or false"],
        [400, "Can't read it as JSON"],
        [400, "dir is malformed"],
        [403, "別のオリジンからは使えません"],
        [403, "Requests from another origin aren't allowed"],
        [403, "プラグインの API は x-liminalia-plugin ヘッダーを付けて呼びます（ctx.server、ctx.stream が付けます）"],
        [403, "Call plugin routes with the x-liminalia-plugin header (ctx.server and ctx.stream add it)"],
        [404, "POST /unknown はありません"],
        [404, "POST /unknown doesn't exist"],
        [404, "my-plugin に POST /run はありません"],
        [404, "my-plugin has no POST /run"],
        [404, 'プラグイン my-plugin は開発サーバー側の API（"./studio-server"）を持っていません'],
        [404, 'The plugin my-plugin has no dev server routes ("./studio-server")'],
        [415, "application/json で送ってください"],
        [415, "Send it as application/json"],
      ];
      for (const [status, message] of masked) {
        expect(errorText(new ApiError(status, message)), `${status} ${message}`).toBe(S.errors.unexpected);
      }
    } finally {
      spy.mockRestore();
    }
  });

  it("ユーザー向けの 4xx エラーと特殊なステータスはそのまま適切な文言で返す", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(errorText(new ApiError(400, "タイトル は空にできません"))).toBe("タイトル は空にできません");
      expect(errorText(new ApiError(400, "値に { } や ; は使えません"))).toBe("値に { } や ; は使えません");
      expect(errorText(new ApiError(400, "Title can't be empty"))).toBe("Title can't be empty");
      expect(errorText(new ApiError(404, "start.lim がありません"))).toBe("start.lim がありません");
      expect(errorText(new ApiError(404, "start.lim doesn't exist"))).toBe("start.lim doesn't exist");
      expect(errorText(new ApiError(409, "plugins/ai に別のプラグイン（other）があります"))).toBe("plugins/ai に別のプラグイン（other）があります");
      expect(errorText(new ApiError(CHROMIUM_MISSING_STATUS, "missing"))).toBe(S.errors.noChromium);
      expect(errorText(new ApiError(500, "internal"))).toBe(S.errors.server);
      expect(errorText(new TypeError("Failed to fetch"))).toBe(S.errors.offline);
    } finally {
      spy.mockRestore();
    }
  });
});
