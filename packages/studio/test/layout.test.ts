import { describe, expect, it } from "vitest";
import type { Cast, UiConfig } from "@liminalia/lang";
import type { LayoutSprite } from "../src/protocol.ts";
import { currentValues, dragValues, fieldPaths, hudEdits, hudPreviewLines, hudValues, keepOnStage, keyStep, moveSprite, outsideStage, readHudLine, sameValues, shownRect, spriteValues, unitScale, writeUi } from "../src/client/model/layout.ts";

describe("配置の編集: ドラッグとキーの量から値を出す", () => {
  const message = { x: 60, y: 542, width: 1160, height: 150 };

  it("動かす: メッセージウィンドウは縦横、選択肢は縦だけ", () => {
    expect(dragValues("message", message, { kind: "move" }, 10.4, -5.6)).toEqual({ x: 70, y: 536, width: 1160, height: 150 });
    expect(dragValues("choices", { y: 200, width: 560 }, { kind: "move" }, 30, 12)).toEqual({ y: 212, width: 560 });
  });

  it("大きさ: 右と下の端は大きさだけ、左と上の端は位置も変え、下限で止める", () => {
    expect(dragValues("message", message, { kind: "resize", handle: "se" }, 20, 10)).toEqual({ x: 60, y: 542, width: 1180, height: 160 });
    expect(dragValues("message", message, { kind: "resize", handle: "nw" }, 20, 10)).toEqual({ x: 80, y: 552, width: 1140, height: 140 });
    // 最小サイズ下限（幅 100、高さ 40）に達したら、左端と上端の座標移動もその位置でクランプする
    expect(dragValues("message", message, { kind: "resize", handle: "w" }, 2000, 0)).toEqual({ x: 1120, y: 542, width: 100, height: 150 });
    expect(dragValues("message", message, { kind: "resize", handle: "n" }, 0, 500)).toEqual({ x: 60, y: 652, width: 1160, height: 40 });
  });

  it("選択肢の幅は真ん中を保つので、引いた量の二倍で変わる", () => {
    expect(dragValues("choices", { y: 200, width: 560 }, { kind: "resize", handle: "e" }, 15, 0)).toEqual({ y: 200, width: 590 });
    expect(dragValues("choices", { y: 200, width: 560 }, { kind: "resize", handle: "w" }, 15, 0)).toEqual({ y: 200, width: 530 });
  });

  it("キー: 矢印で 1px、Shift で 10px、⌥ で大きさ（動かせない向きと変えられない大きさは null）", () => {
    expect(keyStep("message", "ArrowRight", false, false)).toEqual({ grab: { kind: "move" }, dx: 1, dy: 0 });
    expect(keyStep("message", "ArrowUp", true, false)).toEqual({ grab: { kind: "move" }, dx: 0, dy: -10 });
    expect(keyStep("message", "ArrowDown", false, true)).toEqual({ grab: { kind: "resize", handle: "s" }, dx: 0, dy: 1 });
    expect(keyStep("message", "ArrowLeft", true, true)).toEqual({ grab: { kind: "resize", handle: "e" }, dx: -10, dy: 0 });
    expect(keyStep("choices", "ArrowLeft", false, false)).toBeNull();
    expect(keyStep("choices", "ArrowUp", false, true)).toBeNull();
    expect(keyStep("name", "ArrowRight", false, true)).toBeNull();
    expect(keyStep("message", "Enter", false, false)).toBeNull();
    // 選択肢ボックスの幅は矢印キー 1 回で 1px（Shift 併用で 10px）増減する
    const step = keyStep("choices", "ArrowRight", true, true)!;
    expect(dragValues("choices", { y: 0, width: 560 }, step.grab, step.dx, step.dy).width).toBe(570);
  });

  it("値を変えたときの枠: 測った矩形からずらす（選択肢の幅は真ん中を保つ）", () => {
    const rect = { x: 100, y: 400, width: 580, height: 75 };
    expect(shownRect("message", rect, message, { ...message, x: 80, width: 1200 }, 2)).toEqual({ x: 110, y: 400, width: 600, height: 75 });
    expect(shownRect("choices", rect, { y: 200, width: 560 }, { y: 220, width: 600 }, 2)).toEqual({ x: 90, y: 410, width: 600, height: 75 });
  });

  it("ページの px から値の単位へ: 文字と枠は基準の大きさの座標、立ち絵は舞台の座標", () => {
    const report = { stage: { x: 0, y: 0, width: 640, height: 360 }, screen: { width: 1920, height: 1080 } };
    expect(unitScale(report, "message")).toBe(2);
    expect(unitScale(report, "sprite")).toBe(3);
    // 縦画面解像度（基準 720×1280）でのスケール換算
    expect(unitScale({ stage: { x: 0, y: 0, width: 360, height: 640 }, screen: { width: 1080, height: 1920 } }, "message")).toBe(2);
  });

  it("変わっていなければ同じとみなす", () => {
    expect(sameValues({ x: 1, y: 2 }, { x: 1.2, y: 2 })).toBe(true);
    expect(sameValues({ x: 1, y: 2 }, { x: 3, y: 2 })).toBe(false);
  });
});

