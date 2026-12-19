import { describe, expect, it, vi } from "vitest";
import { pickedContextNote, withPickedContext } from "../src/client/model/pick-info.ts";
import { PICK_MAX_ELEMENTS, PICK_NAME_MAX, PICK_SOURCE_MAX, PLAY_OFFER_MAX, PLAY_OFFER_TEXT_MAX, parseSource, pickBox, pickDetail, pickDetailLabels, pickKey, pickLabels, pickNamed, pickReply, playOffered, unit } from "@liminalia/editor/pick";
import { createPickController, type PickHost, type Picked } from "../src/client/model/pick.ts";

/**
 * プレビュー要素インスペクト（ピック）連携（packages/editor/src/pick.ts と Studio 側 client/model/pick.ts）のテスト。
 * ゲームオリジン（プレイヤー iframe）から届く postMessage は任意スクリプトから送信可能な非信頼入力として扱い、
 * スキーマ、文字列長、要素数、送信元 Window とオリジン、ピック待機中状態、および既知のシナリオファイルと行番号範囲を厳格に検証する。
 */

const ORIGIN = "http://127.0.0.1:20432";
const LABELS = { message: "メッセージウィンドウ", background: "背景", sprite: "立ち絵", choice: "選択肢" };

function setup(over: Partial<PickHost> = {}) {
  const frame = { postMessage: vi.fn() } as unknown as Window;
  const other = { postMessage: vi.fn() } as unknown as Window;
  const picked: Picked[] = [];
  let changes = 0;
  // ワークスペースが認識しているシナリオは start（30 行）と epilogue（5 行）のみとする
  const ctl = createPickController({ frame: () => frame, origin: ORIGIN, labels: LABELS, lines: (f) => ({ start: 30, epilogue: 5 })[f as "start"] ?? null, picked: (p) => picked.push(p), changed: () => void changes++, ...over });
  const send = (data: unknown, o: { source?: Window; origin?: string } = {}) => ctl.receive({ source: o.source ?? frame, origin: o.origin ?? ORIGIN, data });
  return { ctl, frame, other, picked, send, posted: () => (frame.postMessage as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as { type: string }), changes: () => changes };
}

describe("知らせの形（pickReply）", () => {
  it("決まった形のものだけを読み、余計な項目は捨てる", () => {
    expect(pickReply({ type: "liminalia:pick-result", element: { source: "start:63", kind: "message", extra: "x" }, more: 1 })).toEqual({ type: "liminalia:pick-result", element: { source: "start:63", kind: "message" } });
    expect(pickReply({ type: "liminalia:pick-result", element: null })).toEqual({ type: "liminalia:pick-result", element: null });
    expect(pickReply({ type: "liminalia:pick-hovered", element: { source: "a/b:1", kind: "sprite" } })).toEqual({ type: "liminalia:pick-hovered", element: { source: "a/b:1", kind: "sprite" } });
    expect(pickReply({ type: "liminalia:pick-ended" })).toEqual({ type: "liminalia:pick-ended" });
  });

  it("形の違うもの、長すぎるもの、種類の違うものは読まない", () => {
    for (const bad of [null, undefined, "x", 1, [], {}, { type: "liminalia:pick-result" }, { type: "liminalia:pick-result", element: "start:1" }, { type: "liminalia:other" }, { type: "liminalia:pick-result", element: { source: "start:1", kind: "script" } }, { type: "liminalia:pick-result", element: { source: "start:1", kind: 1 } }]) {
      expect(pickReply(bad), JSON.stringify(bad)).toBeNull();
    }
    for (const source of ["start", "start:", ":5", "start:0", "start:-1", "start:1.5", "start:abc", "start:1234567", `${"a".repeat(PICK_SOURCE_MAX)}:1`, 5, null]) {
      expect(parseSource(source), String(source)).toBeNull();
      expect(pickReply({ type: "liminalia:pick-result", element: { source, kind: "message" } }), String(source)).toBeNull();
    }
    expect(parseSource("part1/chapter:42")).toEqual({ file: "part1/chapter", line: 42 });
  });

  it("要素の一覧は数を区切り、形の違う項目は、その項目だけ捨てる", () => {
    const many = Array.from({ length: PICK_MAX_ELEMENTS + 20 }, (_, i) => ({ source: `start:${i + 1}`, kind: "sprite" }));
    expect((pickReply({ type: "liminalia:pick-elements", elements: many }) as { elements: unknown[] }).elements).toHaveLength(PICK_MAX_ELEMENTS);
    expect(pickReply({ type: "liminalia:pick-elements", elements: [{ source: "start:1", kind: "message" }, { source: "bad", kind: "message" }, null, { source: "start:2", kind: "choice" }] })).toEqual({
      type: "liminalia:pick-elements",
      elements: [{ source: "start:1", kind: "message" }, { source: "start:2", kind: "choice" }],
    });
    expect(pickReply({ type: "liminalia:pick-elements", elements: "x" })).toBeNull();
  });

  it("座標は 0 から 1 の数だけ。種類の名前は長さを区切る", () => {
    for (const ok of [0, 0.5, 1]) expect(unit(ok)).toBe(true);
    for (const bad of [-0.1, 1.1, Number.NaN, Infinity, "0.5", null, undefined]) expect(unit(bad)).toBe(false);
    const labels = pickLabels({ message: "あ".repeat(200), background: 5, sprite: "立ち絵" });
    expect(labels.message).toHaveLength(40);
    expect(labels).toMatchObject({ background: "", sprite: "立ち絵", choice: "" });
  });
});

