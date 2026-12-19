import { describe, expect, it } from "vitest";
import { openableUrl } from "../src/native.ts";

/**
 * @open-url と SDK の openExternal で許可する URL 判定（src/native.ts の openableUrl）を検証する。
 * コマンド仕様（@liminalia/lang の registry-play.ts）およびモバイルアプリ実装（packages/cli の mobile/android.ts、ios.ts）と揃え、
 * 絶対 URL の http / https / mailto のみを許可する。相対 URL はブラウザ版で同一オリジンの別パス（開発用エンドポイントなど）を開けてしまうため拒否する。
 */
describe("@open-url で開ける URL", () => {
  it("絶対の http、https、mailto は開ける", () => {
    for (const v of ["https://example.com/", "http://example.com/a?b=1#c", "HTTPS://EXAMPLE.COM/", "mailto:someone@example.com", " https://example.com/ "]) expect(openableUrl(v), JSON.stringify(v)).toBe(true);
  });

  it("ほかのスキーム、相対の URL、空は開かない", () => {
    for (const v of [
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "\u0001javascript:alert(1)",
      "java\tscript:alert(1)",
      "vbscript:msgbox(1)",
      "data:text/html,<script>alert(1)</script>",
      "blob:https://example.com/0b6f",
      "file:///etc/passwd",
      "liminalia://game/index.html",
      "steam://run/1",
      "about:blank",
      "credits.html",
      "/__liminalia/studio/",
      "./index.html?studio=1",
      "//example.com/",
      "#top",
      "",
    ])
      expect(openableUrl(v), JSON.stringify(v)).toBe(false);
  });
});
