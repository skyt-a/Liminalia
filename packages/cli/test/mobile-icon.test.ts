import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeAndroidIcons } from "../src/mobile/android.ts";
import { androidIcons, decodePng, edgeColor, encodePng, fitSquare, iosIconPng, parseColor, type Rgba } from "../src/mobile/icon.ts";
import { createIosProject } from "../src/mobile/ios.ts";

/** モバイル版のアイコン生成（iOS 向けの透過なし 1024×1024 アスペクト比維持リサイズ、Android 向けアダプティブアイコン）。 */

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "liminalia-icon-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** 指定した単色 RGBA で塗りつぶした w×h 画像を生成する。 */
function solid(w: number, h: number, rgba: [number, number, number, number]): Rgba {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
  return { width: w, height: h, data };
}
const at = (img: Rgba, x: number, y: number) => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];
/** PNG のカラータイプ（IHDR チャンクの 10 バイト目）を返す。 */
const colorType = (png: Buffer) => png[25];

/** パレット付きの 2-bit インデックスカラー PNG（インデックス 0 は透過）を生成する。 */
function palettePng(): Buffer {
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, "latin1");
    return Buffer.concat([head, body, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(4, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 2;
  ihdr[9] = 3;
  // 1 行 4 ピクセル（パレットインデックス 0, 1, 2, 3）= 0b00011011
  const raw = Buffer.from([0, 0b00011011]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("PLTE", Buffer.from([0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255])), chunk("tRNS", Buffer.from([0])), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

describe("アイコンの画像", () => {
  it("PNG を開いて書き直す（RGBA、色番号の表と透明、元のサイトのアイコン）", () => {
    const img = solid(3, 2, [10, 20, 30, 128]);
    expect(decodePng(encodePng(img))).toEqual(img);
    expect(at(decodePng(palettePng())!, 0, 0)).toEqual([0, 0, 0, 0]);
    expect(at(decodePng(palettePng())!, 3, 0)).toEqual([0, 0, 255, 255]);
    const brand = decodePng(readFileSync(resolve(import.meta.dirname, "../../../site/public/brand/icon-256.png")));
    expect(brand && [brand.width, brand.height]).toEqual([256, 256]);
    expect(decodePng(Buffer.from("not a png"))).toBeNull();
    expect(parseColor("#abc")).toEqual([0xaa, 0xbb, 0xcc]);
    expect(parseColor("red")).toBeNull();
  });

  it("iOS: 1024×1024 の透明の無い PNG。正方形でなければ引き伸ばさずに収め、余白は縁の色（書けば build.iconBackground）で埋める", () => {
    const wide = solid(200, 100, [200, 50, 50, 255]);
    const png = iosIconPng(wide);
    expect(colorType(png)).toBe(2);
    const out = decodePng(png)!;
    expect([out.width, out.height]).toEqual([1024, 1024]);
    // 横長画像は引き伸ばさず中央に配置し、上下の余白（上部 1/4 を含む）を端の色または指定色で埋める
    expect(at(out, 512, 512)).toEqual([200, 50, 50, 255]);
    expect(at(out, 512, 100)).toEqual([200, 50, 50, 255]);
    expect(at(decodePng(iosIconPng(wide, "#000000"))!, 512, 100)).toEqual([0, 0, 0, 255]);
    expect(at(decodePng(iosIconPng(wide, "#000000"))!, 512, 512)).toEqual([200, 50, 50, 255]);
    // 画像の端が透過している場合は透過部分を白で塗りつぶす
    const clear = iosIconPng(solid(64, 64, [0, 0, 255, 0]));
    expect(at(decodePng(clear)!, 0, 0)).toEqual([255, 255, 255, 255]);
  });

  it("Android: 適応アイコンの前景は 432px の中央に収め（透明なアイコンは安全な範囲に小さく）、地はアイコンの縁の色", () => {
    const opaque = androidIcons(solid(100, 100, [0, 128, 255, 255]));
    expect(opaque.background).toBe("#0080ff");
    const fg = decodePng(opaque.foreground)!;
    expect([fg.width, fg.height]).toEqual([432, 432]);
    // 表示領域（72dp = 288px）内に収め、外側は透過にする
    expect(at(fg, 216, 216)[3]).toBe(255);
    expect(at(fg, 72 + 1, 216)[3]).toBe(255);
    expect(at(fg, 70, 216)[3]).toBe(0);
    // 透過背景のロゴ画像はセーフゾーン（66dp = 264px）内に収め、背景レイヤーを白にする
    const logo = solid(100, 100, [0, 0, 0, 0]);
    for (let y = 20; y < 80; y++) for (let x = 20; x < 80; x++) logo.data.set([255, 0, 0, 255], (y * 100 + x) * 4);
    const t = androidIcons(logo);
    expect(t.background).toBe("#ffffff");
    expect(edgeColor(logo)).toBeNull();
    const tf = decodePng(t.foreground)!;
    expect(at(tf, 216, 216)).toEqual([255, 0, 0, 255]);
    expect(decodePng(t.legacy)!.width).toBe(192);
    expect(fitSquare(solid(10, 20, [1, 2, 3, 255]), 40, 1, null).width).toBe(40);
  });

  it("Android の資源: mipmap-anydpi-v26 の適応アイコンと地の色、古い端末向けのアイコン", () => {
    const icon = join(dir, "icon.png");
    writeFileSync(icon, encodePng(solid(64, 64, [10, 200, 30, 255])));
    const res = join(dir, "res");
    writeAndroidIcons(icon, res, "#123456");
    expect(readFileSync(join(res, "mipmap-anydpi-v26", "ic_launcher.xml"), "utf8")).toContain('<foreground android:drawable="@mipmap/ic_launcher_foreground" />');
    expect(readFileSync(join(res, "values", "ic_launcher.xml"), "utf8")).toContain('<color name="ic_launcher_background">#123456</color>');
    expect(existsSync(join(res, "mipmap-xxxhdpi", "ic_launcher_foreground.png"))).toBe(true);
    expect(decodePng(readFileSync(join(res, "mipmap-xxxhdpi", "ic_launcher.png")))!.width).toBe(192);
  });

  it("iOS のプロジェクトに、透明の無い 1024×1024 のアイコンを入れる", () => {
    const icon = join(dir, "icon.png");
    writeFileSync(icon, encodePng(solid(300, 200, [0, 0, 0, 0])));
    const web = join(dir, "web");
    mkdirSync(web);
    createIosProject({ web, dir: join(dir, "proj"), appId: "com.example.game", title: "G", version: "1.0.0", build: 1, landscape: true, icon, iconBackground: "#202020" });
    const png = readFileSync(join(dir, "proj", "App", "Assets.xcassets", "AppIcon.appiconset", "icon.png"));
    expect(colorType(png)).toBe(2);
    const out = decodePng(png)!;
    expect([out.width, out.height]).toEqual([1024, 1024]);
    expect(at(out, 0, 0)).toEqual([32, 32, 32, 255]);
  });
});