describe("制作画面の側の取りまとめ", () => {
  it("指すを始めると、プレイヤーへ名札の言葉を送る。送り先はゲームのオリジンだけ", () => {
    const t = setup();
    t.ctl.start();
    expect(t.posted()).toEqual([{ type: "liminalia:pick-start", labels: LABELS }]);
    expect((t.frame.postMessage as ReturnType<typeof vi.fn>).mock.calls[0]![1]).toBe(ORIGIN);
    expect(t.ctl.active()).toBe(true);
  });

  it("指す待ちでないあいだは、何が届いても扱わない（指した知らせも、一覧も）", () => {
    const t = setup();
    expect(t.send({ type: "liminalia:pick-result", element: { source: "start:5", kind: "message" } })).toBe(false);
    expect(t.picked).toEqual([]);
    t.ctl.start();
    t.ctl.stop();
    expect(t.send({ type: "liminalia:pick-result", element: { source: "start:5", kind: "message" } })).toBe(false);
    expect(t.send({ type: "liminalia:pick-elements", elements: [{ source: "start:5", kind: "message" }] })).toBe(false);
    expect(t.picked).toEqual([]);
    expect(t.ctl.elements()).toEqual([]);
  });

  it("送り元の枠が違う、オリジンが違うものは扱わない（枠は、プレビューの枠だけ）", () => {
    const t = setup();
    t.ctl.start();
    const result = { type: "liminalia:pick-result", element: { source: "start:5", kind: "message" } };
    // 別ウィンドウ（未知の Window 参照）からゲームオリジン名義で送信されたメッセージを拒否する
    expect(t.send(result, { source: t.other })).toBe(false);
    // 同一 iframe からでも Studio オリジンや外部オリジンから送信されたメッセージを拒否する
    expect(t.send(result, { origin: "http://127.0.0.1:20431" })).toBe(false);
    expect(t.send(result, { origin: "https://example.com" })).toBe(false);
    expect(t.picked).toEqual([]);
    // プレビュー iframe が存在しない場合はメッセージを拒否する
    const none = setup({ frame: () => null });
    none.ctl.start();
    expect(none.ctl.receive({ source: null, origin: ORIGIN, data: result })).toBe(false);
  });

  it("知らないファイル、行の外、形の違う場所は、指したことにならない。実在する場所だけが、対象になる", () => {
    const t = setup();
    t.ctl.start();
    for (const source of ["secret:1", "../start:1", "start:31", "epilogue:6", "start:0", "start:99999", "start"]) {
      t.send({ type: "liminalia:pick-result", element: { source, kind: "message" } });
    }
    expect(t.picked).toEqual([]);
    expect(t.ctl.active()).toBe(true);
    t.send({ type: "liminalia:pick-result", element: { source: "start:30", kind: "sprite" } });
    expect(t.picked).toEqual([{ file: "start", line: 30, kind: "sprite" }]);
    // 要素が確定したらピック待機モードを終了し、プレイヤー側へ pick-stop を通知する
    expect(t.ctl.active()).toBe(false);
    expect(t.posted().at(-1)).toEqual({ type: "liminalia:pick-stop" });
  });

  it("要素の一覧は、知っている場所のものだけを残す（数は pickReply が区切る）。指せる要素が無い所を押しても、待ち続ける", () => {
    const t = setup();
    t.ctl.start();
    t.send({ type: "liminalia:pick-elements", elements: [{ source: "start:5", kind: "message" }, { source: "secret:1", kind: "background" }, { source: "epilogue:9", kind: "sprite" }, { source: "epilogue:2", kind: "choice" }] });
    expect(t.ctl.elements()).toEqual([{ file: "start", line: 5, kind: "message" }, { file: "epilogue", line: 2, kind: "choice" }]);
    t.send({ type: "liminalia:pick-result", element: null });
    expect(t.ctl.active()).toBe(true);
    // 候補一覧に含まれない要素は選択できず、一覧に含まれる要素のみ選択できる
    t.ctl.choose({ file: "start", line: 9, kind: "message" });
    expect(t.picked).toEqual([]);
    t.ctl.choose({ file: "start", line: 5, kind: "message" });
    expect(t.picked).toEqual([{ file: "start", line: 5, kind: "message" }]);
  });

  it("プレイヤーの側で指すを抜けたら、こちらも抜ける。座標は 0 から 1 だけを送る", () => {
    const t = setup();
    t.ctl.start();
    t.ctl.hover({ x: 0.25, y: 0.5 });
    t.ctl.hover({ x: 2, y: 0.5 });
    t.ctl.click({ x: Number.NaN, y: 0.5 });
    t.ctl.click({ x: 0.1, y: 0.9 });
    expect(t.posted()).toEqual([
      { type: "liminalia:pick-start", labels: LABELS },
      { type: "liminalia:pick-hover", at: { x: 0.25, y: 0.5 } },
      { type: "liminalia:pick-hover", at: null },
      { type: "liminalia:pick-at", x: 0.1, y: 0.9 },
    ]);
    t.send({ type: "liminalia:pick-ended" });
    expect(t.ctl.active()).toBe(false);
    // ピックモード終了後はホバー座標の送信も行わない
    t.ctl.hover({ x: 0.5, y: 0.5 });
    expect(t.posted().filter((m) => m.type === "liminalia:pick-hover")).toHaveLength(2);
  });

  it("作品のスクリプトが送りうる、ほかの知らせでは何も起こらない（書き込みや移動の口にならない）", () => {
    const t = setup();
    t.ctl.start();
    const before = t.posted().length;
    for (const data of [{ type: "liminalia:stage-key", key: "s", metaKey: true }, { type: "liminalia:pick-start", labels: LABELS }, { type: "liminalia:pick-at", x: 0.5, y: 0.5 }, { type: "liminalia:agent-send", prompt: "x" }, { type: "liminalia:pick-elements", elements: { length: 1e9 } }, "liminalia:pick-result"]) {
      expect(t.send(data), JSON.stringify(data)).toBe(false);
    }
    expect(t.posted()).toHaveLength(before);
    expect(t.picked).toEqual([]);
    expect(t.ctl.active()).toBe(true);
  });
});