describe("配置の編集: 画面の外へ引けない", () => {
  // ステージ領域（ページ座標 px）とメッセージウィンドウ矩形（下端はステージ下端の 20px 上）
  const stage = { x: 0, y: 0, width: 1280, height: 720 };
  const rect = { x: 60, y: 550, width: 1160, height: 150 };

  it("動かすときは、舞台の端で止める（右下へも左上へも）", () => {
    expect(keepOnStage("message", { kind: "move" }, rect, stage, 0, 300)).toEqual({ dx: 0, dy: 20 });
    expect(keepOnStage("message", { kind: "move" }, rect, stage, -500, -900)).toEqual({ dx: -60, dy: -550 });
    expect(keepOnStage("message", { kind: "move" }, rect, stage, 30, -10)).toEqual({ dx: 30, dy: -10 });
  });

  it("大きさを変えるときは、引いている端だけを舞台の端で止める", () => {
    expect(keepOnStage("message", { kind: "resize", handle: "se" }, rect, stage, 400, 400)).toEqual({ dx: 60, dy: 20 });
    expect(keepOnStage("message", { kind: "resize", handle: "nw" }, rect, stage, -400, -900)).toEqual({ dx: -60, dy: -550 });
    // 上辺を下方向（内側への縮小）へドラッグする際はステージ上端クランプの影響を受けない
    expect(keepOnStage("message", { kind: "resize", handle: "n" }, rect, stage, 0, 100)).toEqual({ dx: 0, dy: 100 });
  });

  it("選択肢の幅は両側へ広がるので、近い方の端で止める", () => {
    const choices = { x: 360, y: 300, width: 560, height: 120 };
    expect(keepOnStage("choices", { kind: "resize", handle: "e" }, choices, stage, 1000, 0)).toEqual({ dx: 360, dy: 0 });
    expect(keepOnStage("choices", { kind: "resize", handle: "w" }, choices, stage, -1000, 0)).toEqual({ dx: -360, dy: 0 });
  });

  it("もう外にはみ出しているものは、内へ戻す向きだけ動かせる。立ち絵は止めない（画面からはみ出して立つことがある）", () => {
    const out = { x: 60, y: 700, width: 1160, height: 150 };
    expect(keepOnStage("message", { kind: "move" }, out, stage, 0, 50)).toEqual({ dx: 0, dy: 0 });
    expect(keepOnStage("message", { kind: "move" }, out, stage, 0, -200)).toEqual({ dx: 0, dy: -200 });
    expect(keepOnStage("sprite", { kind: "move" }, { x: 900, y: 100, width: 400, height: 900 }, stage, 300, 50)).toEqual({ dx: 300, dy: 50 });
  });

  it("舞台の外にはみ出しているかを知らせる（立ち絵は数えない）", () => {
    expect(outsideStage("message", rect, stage)).toBe(false);
    expect(outsideStage("message", { ...rect, y: 821 }, stage)).toBe(true);
    expect(outsideStage("name", { x: -4, y: 10, width: 100, height: 30 }, stage)).toBe(true);
    expect(outsideStage("sprite", { x: 900, y: 100, width: 400, height: 900 }, stage)).toBe(false);
  });
});

