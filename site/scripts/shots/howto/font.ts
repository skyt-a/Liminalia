// フォントと文字サイズを変更する（素材へのフォント追加と「ゲームの設定」の文字設定）
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Locator } from "playwright-core";
import type { Studio } from "../lib.ts";

/** サンプル用フォント（macOS の /Library/Fonts に含まれる SIL Open Font License の源ノ角ゴシック Code）。 */
const COLLECTION = "/Library/Fonts/SourceHanCodeJP.ttc";
const FACE = 8; // Medium
const FILE = "SourceHanCodeJP-Medium.otf";

export default async function (s: Studio): Promise<void> {
  if (!existsSync(COLLECTION)) throw new Error(`見本のフォントがありません: ${COLLECTION}`);
  const font = join(mkdtempSync(join(tmpdir(), "liminalia-font-")), FILE);
  writeFileSync(font, faceOf(readFileSync(COLLECTION), FACE));
  const f = (key: string): Locator => s.page.locator(`[data-field="${key}"]`);

  // 素材の「その他」にフォントファイルを追加する
  await s.view("素材");
  await s.page.locator(".assets-kinds button", { hasText: s.t("その他", "assets.kinds.others") }).first().click();
  await s.page.waitForTimeout(500);
  await s.page.locator(".assets-view input[type=file]").setInputFiles([font]);
  await s.page.waitForTimeout(2000);
  await s.shot("h-font-assets", { mark: [s.page.locator(".assets-kinds button", { hasText: s.t("その他", "assets.kinds.others") }).first(), s.page.getByRole("button", { name: s.t("ファイルを追加", "assets.add") }).first()] });

  // 「ゲームの設定」の文字セクションでフォントファイルと文字サイズを設定する
  await s.view("ゲームの設定");
  await s.page.waitForTimeout(1500);
  await f("text.fontFile").locator("select").selectOption(FILE);
  const size = f("text.size").locator("input");
  await size.fill("30");
  await size.press("Tab");
  await s.page.locator(".game-bar").getByRole("button", { name: s.t("本文"), exact: true }).click();
  await s.page.waitForTimeout(6000);
  await s.shot("h-font-settings", { mark: [f("text.font"), f("text.fontFile"), f("text.size")], full: true });

  // システム画面のフォント
  await f("system.font").locator("select").selectOption({ label: s.t("丸ゴシック") });
  await f("system.font").scrollIntoViewIfNeeded();
  await s.page.locator(".game-bar").getByRole("button", { name: s.t("メニュー"), exact: true }).click();
  await s.page.waitForTimeout(6000);
  await s.shot("h-font-system", { mark: [f("system.font")], full: true });

  await s.page.waitForTimeout(800);
  console.log(JSON.stringify(JSON.parse(s.read("liminalia.json")).ui, null, 2));
  await s.play("h-font-game", { skip: 4 });
}

/** TrueType Collection（.ttc）から指定インデックスの単体フォントデータを取り出す。 */
function faceOf(ttc: Buffer, index: number): Buffer {
  const at = ttc.readUInt32BE(12 + 4 * index);
  const count = ttc.readUInt16BE(at + 4);
  const head = Buffer.alloc(12 + count * 16);
  ttc.copy(head, 0, at, at + 12);
  const body: Buffer[] = [];
  let pos = head.length;
  for (let i = 0; i < count; i++) {
    const r = at + 12 + i * 16;
    const offset = ttc.readUInt32BE(r + 8);
    const length = ttc.readUInt32BE(r + 12);
    ttc.copy(head, 12 + i * 16, r, r + 8);
    head.writeUInt32BE(pos, 12 + i * 16 + 8);
    head.writeUInt32BE(length, 12 + i * 16 + 12);
    const pad = (4 - (length % 4)) % 4;
    body.push(ttc.subarray(offset, offset + length), Buffer.alloc(pad));
    pos += length + pad;
  }
  return Buffer.concat([head, ...body]);
}
