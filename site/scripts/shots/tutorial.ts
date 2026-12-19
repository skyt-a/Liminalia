/**
 * チュートリアルおよび「Studio の使い方」のスクリーンショット撮影スクリプト。
 * 空のプロジェクトを作成し、チュートリアル各章のコード例と同じ行を Studio エディタに追記しながら撮影する。
 * 完成したプロジェクトは tutorial/ に保存し（サイトの「完成したゲーム」および機能別ガイド撮影のベース）、英語翻訳（tutorial/lang/en.json）も生成する。
 * only を渡すと指定章（ch1〜ch9、guide、export）のみを撮影する。
 * lang が "en" の場合は Studio とゲームを英語 UI にし、英語シナリオ（story.ts）を原文として入力して public/shots/en/ に出力する（tutorial/ は更新しない）。
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runNew } from "../../../packages/cli/src/commands/new.ts";
import { chooseTargets, ENGINE, insertAfter, KIT, openExport, replaceLine, SITE, Studio, stuckShot, targetRow } from "./lib.ts";
import { branches, endingLine, epilogue, finalScenario, prose, say, story, writeTranslation, type Lang } from "./story.ts";
import { studioVersion } from "../../src/data/version.ts";

export async function tutorial(only: string | null, lang: Lang = "ja"): Promise<void> {
  const st = story(lang);
  const en = lang === "en";
  const work = mkdtempSync(join(tmpdir(), "liminalia-shots-"));
  const dir = join(work, "library_shiori");
  // 英語版では英語 UI の Studio で新規作成した状態（英語の初期テンプレートかつ原文言語が "en"）に揃える
  runNew(dir, { title: st.title, id: "library_shiori", blank: true, ...(en ? { language: "en" } : {}) });
  const s = await Studio.launch(dir, 5199, lang);
  try {
    await chapters(s, dir, only, lang);
  } catch (e) {
    await stuckShot(s, `tutorial-${lang}`);
    await s.close().catch(() => {});
    throw e;
  }
}

/** チュートリアルの各章を順番に進めながらスクリーンショットを撮影する。 */
async function chapters(s: Studio, dir: string, only: string | null, lang: Lang): Promise<void> {
  const st = story(lang);
  const en = lang === "en";
  const t = (ja: string, key?: string) => s.t(ja, key);
  const q = en ? "?lang=en" : "";
  // export 指定時は書き出し画面（第9章および Studio ガイドの書き出し）のみを撮影する。プロジェクト状態に依存しないため各章の操作はスキップする
  if (only === "export") {
    await exportShot(s, "t9-export", [], undefined, "t9-export-done");
    await exportShot(s, "s-export-edition", st.editions, "#edition-field");
    return s.close();
  }
  let chapter = "";
  s.shooting = () => only === null || only === chapter;
  // 章が指定されている場合は、対象章の撮影が完了した時点で終了する
  const order = ["ch1", "ch2", "ch3", "ch4", "ch5", "ch6", "ch7", "ch8", "ch9", "guide"];
  if (only !== null && only !== "export" && !order.includes(only)) throw new Error(`章は ${order.join("、")} か export のどれかです: ${only}`);
  const past = () => only !== null && order.indexOf(chapter) > order.indexOf(only);

  // ---------------------------------------------------------------- 1 準備
  chapter = "ch1";
  if (s.shooting()) {
    const w = await s.newPage(960, 640);
    await w.addInitScript({
      content: `window.liminaliaStudio = {
        state: async () => ({ recent: [], defaultParent: "/Users/you/Documents/Liminalia", platform: "mac", version: "${studioVersion}" }),
        chooseParent: async () => null,
        previewNew: async (t) => ({ folder: "/Users/you/Documents/Liminalia/" + t, place: "~/Documents/Liminalia/" + t }),
        create: async () => ({ ok: true }), open: async () => false, openRecent: async () => false, forget: async () => {}, openLog: async () => {},
        onChange: () => {},
      };`,
    });
    await w.goto(`file://${join(ENGINE, "packages/studio-desktop/dist/pages/welcome.html")}${q}`);
    await w.waitForTimeout(600);
    await s.shot("t1-welcome", { page: w, mark: [w.locator("#new")] });
    await w.click("#new");
    await w.fill("#title", st.title);
    await w.check("input[name=start][value=blank]");
    // 新規プロジェクト作成画面は縦長なので、タイトル入力欄から「作成」ボタンまでが1枚に収まるビューポート高に広げ、タイトル欄を上端へスクロールする
    await w.setViewportSize({ width: 960, height: 860 });
    await w.locator("#title").evaluate((el) => {
      el.scrollIntoView({ block: "start" });
      window.scrollBy(0, -64);
    });
    await w.waitForTimeout(300);
    await s.shot("t1-new", { page: w, mark: [w.locator("input[name=start][value=blank]").locator("xpath=.."), w.locator("#create")] });
    await w.close();
  }
  await s.open();
  // 初回起動時の標準レイアウト（左に AI パネル、中央にエディタ、右にプレビュー）で撮影し、以降の撮影では AI パネルを閉じる
  await s.ai(true);
  await s.shot("t1-studio");
  await s.ai(false);

  // ---------------------------------------------------------------- 2 文章を書く
  chapter = "ch2";
  if (past()) return s.close();
  // 初期テンプレートの「ここから物語を書きます。」の行を、冒頭の地の文2行に置き換える
  await s.rewrite((text) => replaceLine(text, (line) => line.includes(st.starter), [prose(st.quiet), prose(st.girl)]));
  await s.save();
  await s.play("g2-prose");
  await s.shot("t2-testplay", { mark: [s.page.getByRole("button", { name: t("テストプレイ", "top.play") }).first()] });

  // ---------------------------------------------------------------- 3 背景を出す
  chapter = "ch3";
  if (past()) return s.close();
  await s.save();
  await s.view("素材");
  await s.shot("t3-assets", { mark: [s.page.getByRole("button", { name: t("ファイルを追加", "assets.add") }).first()] });
  await s.page.locator(".assets-view input[type=file]").setInputFiles([join(KIT, "bg/library.webp"), join(KIT, "bg/hill_dusk.webp")]);
  await s.page.waitForTimeout(2000);
  await s.shot("t3-assets-added");
  await s.rewrite((text) => insertAfter(text, "# start", ["@bg library.webp"]));
  await s.play("g3-bg");

  // ---------------------------------------------------------------- 4 キャラクターを出す
  chapter = "ch4";
  if (past()) return s.close();
  await s.view("キャラクター");
  await s.shot("t4-cast-empty", { mark: [s.page.locator(".chars-add").first()] });
  await s.page.locator(".chars-add").first().click();
  // 表示名を入力する。英語版ではキャラクター ID も同じ大文字始まりの名前に揃える（空欄だと小文字の shiori が自動生成されるため）
  const addForm = s.page.locator(".chars-add-form");
  await addForm.locator("input").first().fill(st.shiori);
  if (en) await addForm.locator("input").nth(1).fill(st.shiori);
  await addForm.locator("input").first().press("Enter");
  await s.page.waitForTimeout(1200);
  // 左ペインの追加済みキャラクターと右側の「差分を追加」ボタンが両方収まるよう画面全体を撮影する
  await s.shot("t4-cast-added", { mark: [s.page.getByText(t("差分を追加")).first()], full: true });
  const variantInput = s.page.locator("input[type=file][multiple][accept*='.psd']").first();
  await variantInput.setInputFiles(["normal", "smile", "surprised", "think", "trouble"].map((v) => join(KIT, `chara/shiori/${v}.webp`)));
  await s.page.waitForTimeout(3500);
  await s.shot("t4-variants");
  await s.rewrite((text) =>
    insertAfter(text, prose(st.girl), [`@chara ${st.shiori} normal`, say(st, st.hello), `@chara ${st.shiori} smile`, say(st, st.intro), say(st, st.borrow)]),
  );
  await s.play("g4-smile", { skip: 3 });

  // ---------------------------------------------------------------- 5 音を鳴らす
  chapter = "ch5";
  if (past()) return s.close();
  const bgmKind = s.page.locator(".assets-kinds").getByText(t("BGM", "assets.kinds.bgm"), { exact: true });
  await s.view("素材");
  // プレビューを開いた直後に Studio が再読み込みされると、シナリオ画面へ戻る。
  if (!(await bgmKind.isVisible())) await s.view("素材");
  await bgmKind.click();
  await s.page.waitForTimeout(500);
  await s.page.locator(".assets-view input[type=file]").setInputFiles([join(KIT, "bgm/quiet_night.wav")]);
  await s.page.waitForTimeout(1500);
  const soundKind = s.page.locator(".assets-kinds").getByText(t("効果音", "assets.kinds.sound"), { exact: true });
  await soundKind.click();
  await s.page.waitForTimeout(500);
  await s.page.locator(".assets-view input[type=file]").setInputFiles([join(KIT, "se/chime.wav")]);
  await s.page.waitForTimeout(1500);
  await s.shot("t5-assets", { mark: [soundKind] });
  await s.rewrite((text) => insertAfter(insertAfter(text, "# start", ["@bgm quiet_night.wav volume=40"]), prose(st.girl), ["@se chime.wav", prose(st.bell)]));

  // ---------------------------------------------------------------- 6 選択肢で分ける
  chapter = "ch6";
  if (past()) return s.close();
  // 末尾の台詞の下に選択肢ブロックを追記し、分岐先シーン（# stars、# tales、# ending）を続けて追加する
  await s.rewrite((text) => insertAfter(text, say(st, st.borrow), ["@choice", `- ${st.pickStars} -> #stars`, `- ${st.pickTales} -> #tales`, "@end"]).concat(branches(st)));
  await s.view("フローチャート");
  await s.page.waitForTimeout(1500);
  await s.shot("t6-flow");
  await s.play("g6-choice", { skip: 7 });

  // ---------------------------------------------------------------- 7 選んだ本を覚える
  chapter = "ch7";
  if (past()) return s.close();
  // # stars と # tales の直下で本のタイトルを変数に代入し、結末の2行で参照する
  await s.rewrite((text) =>
    insertAfter(insertAfter(text, "# stars", [`@set game.book = "${st.bookStars}"`]), "# tales", [`@set game.book = "${st.bookTales}"`])
      .replace(say(st, st.thanks), say(st, st.thanksBook))
      .replace(prose(st.home), prose(st.homeBook)),
  );
  await s.view("変数");
  await s.shot("t7-vars");
  await s.play("g7-ending", { skip: 9, choose: [st.pickStars] });

  // ---------------------------------------------------------------- 8 タイトル画面
  chapter = "ch8";
  if (past()) return s.close();
  await s.view("ゲームの設定");
  await s.page.getByRole("button", { name: t("タイトル", "game.previews.title"), exact: true }).first().click();
  await s.page.waitForTimeout(1500);
  const titleBg = s.page.locator('[data-field="title.background"] select');
  await titleBg.scrollIntoViewIfNeeded();
  await titleBg.selectOption("library.webp");
  await s.page.locator('[data-field="title.bgm"] select').selectOption("quiet_night.wav");
  await s.page.waitForTimeout(2500);
  await s.shot("t8-title-settings", { mark: [s.page.locator(`[data-field="title.background"]`), s.page.locator(`[data-field="title.bgm"]`)], full: true });
  await s.save();

  // シナリオ末尾の地の文の直後に @title-screen（エンディング種別 ending とタイトル title）を追記する
  await s.rewrite((text) => insertAfter(text, prose(st.homeBook), [endingLine(st)]));

  await s.play("g8-title", { title: true });
  await s.play("g8-last", { skip: 10, choose: [st.pickTales], wait: 6000 });
  // 最後の地の文の次のクリックで表示されるエンディング画面を撮影する
  await s.play("g8-ending", {
    skip: 10,
    choose: [st.pickTales],
    wait: 6000,
    before: async (g) => {
      await g.mouse.click(640, 360);
      await g.waitForTimeout(4500);
    },
  });

  // ---------------------------------------------------------------- 9 チェックして書き出す
  chapter = "ch9";
  if (past()) return s.close();
  await s.view("チェック");
  await s.page.getByRole("button", { name: t("全ルートテストを実行", "check.runButton") }).first().click();
  await s.page.waitForTimeout(8000);
  const rerun = en ? new RegExp([t("全ルートテストを実行", "check.runButton"), t("全ルートテストを再実行"), t("再実行", "check.again")].map(escape).join("|")) : /全ルートテスト|再実行/;
  await s.shot("t9-check", { mark: [s.page.getByRole("button", { name: rerun }).first()], full: true });
  await exportShot(s, "t9-export", [], undefined, "t9-export-done");

  // 完成したシナリオが期待どおりの内容と一致するか検証する（操作ずれで行の挿入位置が狂っていないか確認）
  if (only === null) {
    const made = s.scenario().split("\n");
    const want = finalScenario(lang).split("\n");
    const at = want.findIndex((line, i) => line !== made[i]);
    if (at >= 0 || made.length !== want.length) {
      const i = at >= 0 ? at : want.length;
      throw new Error(`チュートリアルで出来上がったシナリオが、終わりの形（story.ts の finalScenario）と違います（${i + 1} 行目）:\n  あるべき行: ${want[i] ?? "（無い）"}\n  出来た行: ${made[i] ?? "（無い）"}\n完成版（tutorial/）は置き換えません`);
    }
  }
  // 完成したプロジェクトを tutorial/ にコピーし（サイトの「完成したゲーム」および機能別ガイド撮影の元データ）、英語翻訳ファイルも生成する
  if (only === null && lang === "ja") {
    const dest = join(SITE, "tutorial");
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(dest);
    for (const f of ["liminalia.json", "cast.json", "scenario", "assets"]) cpSync(join(dir, f), join(dest, f), { recursive: true });
    writeFileSync(join(dest, ".gitignore"), "dist/\n.liminalia/\n");
    await writeTranslation(dest);
  }
  console.log(s.scenario());

  // ---------------------------------------------------------------- Studio の使い方（完成したプロジェクトを使って各画面を撮影する）
  chapter = "guide";
  if (past()) return s.close();
  // ガイド撮影用にサブフォルダへ追加シナリオファイルを配置する（tutorial/ には含めない。構文チェック表示用のエラー例も含める）
  mkdirSync(join(dir, "scenario/after"), { recursive: true });
  s.write("scenario/after/epilogue.lim", epilogue(st));
  // レビューコメントの投稿者名に実行環境のユーザー名が映り込まないよう、Studio 用メタデータ（.liminalia/studio.json の reviewer）で固定する
  const statePath = join(dir, ".liminalia", "studio.json");
  mkdirSync(dirname(statePath), { recursive: true });
  const state = existsSync(statePath) ? (JSON.parse(readFileSync(statePath, "utf8")) as Record<string, unknown>) : {};
  writeFileSync(statePath, `${JSON.stringify({ ...state, reviewer: "you" }, null, 2)}\n`);
  await s.open();
  await s.code();
  // シナリオ画面の主要パネルを一通り表示した状態で撮影する（左にシーン一覧、中央にエディタ、右にプレビュー、下にフィルムストリップ）
  await s.toc(true);
  await s.filmstrip(true);
  await (await s.cmLine(st.intro)).click();
  await s.page.waitForTimeout(2500);
  await s.shot("s-edit-code");
  await s.filmstrip(false);
  // ⌘K で「栞」を探す
  await s.page.keyboard.press("Meta+k");
  await s.page.waitForTimeout(500);
  await s.page.keyboard.type(st.shiori);
  await s.page.waitForTimeout(800);
  await s.shot("s-palette");
  await s.page.keyboard.press("Escape");
  await s.page.waitForTimeout(300);
  // キーボードショートカットの一覧
  await s.page.mouse.click(1300, 860);
  await s.page.keyboard.type("?");
  await s.page.waitForTimeout(600);
  await s.shot("s-shortcuts", { clip: s.page.locator("dialog.shortcuts") });
  await s.page.keyboard.press("Escape");
  await s.page.waitForTimeout(300);
  // テキストのインポート
  await s.page.locator(".ed-title").click();
  await s.page.waitForTimeout(300);
  await s.page.locator(".ctx-menu .ctx-item", { hasText: t("テキストをインポート", "importText.open") }).first().click();
  await s.page.waitForTimeout(500);
  await s.page.locator(".import-dialog textarea").first().fill(st.importText);
  await s.page.waitForTimeout(800);
  await s.shot("s-import", { clip: s.page.locator(".import-dialog").first() });
  await s.page.keyboard.press("Escape");
  await s.page.waitForTimeout(300);

  // シーン一覧（サブフォルダ、ブックマーク、ファイルのタブ）
  await s.select(st.chime);
  await s.toc(true);
  const openFolder = async () => {
    for (const f of await s.page.locator('.toc-folder[aria-expanded="false"]').all()) await f.click();
    await s.page.waitForTimeout(400);
  };
  await openFolder();
  await s.page.locator(".toc-file-name", { hasText: "epilogue" }).first().click();
  await s.page.waitForTimeout(1500);
  await s.page.locator(".toc-file-name", { hasText: "start" }).first().click();
  await s.page.waitForTimeout(1500);
  await openFolder();
  const fold = s.page.locator(".toc-file-name", { hasText: "start.lim" }).first().locator("xpath=..").locator("button.toc-file-fold");
  if ((await fold.getAttribute("aria-expanded")) !== "true") await fold.click();
  await s.page.waitForTimeout(1500);
  await s.shot("s-scenes");
  // 分割表示
  await openFolder();
  await s.page.locator(".toc-file-name", { hasText: "epilogue" }).first().click({ button: "right" });
  await s.page.waitForTimeout(400);
  await s.page.locator(".ctx-menu .ctx-item", { hasText: t("右に並べて表示", "split.open") }).first().click();
  await s.page.waitForTimeout(2000);
  await s.shot("s-split");
  await s.page.locator(".split-pane").getByRole("button", { name: en ? new RegExp(escape(t("分割表示を閉じる", "split.close"))) : /閉じる/ }).first().click().catch(() => {});
  await s.page.waitForTimeout(500);

  // ブレークポイント（コード表示で行番号の左を押し、条件を書く）
  await s.code();
  const chime = s.page.locator(".cm-line", { hasText: st.chime }).first();
  await chime.click();
  const box = await chime.boundingBox();
  const gutter = s.page.locator(".cm-breakpoint-gutter").first();
  const gbox = await gutter.boundingBox();
  if (box && gbox) await s.page.mouse.click(gbox.x + gbox.width / 2, box.y + box.height / 2);
  await s.page.waitForTimeout(1500);
  await s.page.locator(".stage-breakpoints").click();
  await s.page.waitForTimeout(500);
  await s.page.locator(".bp-cond").first().fill(`game.book == "${st.bookTales}"`);
  await s.page.locator(".bp-cond").first().press("Enter");
  await s.page.waitForTimeout(500);
  if (!(await s.page.locator(".bp-panel").isVisible())) await s.page.locator(".stage-breakpoints").click();
  await s.page.waitForTimeout(400);
  await s.shot("s-breakpoints", { mark: [s.page.locator(".bp-panel"), s.page.locator(".stage-breakpoints")] });
  await s.page.keyboard.press("Escape");

  // 変更履歴ダイアログ（シナリオヘッダーのメニューから開く）
  await s.page.locator(".ed-title").click();
  await s.page.waitForTimeout(300);
  await s.page.locator(".ctx-menu .ctx-item", { hasText: t("変更履歴", "history.open") }).first().click();
  await s.page.waitForTimeout(1200);
  await s.page.locator(".history-list li").nth(1).click().catch(() => {});
  await s.page.waitForTimeout(800);
  // 直前のブレークポイント設定時のトースト通知が消えるのを待つ
  await s.page.locator(".notice").waitFor({ state: "hidden", timeout: 15000 }).catch(() => {});
  await s.shot("s-history");
  await s.page.keyboard.press("Escape");
  await s.open();

  // フローチャート（キャンバスの右クリックメニューからシーン追加を表示）
  await s.view("フローチャート");
  await s.page.waitForTimeout(1500);
  await s.shot("s-flow");
  await s.page.mouse.click(760, 640, { button: "right" });
  await s.page.waitForTimeout(500);
  await s.shot("s-flow-add", { mark: [s.page.locator(".ctx-menu")], full: true });
  await s.page.keyboard.press("Escape");

  // チェック（問題と修正案、文字数と進み具合）
  await s.view("チェック");
  const runs = [t("全ルートテストを実行", "check.runButton"), t("全ルートテストを再実行"), t("再実行", "check.again")];
  await s.page.getByRole("button", { name: new RegExp(`^(${runs.map(escape).join("|")})$`) }).first().click();
  await s.page.waitForTimeout(8000);
  await s.shot("s-check");
  await s.shot("s-check-fix", { mark: [s.page.getByRole("button", { name: t("修正", "check.fix"), exact: true }).first(), s.page.getByRole("button", { name: t("まとめて修正") }).first()] });
  const progress = s.page.getByText(t("進行状況"), { exact: true }).filter({ visible: true }).first();
  // 進行状況カードとその下の内訳切り替えタブ（ファイル・シーン・話者）が1枚に収まるよう、カードを画面中央へスクロールする
  // （カードが最初から画面内にあると scrollIntoViewIfNeeded ではスクロールされず、下部の切り替えタブが見切れるため）
  await progress.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await s.page.waitForTimeout(500);
  await s.shot("s-stats");

  // キャラクター（メモを書いてから）
  await s.view("キャラクター");
  const memo = s.page.locator(`textarea[placeholder="${t("設定、声優など")}"]`);
  await memo.fill(st.memo);
  await memo.press("Tab");
  await s.page.waitForTimeout(800);
  await s.shot("s-cast");
  await s.page.getByRole("button", { name: t("位置", "cast.modes.position"), exact: true }).first().click();
  await s.page.waitForTimeout(1500);
  await s.shot("s-cast-position");

  // コメントを一つ付けておく（行番号の右クリックの「コメントを付ける」）
  await s.code();
  await s.lineMenu(st.chime);
  await s.page.locator(".ctx-menu .ctx-item", { hasText: t("コメントを付ける", "blocks.menu.comment") }).first().click();
  await s.page.waitForTimeout(600);
  await s.page.locator(`textarea[placeholder="${t("コメントを入力")}"]`).first().fill(st.comment);
  await s.page.keyboard.press("Meta+Enter");
  await s.page.waitForTimeout(1200);
  for (const [name, file] of [["素材", "s-assets"], ["変数", "s-vars"], ["ゲームの設定", "s-settings"], ["プラグイン", "s-plugins"], ["タイムライン", "s-timeline"], ["コメント", "s-comments"]] as const) {
    await s.view(name);
    await s.page.waitForTimeout(1200);
    await s.shot(file);
  }
  // ごみ箱（撮影用に下書きファイルを1つ作成して削除しておく）
  s.write("scenario/draft.lim", `# draft\n${prose(st.draft)}\n`);
  await s.open();
  await s.code();
  await s.toc(true);
  await s.page.locator(".toc-file-name", { hasText: "draft" }).first().click({ button: "right" });
  await s.page.waitForTimeout(400);
  await s.page.locator(".ctx-menu .ctx-item", { hasText: t("ごみ箱に入れる", "files.trash") }).first().click();
  await s.page.waitForTimeout(500);
  await s.page.getByRole("button", { name: t("はい"), exact: true }).first().click().catch(() => {});
  await s.page.waitForTimeout(1500);
  await s.view("ごみ箱");
  await s.page.waitForTimeout(1200);
  await s.shot("s-trash");
  // ファイル削除時のトースト通知を消すため Studio を開き直す
  await s.open();
  // 「ゲーム設定」のコマンドの既定値
  await s.view("ゲームの設定");
  // サンプルとして @scene-change の time を既定値に登録する（一時作業ディレクトリのみで tutorial/ には含まれない）
  const cd = s.page.locator('[data-section="commandDefaults"]');
  await cd.scrollIntoViewIfNeeded();
  await cd.locator(`select[aria-label="${t("コマンド", "game.cdCommand")}"]`).selectOption("scene-change");
  await s.page.waitForTimeout(300);
  await cd.locator(`select[aria-label="${t("パラメータ", "game.cdParam")}"]`).selectOption("time");
  await s.page.waitForTimeout(300);
  await cd.getByRole("button", { name: t("追加", "game.cdAdd"), exact: true }).click();
  await s.page.waitForTimeout(600);
  const cdInput = cd.locator("input.game-text").first();
  await cdInput.fill("1500ms");
  await cdInput.press("Tab");
  await s.page.waitForTimeout(1200);
  await cd.scrollIntoViewIfNeeded();
  await s.shot("s-command-defaults", { mark: [cd] });

  await exportShot(s, "s-export-edition", st.editions, "#edition-field");

  await s.close();
}

/**
 * デスクトップ版 Studio の書き出し画面（別ウィンドウ）に IPC モックを注入して開き、ブラウザ出力を選択した状態を撮影する。
 * done を渡した場合は、「書き出す」実行後の完了画面（出力先パスと公開手順の表示）もその名前で撮影する。
 */
async function exportShot(s: Studio, name: string, editions: string[], mark?: string, done?: string): Promise<void> {
  if (!s.shooting()) return;
  const title = story(s.lang).title;
  const w = await openExport(s, { title, editions });
  await chooseTargets(w, ["browser"]);
  await s.shot(name, { page: w, mark: mark ? [w.locator(mark)] : [targetRow(w, "browser"), w.locator("#start")], full: true });
  if (done) {
    await w.locator("#start").click();
    await w.waitForTimeout(300);
    await w.evaluate((path) => (window as unknown as { __exportDone: (o: string[]) => void }).__exportDone([path]), `/Users/you/Documents/Liminalia/${title}/dist/browser/library_shiori`);
    await w.waitForTimeout(500);
    await s.shot(done, { page: w, mark: [w.locator("#outputs .is-open"), w.locator("#outputs .is-playtest"), w.locator("#outputs .export-guide")], full: true });
  }
  await w.close();
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