describe("出した行の印の無い要素（種類と名前で届く、背景と立ち絵）", () => {
  it("形: 背景か立ち絵で、名前が空でなく、長すぎないものだけを読む", () => {
    expect(pickReply({ type: "liminalia:pick-result", element: { kind: "sprite", name: "アカリ", extra: 1 } })).toEqual({ type: "liminalia:pick-result", element: { kind: "sprite", name: "アカリ" } });
    expect(pickReply({ type: "liminalia:pick-hovered", element: { kind: "background", name: "hill_dusk.webp" } })).toEqual({ type: "liminalia:pick-hovered", element: { kind: "background", name: "hill_dusk.webp" } });
    for (const bad of [{ kind: "message", name: "x" }, { kind: "choice", name: "x" }, { kind: "sprite", name: "" }, { kind: "sprite", name: "あ".repeat(PICK_NAME_MAX + 1) }, { kind: "sprite", name: 3 }, { kind: "sprite" }, { kind: "layer", name: "x" }]) {
      expect(pickReply({ type: "liminalia:pick-result", element: bad }), JSON.stringify(bad)).toBeNull();
      expect(pickNamed(bad), JSON.stringify(bad)).toBeNull();
    }
    // 有効な source（行参照）があれば行指定要素として採用し（name は破棄）、source が不正なら name があっても拒否する
    expect(pickReply({ type: "liminalia:pick-result", element: { source: "start:3", kind: "sprite", name: "アカリ" } })).toEqual({ type: "liminalia:pick-result", element: { source: "start:3", kind: "sprite" } });
    expect(pickReply({ type: "liminalia:pick-result", element: { source: "bad", kind: "sprite", name: "アカリ" } })).toBeNull();
    // 要素一覧では行参照ベースの要素と名前ベースの要素を混在させて受け取れる（空名の不正要素は除外）
    expect(pickReply({ type: "liminalia:pick-elements", elements: [{ source: "start:5", kind: "message" }, { kind: "sprite", name: "アカリ" }, { kind: "sprite", name: "" }] })).toEqual({
      type: "liminalia:pick-elements",
      elements: [{ source: "start:5", kind: "message" }, { kind: "sprite", name: "アカリ" }],
    });
    expect(pickKey({ kind: "sprite", name: "アカリ" })).not.toBe(pickKey({ source: "アカリ:1", kind: "sprite" }));
  });

  it("引く口（named）の無い所では、名前だけの要素を捨てる（指したことにならない）", () => {
    const t = setup();
    t.ctl.start();
    t.send({ type: "liminalia:pick-elements", elements: [{ source: "start:5", kind: "message" }, { kind: "sprite", name: "アカリ" }] });
    expect(t.ctl.elements()).toEqual([{ file: "start", line: 5, kind: "message" }]);
    t.send({ type: "liminalia:pick-result", element: { kind: "sprite", name: "アカリ" } });
    expect(t.picked).toEqual([]);
    expect(t.ctl.active()).toBe(true);
  });

  it("行と名前は、制作画面が自分の状態から引く。状態に無い名前は、指したことにならない", () => {
    const asked: unknown[] = [];
    // Studio 側のステージ状態: 現在行に表示されているのは 3 行目で登場したアカリと 1 行目の背景のみ
    const named: PickHost["named"] = (e) => {
      asked.push(e);
      if (e.kind === "sprite" && e.name === "アカリ") return { file: "start", line: 3, kind: "sprite", name: "アカリ" };
      if (e.kind === "background" && e.name === "hill_dusk.webp") return { file: "start", line: 1, kind: "background", name: "hill_dusk.webp" };
      return null;
    };
    const missed = vi.fn();
    const t = setup({ named, keep: true, missed });
    t.ctl.start();
    t.send({ type: "liminalia:pick-elements", elements: [{ kind: "background", name: "hill_dusk.webp" }, { kind: "sprite", name: "アカリ" }, { kind: "sprite", name: "ソウ" }] });
    expect(t.ctl.elements()).toEqual([{ file: "start", line: 1, kind: "background", name: "hill_dusk.webp" }, { file: "start", line: 3, kind: "sprite", name: "アカリ" }]);
    t.send({ type: "liminalia:pick-hovered", element: { kind: "sprite", name: "アカリ" } });
    expect(t.ctl.hovered()).toEqual({ file: "start", line: 3, kind: "sprite", name: "アカリ" });
    // 現在のステージ状態に存在しない名前（ユーザースクリプトから偽装送信され得る値）は無視する
    t.send({ type: "liminalia:pick-result", element: { kind: "sprite", name: "ソウ" } });
    t.send({ type: "liminalia:pick-result", element: { kind: "sprite", name: "../../secret" } });
    expect(t.picked).toEqual([]);
    expect(missed).toHaveBeenCalledTimes(2);
    t.send({ type: "liminalia:pick-result", element: { kind: "sprite", name: "アカリ" } });
    expect(t.picked).toEqual([{ file: "start", line: 3, kind: "sprite", name: "アカリ" }]);
    // ハイライト枠表示（pick-mark）では、行情報を持たない要素は種別と名前で指定し、行参照要素は従来どおり source で指定する
    t.ctl.mark(t.picked[0]!);
    expect(t.posted().at(-1)).toEqual({ type: "liminalia:pick-mark", source: null, named: { kind: "sprite", name: "アカリ" } });
    t.ctl.mark({ file: "start", line: 5, kind: "message" });
    expect(t.posted().at(-1)).toEqual({ type: "liminalia:pick-mark", source: "start:5" });
    t.ctl.mark(null);
    expect(t.posted().at(-1)).toEqual({ type: "liminalia:pick-mark", source: null });
    // 候補一覧からの選択時も要素名（name）まで一致する項目のみ受理する
    t.ctl.choose({ file: "start", line: 3, kind: "sprite" });
    expect(t.picked).toHaveLength(1);
    t.ctl.choose({ file: "start", line: 3, kind: "sprite", name: "アカリ" });
    expect(t.picked).toHaveLength(2);
  });
});

