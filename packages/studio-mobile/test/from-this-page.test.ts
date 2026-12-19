import { describe, expect, it } from "vitest";
import { fromThisPage, studioApiRequestAllowed } from "../src/sw/from-this-page.ts";

/** /__mobile/* API が同一ページのスクリプトからの fetch のみを受け付け、外部サイトのフォーム等からの CSRF を拒否することを検証する（監査 S2）。 */
const request = (o: { mode?: string; destination?: string; site?: string }) =>
  ({ mode: o.mode ?? "cors", destination: o.destination ?? "", headers: new Headers(o.site ? { "Sec-Fetch-Site": o.site } : {}) }) as unknown as Request;

describe("fromThisPage", () => {
  it("このページの fetch は受ける", () => {
    expect(fromThisPage(request({ site: "same-origin" }))).toBe(true);
    // Sec-Fetch-Site ヘッダーを付与しない古いブラウザでの非ナビゲーション fetch
    expect(fromThisPage(request({}))).toBe(true);
  });

  it("別のサイトからの頼みと、ページの遷移は受けない", () => {
    expect(fromThisPage(request({ site: "cross-site" }))).toBe(false);
    expect(fromThisPage(request({ site: "same-site" }))).toBe(false);
    expect(fromThisPage(request({ mode: "navigate", site: "cross-site" }))).toBe(false);
    expect(fromThisPage(request({ mode: "navigate" }))).toBe(false);
    expect(fromThisPage(request({ destination: "iframe", site: "same-origin" }))).toBe(false);
  });
});

/**
 * Studio API（/__liminalia/studio/api/、/__liminalia/api/）へのナビゲーション制限テスト（監査 W-7）。
 * 外部サイトからの GET ナビゲーションには Origin も Sec-Fetch-Site も付かず内部サーバーの同一オリジン検査を素通りし得るため、
 * Service Worker 側で同一オリジン発のダウンロード専用エンドポイント以外のナビゲーションをすべて拒否することを検証する。
 */
const ORIGIN = "https://studio.example";
const nav = (o: { path: string; method?: string; mode?: string; destination?: string; referrer?: string }) =>
  ({
    url: `${ORIGIN}${o.path}`,
    method: o.method ?? "GET",
    mode: o.mode ?? "navigate",
    destination: o.destination ?? "document",
    referrer: o.referrer ?? "",
    headers: new Headers(),
  }) as unknown as Request;

describe("studioApiRequestAllowed", () => {
  const studio = `${ORIGIN}/__liminalia/studio`;

  it("ページ移動でない頼みの扱いは変えない", () => {
    expect(studioApiRequestAllowed(nav({ path: "/__liminalia/studio/api/files", mode: "cors", destination: "" }))).toBe(true);
    expect(studioApiRequestAllowed(nav({ path: "/__liminalia/studio/api/save", method: "POST", mode: "same-origin", destination: "" }))).toBe(true);
    expect(studioApiRequestAllowed(nav({ path: "/__liminalia/studio/api/shots/file", mode: "no-cors", destination: "image" }))).toBe(true);
    expect(studioApiRequestAllowed(nav({ path: "/__liminalia/api/cast", mode: "cors", destination: "" }))).toBe(true);
  });

  it("制作画面からのダウンロードのリンクは通す", () => {
    for (const path of [
      "/__liminalia/studio/api/assets/requests.csv?lang=en",
      "/__liminalia/studio/api/shots/file?path=a.png",
      "/__liminalia/studio/api/reviews/recording?id=1",
    ]) {
      expect(studioApiRequestAllowed(nav({ path, referrer: studio }))).toBe(true);
      expect(studioApiRequestAllowed(nav({ path, destination: "", referrer: `${studio}?x=1` }))).toBe(true);
    }
  });

  it("別のサイトや referrer の無い移動、一覧に無い道筋、GET でない移動は断る", () => {
    const path = "/__liminalia/studio/api/assets/requests.csv";
    expect(studioApiRequestAllowed(nav({ path }))).toBe(false);
    expect(studioApiRequestAllowed(nav({ path, referrer: "https://evil.example/" }))).toBe(false);
    expect(studioApiRequestAllowed(nav({ path, referrer: "https://studio.example.evil.example/" }))).toBe(false);
    expect(studioApiRequestAllowed(nav({ path, referrer: "about:client" }))).toBe(false);
    expect(studioApiRequestAllowed(nav({ path, method: "POST", referrer: studio }))).toBe(false);
    expect(studioApiRequestAllowed(nav({ path: "/__liminalia/studio/api/undo/state", referrer: studio }))).toBe(false);
    expect(studioApiRequestAllowed(nav({ path: "/__liminalia/studio/api/play-from", referrer: studio }))).toBe(false);
    expect(studioApiRequestAllowed(nav({ path: "/__liminalia/api/cast", referrer: studio }))).toBe(false);
    // パストラバーサルや余分なサフィックスで許可リストを迂回できないことを確認する
    expect(studioApiRequestAllowed(nav({ path: "/__liminalia/studio/api/shots/file/../../undo/state", referrer: studio }))).toBe(false);
    expect(studioApiRequestAllowed(nav({ path: "/__liminalia/studio/api/shots/file/x", referrer: studio }))).toBe(false);
    // iframe や object への埋め込みリクエストもナビゲーションと同等に拒否する
    expect(studioApiRequestAllowed(nav({ path: "/__liminalia/studio/api/files", mode: "no-cors", destination: "iframe" }))).toBe(false);
    expect(studioApiRequestAllowed(nav({ path: "/__liminalia/studio/api/files", mode: "no-cors", destination: "object" }))).toBe(false);
  });
});
