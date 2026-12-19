import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pageKeys, parse, textHash } from "@liminalia/lang";
import { loadProject, type Project } from "@liminalia/project";
import { applyReview, attachReviewShot, cleanStageMark, feedbackShot, importFeedback, listReviews, moveReviewLines, relocateReviewLines, renameReviewFile, REVIEWS_DIR } from "../src/server/reviews.ts";
import { writeStudioState } from "../src/server/studio-state.ts";
import { locateReview, openReviews, placeReviews } from "../src/model/reviews.ts";
import type { ReviewThread } from "../src/protocol.ts";

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");

describe("レビューのコメントの行を探す", () => {
  const thread = (line: number, text: string): Pick<ReviewThread, "line" | "text" | "hash"> => ({ line, text, hash: textHash(text) });
  const lines = ["# a", "一行目。", "@bg room.png", "二行目の本文。", "三行目。"];

  it("同じ行・動いた行（中身のハッシュ）・書き換えた行（似ている行）・見つからない行", () => {
    expect(locateReview(thread(4, "二行目の本文。"), lines)).toEqual({ line: 4, to: 4, exact: true });
    expect(locateReview(thread(2, "二行目の本文。"), lines)).toEqual({ line: 4, to: 4, exact: true });
    expect(locateReview(thread(4, "二行目の本文だよ。"), lines)).toEqual({ line: 4, to: 4, exact: false });
    expect(locateReview(thread(4, "まったく別の文"), lines)).toBeNull();
  });

  it("範囲に付けたものは最後の行も探し、見つからなければ付けたときの行の数だけ後ろまで", () => {
    const range = (line: number, text: string, end: number, endText: string) => ({ ...thread(line, text), end: { line: end, text: endText, hash: textHash(endText) } });
    expect(locateReview(range(2, "一行目。", 4, "二行目の本文。"), lines)).toEqual({ line: 2, to: 4, exact: true });
    // 範囲の途中に新しい行が挿入された場合は終端行が追従する
    expect(locateReview(range(2, "一行目。", 4, "二行目の本文。"), ["# a", "一行目。", "足した行", "@bg room.png", "二行目の本文。"])).toEqual({ line: 2, to: 5, exact: true });
    // 範囲の末尾行が削除された場合は exact: false として元の行番号範囲を返す
    expect(locateReview(range(2, "一行目。", 4, "消した行"), lines)).toEqual({ line: 2, to: 4, exact: false });
  });

  it("同じ中身の行が幾つもあれば、元の行に近いもの", () => {
    const twice = ["同じ。", "a", "b", "c", "同じ。"];
    expect(locateReview(thread(4, "同じ。"), twice)).toEqual({ line: 5, to: 5, exact: true });
    expect(locateReview(thread(2, "同じ。"), twice)).toEqual({ line: 1, to: 1, exact: true });
  });

  it("ファイルのスレッドを行ごとにまとめ、未解決を数える", () => {
    const t = (id: string, file: string, line: number, text: string, resolved = false): ReviewThread => ({ id, file, line, text, hash: textHash(text), resolved, comments: [] });
    const all = [t("a", "start", 4, "二行目の本文。"), t("b", "start", 1, "# a", true), t("c", "other", 1, "x"), t("d", "start", 9, "無い行")];
    const r = placeReviews(all, "start", lines);
    expect([...r.byLine].map(([l, ts]) => [l, ts.map((x) => x.id)])).toEqual([
      [4, ["a"]],
      [1, ["b"]],
    ]);
    expect(r.lost.map((x) => x.id)).toEqual(["d"]);
    expect(openReviews(all)).toBe(3);
  });
});