describe("配置の編集: ui に書く", () => {
  it("今の値は、ui に書いてある項目を先にし、書いていない項目は測った値", () => {
    const ui: UiConfig = { message: { x: 80 } };
    expect(currentValues({ kind: "message", values: { x: 60, y: 542, width: 1160, height: 150 } }, ui)).toEqual({ x: 80, y: 542, width: 1160, height: 150 });
    expect(currentValues({ kind: "choices", values: { y: 300, width: 560 } }, { choice: { width: 600 } })).toEqual({ y: 300, width: 600 });
  });

  it("メッセージウィンドウは位置と大きさの四つとも書き、ほかの項目は残す", () => {
    const ui: UiConfig = { message: { background: "#000" }, text: { size: 22 } };
    const start = { x: 60, y: 542, width: 1160, height: 150 };
    expect(writeUi(ui, "message", start, { ...start, x: 70 })).toEqual({ message: { background: "#000", x: 70, y: 542, width: 1160, height: 150 }, text: { size: 22 } });
  });

  it("名前欄とクイックメニューは x・y をそろえて書く", () => {
    expect(writeUi({}, "name", { x: 28, y: -22 }, { x: 40, y: -22 })).toEqual({ name: { x: 40, y: -22 } });
    expect(writeUi({ menuBar: { position: "top-left" } }, "menuBar", { x: 64, y: 8 }, { x: 64, y: 20 })).toEqual({ menuBar: { position: "top-left", x: 64, y: 20 } });
  });

  it("顔ウィンドウは動かしたら x・y で置き、大きさは変えたか書いてあるときだけ書く", () => {
    const start = { x: 16, y: -40, width: 180, height: 180 };
    expect(writeUi({}, "face", start, { ...start, y: -30 })).toEqual({ face: { x: 16, y: -30 } });
    expect(writeUi({}, "face", start, { ...start, width: 200 })).toEqual({ face: { width: 200 } });
    expect(writeUi({ face: { height: 160 } }, "face", start, { ...start, width: 200 })).toEqual({ face: { width: 200, height: 180 } });
  });

  it("選択肢は変えた項目だけ書く", () => {
    expect(writeUi({ choice: { size: 20 } }, "choices", { y: 300, width: 560 }, { y: 320, width: 560 })).toEqual({ choice: { size: 20, y: 320 } });
    expect(writeUi({}, "choices", { y: 300, width: 560 }, { y: 300, width: 600 })).toEqual({ choice: { width: 600 } });
  });

  it("ゲームの設定の欄の名前", () => {
    expect(fieldPaths("message")).toEqual(["message.x", "message.y", "message.width", "message.height"]);
    expect(fieldPaths("choices")).toEqual(["choice.y", "choice.width"]);
    expect(fieldPaths("menuBar")).toEqual(["menuBar.x", "menuBar.y"]);
    expect(fieldPaths("sprite")).toEqual([]);
  });
});

describe("配置の編集: 立ち絵の立ち位置を cast に書く", () => {
  const frame = (left: number, top: number) => ({ width: 400, height: 600, positions: { left: { left, top }, center: { left: left + 400, top }, right: { left: left + 800, top } } });
  const make = (): Cast => ({
    a: {
      appearances: {
        default: {
          variants: {
            normal: { image: "a/normal.png", frame: frame(60, 30) },
            // サイズ揃えと微調整オフセットが適用された立ち絵差分
            smile: { image: "a/smile.png", frame: frame(64, 26) },
            plain: { image: "a/plain.png" },
          },
        },
      },
    },
  });
  const sprite: LayoutSprite = { who: "a", appearance: "default", variant: "normal", at: "left", framed: true, natural: { width: 400, height: 600 }, movable: true };
  const screen = { width: 1280, height: 720 };

  it("動かした差分は動かした先に、ほかの差分も同じだけずらす（ほかの立ち位置はそのまま）", () => {
    const cast = make();
    expect(moveSprite(cast, sprite, { x: 60, y: 30 }, { x: 110, y: 20 }, screen)).toBe(true);
    const v = cast.a!.appearances.default!.variants;
    expect(v.normal!.frame!.positions!.left).toEqual({ left: 110, top: 20 });
    expect(v.smile!.frame!.positions!.left).toEqual({ left: 114, top: 16 });
    expect(v.normal!.frame!.positions!.center).toEqual({ left: 460, top: 30 });
    // frame 設定を持たない立ち絵差分は未変更のまま維持する
    expect(v.plain!.frame).toBeUndefined();
  });

  it("動かした差分に枠が無ければ、今の見え方の枠を作ってから動かす", () => {
    const cast = make();
    const plain: LayoutSprite = { ...sprite, variant: "plain", framed: false, natural: { width: 300, height: 500 }, at: "center" };
    const from = { x: 490, y: 220 };
    expect(moveSprite(cast, plain, from, { x: 500, y: 220 }, screen)).toBe(true);
    const f = cast.a!.appearances.default!.variants.plain!.frame!;
    expect(f).toMatchObject({ width: 300, height: 500 });
    expect(f.positions!.center).toEqual({ left: 500, top: 220 });
    expect(f.positions!.left).toEqual({ left: 490, top: 220 });
  });

  it("動かしていなければ書かない。今の値は cast の立ち位置（無い名前は center）", () => {
    const cast = make();
    expect(moveSprite(cast, sprite, { x: 60, y: 30 }, { x: 60, y: 30 }, screen)).toBe(false);
    expect(spriteValues(cast, sprite, { x: 0, y: 0 })).toEqual({ x: 60, y: 30 });
    expect(spriteValues(cast, { ...sprite, at: "far" }, { x: 0, y: 0 })).toEqual({ x: 460, y: 30 });
    expect(spriteValues(cast, { ...sprite, variant: "plain" }, { x: 490, y: 220 })).toEqual({ x: 490, y: 220 });
  });
});