describe("案の比較の、枠が出している選択肢の知らせ（playOffered）", () => {
  it("決まった形の文の並びだけを読む。数と長さを区切り、文字でない項目と空の文は捨て、前後の空白を除く", () => {
    expect(playOffered({ type: "liminalia:play-offered", options: ["また来ます", " 帰ります ", "", "  ", null, 5, { a: 1 }] })).toEqual(["また来ます", "帰ります"]);
    expect(playOffered({ type: "liminalia:play-offered", options: [] })).toEqual([]);
    const many = playOffered({ type: "liminalia:play-offered", options: Array.from({ length: PLAY_OFFER_MAX + 8 }, (_, i) => `選択肢 ${i}`) })!;
    expect(many).toHaveLength(PLAY_OFFER_MAX);
    expect(playOffered({ type: "liminalia:play-offered", options: ["あ".repeat(PLAY_OFFER_TEXT_MAX + 50)] })![0]).toHaveLength(PLAY_OFFER_TEXT_MAX);
  });

  it("形の違うもの、ほかの種類の知らせは読まない", () => {
    for (const bad of [null, undefined, "x", 1, [], {}, { type: "liminalia:play-offered" }, { type: "liminalia:play-offered", options: "また来ます" }, { type: "liminalia:play-offered", options: { length: 1e9 } }, { type: "liminalia:pick-result", options: ["x"] }, { type: "liminalia:play-step", choose: "x" }]) {
      expect(playOffered(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe("プレビュー選択コンテキストの整形（pickedContextNote / withPickedContext）", () => {
  it("選択要素・場所・画面状態・変数・スクリーンショットを構造化テキストにまとめる", () => {
    const note = pickedContextNote({
      kindLabel: "立ち絵",
      name: "アカリ",
      path: "scenario/start.lim",
      line: 23,
      lineText: "  @chara アカリ smile center  ",
      situation: {
        background: "room.png",
        sprites: ["アカリ"],
        bgm: "theme.ogg",
        variables: [{ path: "game.score", value: "2" }],
      },
      shotPath: "exports/shots/start-23.png",
    });
    expect(note).toBe(
      [
        "プレビューで選択した要素:",
        "- 要素: 立ち絵 アカリ",
        "- 場所: scenario/start.lim 23 行目",
        "- 対象行: @chara アカリ smile center",
        "- 画面状態: 背景 room.png、立ち絵 アカリ、BGM theme.ogg",
        "- 変数: game.score = 2",
        "- スクリーンショット: exports/shots/start-23.png",
      ].join("\n"),
    );
    expect(withPickedContext("もう少し左へ寄せてください", note)).toBe(`もう少し左へ寄せてください\n\n---\n${note}`);
    expect(withPickedContext("そのまま", null)).toBe("そのまま");
  });
});

describe("細かい DOM 要素の検出と矩形範囲（pickDetail / pickBox）", () => {
  it("pickDetail と pickBox の形を確かめ、pickReply に detail を通す", () => {
    expect(pickDetail({ kind: "name", name: " アカリ\n" })).toEqual({ kind: "name", name: "アカリ" });
    expect(pickDetail({ kind: "menu", name: "Q.SAVE" })).toEqual({ kind: "menu", name: "Q.SAVE" });
    expect(pickDetail({ kind: "ui" })).toEqual({ kind: "ui" });
    expect(pickDetail({ kind: "unknown", name: "x" })).toBeNull();
    expect(pickDetail({ kind: "menu", name: 123 })).toBeNull();

    expect(pickBox({ x: 0.1, y: 0.2, width: 0.4, height: 0.3 })).toEqual({ x: 0.1, y: 0.2, width: 0.4, height: 0.3 });
    expect(pickBox({ x: 0.8, y: 0.8, width: 0.5, height: 0.5 })).toEqual({ x: 0.8, y: 0.8, width: 0.2, height: 0.2 });
    for (const bad of [null, { x: 0, y: 0, width: 0, height: 0.2 }, { x: -0.1, y: 0, width: 0.2, height: 0.2 }, { x: 0.1, y: 0.1, width: 0.2 }]) {
      expect(pickBox(bad)).toBeNull();
    }

    expect(pickReply({ type: "liminalia:pick-result", element: null, detail: { kind: "menu", name: "AUTO" } })).toEqual({
      type: "liminalia:pick-result",
      element: null,
      detail: { kind: "menu", name: "AUTO" },
    });
    expect(pickReply({ type: "liminalia:pick-result", element: null, detail: { kind: "invalid" } })).toBeNull();

    const dl = pickDetailLabels({ name: "名前欄", menu: "メニュー" }, LABELS);
    expect(dl).toMatchObject({ message: "メッセージウィンドウ", name: "名前欄", menu: "メニュー", ui: "" });
  });

  it("detail モードで pick-box を送り、detailPicked で要素と詳細を受ける", () => {
    const received: { p: Picked | null; d: unknown }[] = [];
    const t = setup({
      detail: true,
      detailLabels: { name: "名前欄", menu: "メニュー" },
      keep: true,
      detailPicked: (p, d) => received.push({ p, d }),
    });
    t.ctl.start();
    expect(t.posted()[0]).toEqual({ type: "liminalia:pick-start", labels: LABELS, detail: true, detailLabels: { name: "名前欄", menu: "メニュー" } });
    t.ctl.box({ x: 0.1, y: 0.2, width: 0.3, height: 0.2 });
    expect(t.posted().at(-1)).toEqual({ type: "liminalia:pick-box", box: { x: 0.1, y: 0.2, width: 0.3, height: 0.2 } });
    t.send({ type: "liminalia:pick-result", element: null, detail: { kind: "menu", name: "Q.SAVE" } });
    expect(received).toEqual([{ p: null, d: { kind: "menu", name: "Q.SAVE" } }]);
  });
});