describe("レビューのコメントの保存（reviews/）", () => {
  let dir: string;
  let project: Project;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "liminalia-reviews-"));
    cpSync(TEMPLATE, dir, { recursive: true });
    project = loadProject(dir);
    writeStudioState(project, { reviewer: "ミナ" });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("足す・返信・解決・付け直し・削除を、スレッドごとのファイルに書く", () => {
    const now = new Date("2026-10-26T00:00:00Z");
    let list = applyReview(project, { kind: "create", file: "start", line: 23, text: "　坂をのぼりきった先に。 ", body: " ルビを付けたい " }, now);
    expect(list.author).toBe("ミナ");
    const t = list.threads[0]!;
    expect(t).toMatchObject({ file: "start", line: 23, text: "坂をのぼりきった先に。", hash: textHash("坂をのぼりきった先に。"), resolved: false });
    expect(t.comments).toEqual([{ id: t.comments[0]!.id, author: "ミナ", time: "2026-10-26T00:00:00.000Z", body: "ルビを付けたい" }]);
    expect(readdirSync(join(dir, REVIEWS_DIR))).toEqual([`${t.id}.json`]);

    list = applyReview(project, { kind: "reply", id: t.id, body: "了解" }, now);
    list = applyReview(project, { kind: "resolve", id: t.id, resolved: true }, now);
    expect(list.threads[0]).toMatchObject({ resolved: true, resolvedBy: "ミナ" });
    expect(list.threads[0]!.comments.map((c) => c.body)).toEqual(["ルビを付けたい", "了解"]);
    list = applyReview(project, { kind: "resolve", id: t.id, resolved: false }, now);
    expect(list.threads[0]!.resolvedBy).toBeUndefined();

    list = applyReview(project, { kind: "anchor", id: t.id, line: 25, text: "坂をのぼりきった先に、天文台。" }, now);
    expect(list.threads[0]).toMatchObject({ line: 25, hash: textHash("坂をのぼりきった先に、天文台。") });

    const [first, second] = list.threads[0]!.comments;
    list = applyReview(project, { kind: "delete", id: t.id, comment: first!.id }, now);
    expect(list.threads[0]!.comments).toEqual([second]);
    list = applyReview(project, { kind: "delete", id: t.id, comment: second!.id }, now);
    expect(list.threads).toEqual([]);
    expect(readdirSync(join(dir, REVIEWS_DIR))).toEqual([]);
  });

  it("範囲に付け、自分のコメントだけを書き直せる", () => {
    const now = new Date("2026-10-26T00:00:00Z");
    let list = applyReview(project, { kind: "create", file: "start", line: 3, text: "始め", body: "ここからここまで", end: { line: 6, text: " 終わり " } }, now);
    const t = list.threads[0]!;
    expect(t.end).toEqual({ line: 6, text: "終わり", hash: textHash("終わり") });
    const later = new Date("2026-10-27T00:00:00Z");
    list = applyReview(project, { kind: "edit", id: t.id, comment: t.comments[0]!.id, body: " 直した " }, later);
    expect(list.threads[0]!.comments[0]).toMatchObject({ body: "直した", time: "2026-10-26T00:00:00.000Z", edited: "2026-10-27T00:00:00.000Z" });
    // アンカー位置の付け直しで範囲終端（end）も更新でき、end 省略時は既存の終端を維持する
    list = applyReview(project, { kind: "anchor", id: t.id, line: 4, text: "始め", end: { line: 8, text: "終わり" } }, now);
    expect(list.threads[0]).toMatchObject({ line: 4, end: { line: 8 } });
    list = applyReview(project, { kind: "anchor", id: t.id, line: 5, text: "始め" }, now);
    expect(list.threads[0]!.end?.line).toBe(8);
    // 他のレビュアーが投稿したコメントは編集できない
    writeStudioState(project, { reviewer: "ソウ" });
    expect(() => applyReview(project, { kind: "edit", id: t.id, comment: t.comments[0]!.id, body: "x" })).toThrow(/ほかの人/);
    // 開始行と同一行を指す 1 行のみの end は保存しない
    list = applyReview(project, { kind: "create", file: "start", line: 3, text: "a", body: "b", end: { line: 3, text: "a" } }, now);
    expect(list.threads.find((x) => x.id !== t.id)!.end).toBeUndefined();
  });

  it("空のコメント・無いスレッドは断り、壊れたファイルは飛ばす", () => {
    expect(() => applyReview(project, { kind: "create", file: "start", line: 1, text: "", body: "  " })).toThrow();
    expect(() => applyReview(project, { kind: "reply", id: "r-none", body: "x" })).toThrow();
    applyReview(project, { kind: "create", file: "start", line: 1, text: "a", body: "b" });
    writeFileSync(join(dir, REVIEWS_DIR, "broken.json"), "{");
    writeFileSync(join(dir, REVIEWS_DIR, "r-x.json"), JSON.stringify({ id: "r-x", file: "start", line: 2, text: "本文", comments: [] }));
    const list = listReviews(project);
    expect(list.threads.map((t) => t.id).sort()).toContain("r-x");
    expect(list.threads.find((t) => t.id === "r-x")!.hash).toBe(textHash("本文"));
    expect(list.threads).toHaveLength(2);
  });

  /**
   * 旧版（プレビュー上の座標情報を持たない版）のデシリアライザ相当の検証関数（server/reviews.ts の旧 clean 条件を再現）。
   * 現行版が出力したレビュー JSON を旧版でも支障なく読み込める後方互換性を検証する。
   */
  const oldReader = (raw: unknown): { id: string; file: string; line: number; text: string; comments: { id: string; author: string; time: string; body: string }[] } | null => {
    const t = raw as { id?: unknown; file?: unknown; line?: unknown; text?: unknown; comments?: unknown };
    if (typeof t.id !== "string" || !/^[a-z0-9-]{1,64}$/.test(t.id) || typeof t.file !== "string" || typeof t.line !== "number" || !Array.isArray(t.comments)) return null;
    const comments = (t.comments as { id?: unknown; author?: unknown; time?: unknown; body?: unknown }[]).filter((c) => typeof c.id === "string" && typeof c.author === "string" && typeof c.time === "string" && typeof c.body === "string");
    return { id: t.id, file: t.file, line: t.line, text: typeof t.text === "string" ? t.text : "", comments: comments as never };
  };
  const stored = (id: string) => JSON.parse(readFileSync(join(dir, REVIEWS_DIR, `${id}.json`), "utf8")) as Record<string, unknown>;
  /** 旧版が出力したレビュー JSON フィクスチャ（stage 座標もスクリーンショットも持たない形式）。 */
  const OLD = { id: "r-old", file: "start", line: 23, text: "坂をのぼりきった先に、小さな天文台がある。", hash: textHash("坂をのぼりきった先に、小さな天文台がある。"), resolved: false, comments: [{ id: "c-old", author: "ミナ", time: "2026-10-26T00:00:00.000Z", body: "ルビを付けたい" }] };

  it("前の版のファイルは、そのまま読め、返信、解決、付け直しをしても、新しい項目は増えない", () => {
    const now = new Date("2026-10-27T00:00:00Z");
    applyReview(project, { kind: "create", file: "start", line: 1, text: "a", body: "b" }, now);
    writeFileSync(join(dir, REVIEWS_DIR, "r-old.json"), `${JSON.stringify(OLD, null, 2)}\n`);
    expect(listReviews(project).threads.find((t) => t.id === "r-old")).toEqual(OLD);
    applyReview(project, { kind: "reply", id: "r-old", body: "了解" }, now);
    applyReview(project, { kind: "resolve", id: "r-old", resolved: true }, now);
    applyReview(project, { kind: "resolve", id: "r-old", resolved: false }, now);
    applyReview(project, { kind: "anchor", id: "r-old", line: 24, text: "丸い屋根の天文台だ。" }, now);
    const after = stored("r-old");
    expect(Object.keys(after).sort()).toEqual(["comments", "file", "hash", "id", "line", "resolved", "text"]);
    expect((after.comments as object[]).map((c) => Object.keys(c).sort())).toEqual([["author", "body", "id", "time"], ["author", "body", "id", "time"]]);
  });

  it("プレビューで付けたコメントは、場所と要素を持ち、前の版の読み方でも同じ行のコメントとして読める", () => {
    const now = new Date("2026-10-27T00:00:00Z");
    const list = applyReview(project, { kind: "create", file: "start", line: 23, text: "坂をのぼりきった先に、小さな天文台がある。", body: "唐突に聞こえる", stage: { x: 0.25, y: 0.8, element: { kind: "message" } } }, now);
    const t = list.threads[0]!;
    expect(t.stage).toEqual({ x: 0.25, y: 0.8, element: { kind: "message" } });
    // 旧版リーダーで読み込むと stage フィールドは無視され、行番号、原文テキスト、コメント一覧は同一に読める
    expect(oldReader(stored(t.id))).toEqual({ id: t.id, file: "start", line: 23, text: "坂をのぼりきった先に、小さな天文台がある。", comments: [{ id: t.comments[0]!.id, author: "ミナ", time: "2026-10-27T00:00:00.000Z", body: "唐突に聞こえる" }] });
    // 既存フィールドのスキーマは変更せず、stage プロパティのみが追加されていることを確認する
    expect(Object.keys(stored(t.id)).sort()).toEqual(["comments", "file", "hash", "id", "line", "resolved", "stage", "text"]);
  });

  it("場所と要素は、返信、解決、付け直し、行の書き換え、ファイルの名前の変更、ほかのファイルへの移動のあとも残る", () => {
    const now = new Date("2026-10-27T00:00:00Z");
    const stage = { x: 0.5, y: 0.5, element: { kind: "sprite" as const, name: "アカリ" } };
    const id = applyReview(project, { kind: "create", file: "start", line: 23, text: "本文", body: "b", stage }, now).threads[0]!.id;
    applyReview(project, { kind: "reply", id, body: "了解" }, now);
    applyReview(project, { kind: "resolve", id, resolved: true }, now);
    applyReview(project, { kind: "anchor", id, line: 24, text: "本文" }, now);
    expect(listReviews(project).threads[0]!.stage).toEqual(stage);
    moveReviewLines(project, [{ file: "start", line: 24, before: "本文", after: "本文２" }]);
    expect(listReviews(project).threads[0]).toMatchObject({ text: "本文２", stage });
    renameReviewFile(project, "start", "opening");
    expect(listReviews(project).threads[0]).toMatchObject({ file: "opening", stage });
    relocateReviewLines(project, [{ from: { file: "opening", line: 24 }, file: "epilogue", line: 3, before: "本文２", after: "本文２" }]);
    expect(listReviews(project).threads[0]).toMatchObject({ file: "epilogue", line: 3, stage });
  });

  it("形の合わない場所は捨て、スレッドは場所の無いコメントとして読む", () => {
    expect(cleanStageMark({ x: 0.1, y: 0.2 })).toEqual({ x: 0.1, y: 0.2 });
    expect(cleanStageMark({ x: 0.1, y: 0.2, element: { kind: "sprite", name: " アカリ " } })).toEqual({ x: 0.1, y: 0.2, element: { kind: "sprite", name: "アカリ" } });
    // バウンディングボックス矩形と詳細な DOM 要素種別（名前欄、メニュー、UI など）も保持し、不正な矩形は除外する
    expect(cleanStageMark({ x: 0.3, y: 0.4, box: { x: 0.1, y: 0.2, width: 0.4, height: 0.4 }, element: { kind: "menu", name: "Q.SAVE" } })).toEqual({
      x: 0.3,
      y: 0.4,
      box: { x: 0.1, y: 0.2, width: 0.4, height: 0.4 },
      element: { kind: "menu", name: "Q.SAVE" },
    });
    expect(cleanStageMark({ x: 0.5, y: 0.5, box: { x: 0.1, y: 0.1, width: 0, height: 0.2 }, element: { kind: "name", name: "アカリ" } })).toEqual({
      x: 0.5,
      y: 0.5,
      element: { kind: "name", name: "アカリ" },
    });
    // 未知の要素種別が渡された場合は element を除外して座標（x, y）のみ保持する
    expect(cleanStageMark({ x: 0, y: 1, element: { kind: "button", name: "x" } })).toEqual({ x: 0, y: 1 });
    for (const bad of [null, "0.1,0.2", { x: 1.5, y: 0 }, { x: -0.1, y: 0 }, { x: "0.1", y: 0.2 }, { x: Number.NaN, y: 0 }, { y: 0.2 }]) expect(cleanStageMark(bad)).toBeNull();
    applyReview(project, { kind: "create", file: "start", line: 1, text: "a", body: "b" });
    writeFileSync(join(dir, REVIEWS_DIR, "r-bad.json"), JSON.stringify({ id: "r-bad", file: "start", line: 2, text: "本文", stage: { x: 9, y: "?" }, comments: [] }));
    const bad = listReviews(project).threads.find((t) => t.id === "r-bad")!;
    expect(bad).toMatchObject({ file: "start", line: 2 });
    expect(bad.stage).toBeUndefined();
    // 新規作成時に範囲外の不正な stage 座標が渡された場合は stage なしの通常コメントとして保存する
    const made = applyReview(project, { kind: "create", file: "start", line: 3, text: "c", body: "d", stage: { x: 2, y: 2 } as never }).threads.find((t) => t.line === 3)!;
    expect(made.stage).toBeUndefined();
  });

  it("スクリーンショットは reviews/shots/ にコメントの id の名前で付き、コメントを削除すると消える", () => {
    const t = applyReview(project, { kind: "create", file: "start", line: 23, text: "本文", body: "b", stage: { x: 0.5, y: 0.5 } }).threads[0]!;
    const c = t.comments[0]!;
    const png = Buffer.from("89504e470d0a1a0a", "hex");
    const list = attachReviewShot(project, t.id, c.id, png);
    expect(list.threads[0]!.comments[0]!.image).toBe(`shots/${c.id}.png`);
    expect(feedbackShot(project, `shots/${c.id}.png`)).toEqual({ data: png, type: "image/png" });
    // 旧版リーダーでもスクリーンショット添付コメント（フィードバック取り込みと同じ image フィールド）として読み込める
    expect(oldReader(stored(t.id))!.comments).toHaveLength(1);
    expect(() => attachReviewShot(project, "r-none", c.id, png)).toThrow(/コメントがありません/);
    expect(() => attachReviewShot(project, t.id, "c-none", png)).toThrow(/コメントがありません/);
    expect(() => attachReviewShot(project, t.id, c.id, Buffer.alloc(0))).toThrow(/大きすぎます/);
    applyReview(project, { kind: "delete", id: t.id, comment: c.id });
    expect(readdirSync(join(dir, REVIEWS_DIR, "shots"))).toEqual([]);
  });

  it("テストプレイで付けたコメントは、出どころの印を持ち、同じ知らせの id からは一度だけ書く", () => {
    const now = new Date("2026-10-27T00:00:00Z");
    const make = (id: string, body = "唐突に聞こえる") => applyReview(project, { kind: "create", file: "start", line: 23, text: "坂をのぼりきった先に、小さな天文台がある。", body, testPlay: id }, now);
    const list = make("abc123");
    const t = list.threads.find((x) => x.id === "tp-abc123")!;
    expect(t).toMatchObject({ id: "tp-abc123", file: "start", line: 23, via: "test-play", resolved: false });
    expect(t.comments).toHaveLength(1);
    expect(t.comments[0]).toMatchObject({ author: "ミナ", body: "唐突に聞こえる", time: "2026-10-27T00:00:00.000Z" });
    expect(t.stage).toBeUndefined();
    // 同一 ID のテストプレイ通知が別タブやスマートフォンから重複送信されても再作成せず、既存コメントも上書きしない
    expect(() => make("abc123")).toThrow(/保存済み/);
    expect(() => make("abc123", "別の文")).toThrow(/保存済み/);
    expect(listReviews(project).threads).toHaveLength(1);
    expect(listReviews(project).threads[0]!.comments[0]!.body).toBe("唐突に聞こえる");
    // 旧版リーダーでは via フィールドが無視されて通常スレッドとして読め、返信や解決後も via 属性が保持される
    expect(oldReader(stored(t.id))).toMatchObject({ id: "tp-abc123", file: "start", line: 23 });
    applyReview(project, { kind: "reply", id: t.id, body: "了解" }, now);
    applyReview(project, { kind: "resolve", id: t.id, resolved: true }, now);
    expect(listReviews(project).threads[0]!.via).toBe("test-play");
    // アンカー付け直し、行編集への追従、ファイルリネーム、別ファイルへのシーン移動を経ても via 属性が保持される
    applyReview(project, { kind: "anchor", id: t.id, line: 24, text: "本文" }, now);
    expect(listReviews(project).threads[0]).toMatchObject({ line: 24, via: "test-play" });
    moveReviewLines(project, [{ file: "start", line: 24, before: "本文", after: "本文２" }]);
    expect(listReviews(project).threads[0]).toMatchObject({ text: "本文２", via: "test-play" });
    renameReviewFile(project, "start", "opening");
    expect(listReviews(project).threads[0]).toMatchObject({ file: "opening", via: "test-play" });
    relocateReviewLines(project, [{ from: { file: "opening", line: 24 }, file: "epilogue", line: 3, before: "本文２", after: "本文２" }]);
    expect(listReviews(project).threads[0]).toMatchObject({ file: "epilogue", line: 3, via: "test-play" });
    renameReviewFile(project, "epilogue", "start");
    // Studio 上で直接作成したコメントには via が付かず、未知の via 値は読み込み時に除外される
    const plain = applyReview(project, { kind: "create", file: "start", line: 1, text: "a", body: "b" }, now).threads.find((x) => x.id !== t.id)!;
    expect(plain.via).toBeUndefined();
    writeFileSync(join(dir, REVIEWS_DIR, `${plain.id}.json`), JSON.stringify({ ...stored(plain.id), via: "studio" }));
    expect(listReviews(project).threads.find((x) => x.id === plain.id)!.via).toBeUndefined();
  });

  it("テストプレイのコメントは、形の違う id、無いシナリオ、範囲の外の行、長すぎる本文、上限を超える分を書かない", () => {
    const make = (o: { id?: unknown; file?: string; line?: number; body?: string }) =>
      applyReview(project, { kind: "create", file: o.file ?? "start", line: o.line ?? 23, text: "", body: o.body ?? "本文", testPlay: ("id" in o ? o.id : "ok1") as string });
    for (const id of ["../x", "A1", "a b", "", "a".repeat(33), 3, null]) expect(() => make({ id }), String(id)).toThrow(/testPlay/);
    expect(() => make({ file: "nowhere" })).toThrow(/シナリオのファイルがありません/);
    expect(() => make({ file: "../liminalia" })).toThrow(/シナリオのファイルがありません/);
    expect(() => make({ line: 163 })).toThrow(/範囲の外/);
    expect(() => make({ line: 0 })).toThrow(/file と line/);
    expect(() => make({ body: "あ".repeat(2001) })).toThrow(/長すぎます/);
    expect(() => make({ body: "  " })).toThrow(/空です/);
    expect(listReviews(project).threads).toHaveLength(0);
    // ファイル末尾行（テンプレートの start.lim は末尾改行後の空行を含めて 162 行）にもコメントを付与できる
    make({ id: "last", line: 162 });
    // テストプレイ経由の未解決コメント上限は 200 件（session ID を変えても超過不可）とし、解決済みにすれば新規追加できる
    for (let i = 1; i < 200; i++) make({ id: `n${i}` });
    expect(() => make({ id: "over" })).toThrow(/上限/);
    expect(listReviews(project).threads).toHaveLength(200);
    applyReview(project, { kind: "resolve", id: "tp-n1", resolved: true });
    make({ id: "over" });
    expect(listReviews(project).threads).toHaveLength(201);
    // Studio 上から直接作成するコメントはこの 200 件上限の対象外とする
    applyReview(project, { kind: "create", file: "start", line: 1, text: "a", body: "b" });
    expect(listReviews(project).threads).toHaveLength(202);
  });

  it("書き出す素材とシナリオには入らない（reviews/ はシナリオ・データ・素材のフォルダの外）", () => {
    applyReview(project, { kind: "create", file: "start", line: 1, text: "a", body: "b" });
    for (const p of [project.paths.scenario, project.paths.data, project.paths.assets]) expect(join(dir, REVIEWS_DIR).startsWith(p)).toBe(false);
    expect(readFileSync(join(dir, "gitignore"), "utf8")).not.toMatch(/reviews/);
  });
});