describe("配置の編集: 常駐の表示（@hud-button・@hud-text の行）", () => {
  const lines = [
    readHudLine("start", 3, "@hud-button notebook image=ui/notebook.png x=1180 y=20 call=#open show-if=(game.has && (game.day > 1))")!,
    readHudLine("start", 9, '  @hud-text day text="{= game.day} 日目" x=40 y=30')!,
    // 同名の HUD 要素を同一座標および別座標で再配置している行
    readHudLine("chapter2", 1, "@hud-button notebook image=ui/notebook.png x=1180 y=20 call=#open")!,
    readHudLine("chapter3", 1, "@hud-button notebook image=ui/notebook.png x=40 y=600 width=64 call=#open")!,
  ];

  it("行を読む（名前は名前なしのパラメータか name=、位置と大きさは数で書いたものだけ）", () => {
    expect(lines[0]).toMatchObject({ kind: "button", name: "notebook", x: 1180, y: 20 });
    expect(lines[1]).toMatchObject({ kind: "text", name: "day", x: 40, y: 30 });
    const clock = readHudLine("a", 1, "@hud-text name=clock text=x x=(game.px)");
    expect([clock?.name, clock?.x]).toEqual(["clock", undefined]);
    expect(readHudLine("a", 1, "@hud-button-off notebook")).toBeNull();
    expect(readHudLine("a", 1, "アカリ「@hud-button の話」")).toBeNull();
  });

  it("今の値は名前ごとの最初の行（大きさは書いていなければ測った値）", () => {
    expect(hudValues(lines, "hudButton", "notebook", { x: 0, y: 0, width: 80, height: 40 })).toEqual({ x: 1180, y: 20, width: 80, height: 40 });
    expect(hudValues(lines, "hudText", "day", { x: 0, y: 0 })).toEqual({ x: 40, y: 30 });
  });

  it("動かしたら、同じ名前で同じ所に置いている行をすべて書き換え、別の所の行はそのまま", () => {
    const edits = hudEdits(lines, "hudButton", "notebook", { x: 1180, y: 20, width: 80, height: 40 }, { x: 1150, y: 24, width: 80, height: 40 });
    expect(edits.map((e) => [e.line.file, e.args])).toEqual([
      ["start", { x: "1150", y: "24" }],
      ["chapter2", { x: "1150", y: "24" }],
    ]);
    // サイズ（width / height）を変更した場合は該当パラメータも出力する
    expect(hudEdits(lines, "hudButton", "notebook", { x: 1180, y: 20, width: 80, height: 40 }, { x: 1180, y: 20, width: 96, height: 40 })[0]!.args).toEqual({ x: "1180", y: "20", width: "96" });
  });

  it("プレビューには名前ごとに一行、出す条件を外して出す（入れ子の括弧の式も）", () => {
    expect(hudPreviewLines(lines)).toEqual(["@hud-button notebook image=ui/notebook.png x=1180 y=20 call=#open", '@hud-text day text="{= game.day} 日目" x=40 y=30']);
  });
});