describe("テスト版の指摘の取り込み", () => {
  let dir: string;
  let project: Project;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "liminalia-feedback-"));
    cpSync(TEMPLATE, dir, { recursive: true });
    writeFileSync(join(dir, "scenario", "a.lim"), "一行目の地の文。\n二行目の地の文。\n三行目の地の文。\n");
    project = loadProject(dir);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** テスト版プレイヤー（packages/web/src/feedback.ts）が出力するフィードバック JSON を生成するヘルパー。 */
  const record = (o: Record<string, unknown> = {}) => ({
    kind: "liminalia-feedback",
    format: 1,
    project: "hoshi_wo_matsu_oka",
    version: "1.0.0",
    variant: "test",
    at: { file: "a", line: 2, key: pageKeys(parse("一行目の地の文。\n二行目の地の文。\n三行目の地の文。\n", "a")).get(2) },
    body: "ここが分かりにくい",
    author: "テスター",
    time: "2026-11-07T01:02:03.000Z",
    shot: `data:image/jpeg;base64,${Buffer.from("JPEG").toString("base64")}`,
    userAgent: "test",
    ...o,
  });

  it("ページの鍵で今の行を探し、名前、時刻、スクリーンショット、テスト版の版を付けたスレッドにする", () => {
    // フィードバック記録後にファイル先頭へ 2 行追加された状態でも、ページキーから現在の行位置を特定できる
    writeFileSync(join(dir, "scenario", "a.lim"), "// 足した\n// 足した\n一行目の地の文。\n二行目の地の文。\n三行目の地の文。\n");
    const r = importFeedback(project, [{ name: "a.json", data: record() }]);
    expect(r.imported).toBe(1);
    const [t] = r.list.threads;
    expect(t).toMatchObject({ file: "a", line: 4, text: "二行目の地の文。", resolved: false, comments: [{ author: "テスター", time: "2026-11-07T01:02:03.000Z", body: "ここが分かりにくい", feedback: { build: "1.0.0 test" } }] });
    expect(readFileSync(join(dir, REVIEWS_DIR, t!.comments[0]!.image!)).toString()).toBe("JPEG");
    expect(feedbackShot(project, t!.comments[0]!.image).data.toString()).toBe("JPEG");
    expect(() => feedbackShot(project, "../a.lim")).toThrow();
  });

  it("鍵で見つからなければ指摘した行。二度目、別のプロジェクト、無いシナリオ、形の違うものは取り込まない", () => {
    const r = importFeedback(project, [
      { name: "one", data: [record({ at: { file: "a", line: 3, key: "none" } }), record({ time: "2026-11-07T01:02:04.000Z", body: "もう一つ" })] },
      { name: "other", data: record({ project: "other" }) },
      { name: "missing", data: record({ at: { file: "nothing", line: 1 }, time: "2026-11-07T01:02:05.000Z" }) },
      { name: "bad", data: { hello: 1 } },
    ]);
    expect(r.imported).toBe(2);
    expect(r.list.threads.map((t) => t.line).sort()).toEqual([2, 3]);
    expect(r.skipped).toEqual([
      { name: "other", reason: "project" },
      { name: "missing", reason: "file" },
      { name: "bad", reason: "format" },
    ]);
    expect(importFeedback(project, [{ name: "again", data: record({ at: { file: "a", line: 3, key: "none" } }) }]).skipped).toEqual([{ name: "again", reason: "duplicate" }]);
    // シナリオ位置を持たないフィードバック（タイトル画面での投稿など）はエントリファイルの 1 行目に紐付ける
    const title = importFeedback(project, [{ name: "title", data: record({ at: null, time: "2026-11-07T01:02:06.000Z" }) }]);
    expect(title.list.threads.find((t) => t.comments[0]!.time === "2026-11-07T01:02:06.000Z")).toMatchObject({ file: "start", line: 1 });
    expect(() => importFeedback(project, "x")).toThrow();
  });
});
