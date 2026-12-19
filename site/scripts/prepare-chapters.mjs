/**
 * チュートリアル各章の完了時点プロジェクト（ZIP 配布物とブラウザ試遊ビルド）を生成するスクリプト。
 *
 * 生成手順:
 * 最終完成版（site/tutorial/、scripts/shots/tutorial.ts が Studio を自動操作して構築したもの）を起点に、
 * 後ろの章で追加された要素を 1 章ずつ逆順に除去（REWIND）して各章完了時点の状態を復元する。
 * 除去内容は各章ドキュメント（src/content/tutorial/）のコード例と一致させており、対象行や設定が見つからない場合はエラーで停止する。
 * ベースディレクトリは `lim new --blank`（第 1 章で作成する空プロジェクトと同等）で初期化し、そこへ各章のシナリオ・キャスト・アセット・設定を書き込む。
 *
 * 出力物:
 * - public/downloads/tutorial-chNN.zip: 日本語版チュートリアルの各章完了プロジェクト（UTF-8 フラグ付き ZIP のため Windows でも日本語フォルダ名が文字化けしない）。
 *   途中の章で未翻訳警告が出ないよう liminalia.json の languages 指定は省く。
 * - public/downloads/en/tutorial-chNN.zip: 英語版チュートリアルの各章完了プロジェクト（英語 UI の Studio で手順どおり作成した構成と同等。
 *   キャラクター ID は Shiori、立ち絵は characters/Shiori/、シナリオ原文も英語）。対訳表（scripts/shots/story.ts）で行単位に変換し、未変換の日本語が残ればエラーにする。
 * - public/play-tutorial-chNN/: ブラウザ試遊用ビルド（`lim build browser`）。章間や完成版とセーブデータが衝突しないよう project id を `library_shiori_chNN` に変更する。
 *   第 8〜10 章の完了状態は完成版と同一のため個別の試遊ビルドは作らず public/play-tutorial/ を共有する（英語ページからは `?lang=en` で起動）。
 * すべての生成プロジェクトは `lim check --strict` でエラー・警告ゼロであることを検証する。
 *
 * 事前にリポジトリルートで `npm install` しておくこと。単体実行:
 *   node site/scripts/prepare-chapters.mjs            全章を生成
 *   node site/scripts/prepare-chapters.mjs 3 4        指定した章のみ生成
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runCheck, runNew } from "./prepare-project.mjs";

const site = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const engine = resolve(site, "..");
const lim = join(engine, "packages/cli/bin/lim.mjs");
const { zipFolder } = await import("../../packages/cli/src/zip.ts");
const { story, endingLine } = await import("./shots/story.ts");
const final = join(site, "tutorial");
const CHAPTERS = 10;
/** 個別の試遊用ビルドを生成しない章（完了時点のプロジェクト内容が完成版と同一の章）。 */
const SAME_AS_FINAL = new Set([8, 9, 10]);
/** `lim new` が初期作成する標準アセットディレクトリ名一覧。 */
const ASSET_KINDS = ["backgrounds", "characters", "images", "bgm", "se", "voice", "video"];

/** ダミー配置用の 1×1 透過 PNG（Base64）。 */
const BLANK_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const nn = (n) => String(n).padStart(2, "0");
const json = (file) => JSON.parse(readFileSync(file, "utf8"));

/** 巻き戻し処理の起点となる完成版プロジェクトの状態を読み込む。 */
function finalState() {
  if (!existsSync(join(final, "liminalia.json"))) throw new Error(`チュートリアルの完成版がありません: ${final}`);
  return {
    scenario: readFileSync(join(final, "scenario/start.lim"), "utf8"),
    cast: json(join(final, "cast.json")),
    config: json(join(final, "liminalia.json")),
    /** 完成版からコピーする対象のアセットディレクトリ集合。 */
    assets: new Set(ASSET_KINDS),
    /** シナリオを初期テンプレート（`lim new --blank` の状態）に戻すか。 */
    blank: false,
  };
}

/** シナリオ内の文字列 from を to に置換する。見つからない場合はエラーを投げる。 */
function replace(chapter, text, from, to) {
  if (!text.includes(from)) throw new Error(`${chapter} 章の前へ巻き戻せません。シナリオに「${from}」がありません`);
  return text.replace(from, to);
}

/** 条件 test に一致する行をすべて除去する。1 行も一致しない場合はエラーを投げる。 */
function drop(chapter, text, test, what) {
  const lines = text.split("\n");
  const kept = lines.filter((line) => !test(line));
  if (kept.length === lines.length) throw new Error(`${chapter} 章の前へ巻き戻せません。シナリオに${what}がありません`);
  return kept.join("\n");
}

/**
 * 各章で追加された変更を取り除き、1 つ前の章の完了状態へ巻き戻す関数マップ。
 * 第 9 章（構文チェックとビルド）と第 10 章（公開）はプロジェクトファイルを変更しないため何もしない。
 */
const REWIND = {
  10: () => {},
  9: () => {},
  // タイトル画面の背景・BGM 設定と、物語末尾のタイトル画面遷移コマンド
  8: (s) => {
    if (!s.config.ui?.title) throw new Error("8 章の前へ巻き戻せません。liminalia.json に ui.title がありません");
    delete s.config.ui.title;
    if (Object.keys(s.config.ui).length === 0) delete s.config.ui;
    s.scenario = drop(8, s.scenario, (l) => l.startsWith("@title-screen "), "@title-screen");
  },
  // 選んだ本を変数に入れ、文章の中で使う
  7: (s) => {
    s.scenario = drop(7, s.scenario, (l) => /^@set game\.book = /.test(l), "@set game.book");
    s.scenario = replace(7, s.scenario, "栞「{= game.book}、返しに来たときに感想を聞かせてくださいね」", "栞「返しに来たときに、感想を聞かせてくださいね」");
    s.scenario = replace(7, s.scenario, "借りた{= game.book}を", "借りた本を");
  },
  // 選択肢と、選んだ先のシーン（stars、tales、ending）
  6: (s) => {
    const lines = s.scenario.split("\n");
    const at = lines.indexOf("@choice");
    if (at < 0) throw new Error("6 章の前へ巻き戻せません。シナリオに @choice がありません");
    s.scenario = `${lines.slice(0, at).join("\n")}\n`;
  },
  // BGM と効果音（と、効果音のあとの一行）
  5: (s) => {
    s.scenario = drop(5, s.scenario, (l) => l.startsWith("@bgm "), "@bgm");
    s.scenario = drop(5, s.scenario, (l) => l.startsWith("@se "), "@se");
    s.scenario = drop(5, s.scenario, (l) => l === "　扉の鈴が小さく鳴って、女の子が顔を上げた。", "扉の鈴の一行");
    s.assets.delete("bgm");
    s.assets.delete("sound");
  },
  // キャラクターの栞、立ち絵、台詞
  4: (s) => {
    s.scenario = drop(4, s.scenario, (l) => l.startsWith("@chara "), "@chara");
    s.scenario = drop(4, s.scenario, (l) => l.startsWith("栞「"), "栞の台詞");
    s.cast = { speakers: [], cast: {} };
    s.assets.delete("characters");
  },
  // 背景
  3: (s) => {
    s.scenario = drop(3, s.scenario, (l) => l.startsWith("@bg "), "@bg");
    s.assets.delete("backgrounds");
  },
  // 地の文の二行（白紙のシナリオの「ここから物語を書きます。」に戻す）
  2: (s) => {
    s.blank = true;
  },
};

/** `lim new --blank` で初期化したディレクトリへ指定章の状態を書き込み、配布用プロジェクトを構築する（languages 設定は含めない）。 */
async function writeProject(dir, state) {
  runNew(dir, { title: state.config.title, id: state.config.id, blank: true, language: "ja", quiet: true });
  if (!state.blank) writeFileSync(join(dir, "scenario/start.lim"), state.scenario);
  writeFileSync(join(dir, "cast.json"), `${JSON.stringify(state.cast, null, 2)}\n`);
  const { languages: _languages, ...config } = state.config;
  writeFileSync(join(dir, "liminalia.json"), `${JSON.stringify(config, null, 2)}\n`);
  for (const kind of state.assets) {
    const from = join(final, "assets", kind);
    if (existsSync(from)) cpSync(from, join(dir, "assets", kind), { recursive: true, filter: (f) => !f.endsWith(".DS_Store") });
  }
  await checkProject(dir);
}

/** `lim check --strict` を実行し、エラーまたは警告が 1 件でも出る状態なら配布物作成を中断する。 */
async function checkProject(dir) {
  if (!(await runCheck(dir, false, "ja", { strict: true }))) throw new Error(`巻き戻したプロジェクトがチェックを通りません（${dir}）`);
}

// ---- 英語版プロジェクトの生成 ----

const JA = story("ja");
const EN = story("en");
/** 日本語シナリオ行 → 英語シナリオ行の対応表（台詞は `Speaker "..."` 形式、地の文は字下げなし。英語 UI の Studio 出力に準拠）。 */
const EN_LINES = new Map([
  [`// ${JA.title}`, `// ${EN.title}`],
  ["// 「はじめから」はこのファイルの先頭から始まる（liminalia.json の entry）。", "// New Game starts at the top of this file (entry in liminalia.json)."],
  ...["quiet", "girl", "bell", "chime", "home", "homeBook"].map((k) => [`　${JA[k]}`, EN[k]]),
  ...["hello", "intro", "borrow", "stars", "tales", "thanks", "thanksBook"].map((k) => [`${JA.shiori}「${JA[k]}」`, `${EN.shiori} "${EN[k]}"`]),
  [`- ${JA.pickStars} -> #stars`, `- ${EN.pickStars} -> #stars`],
  [`- ${JA.pickTales} -> #tales`, `- ${EN.pickTales} -> #tales`],
  [`@set game.book = "${JA.bookStars}"`, `@set game.book = "${EN.bookStars}"`],
  [`@set game.book = "${JA.bookTales}"`, `@set game.book = "${EN.bookTales}"`],
  [endingLine(JA), endingLine(EN)],
]);
const JAPANESE = /[぀-ヿ㐀-鿿（）「」、。]/;

/** 日本語版の章シナリオを行単位で英語版へ変換する。対訳表にない日本語行が残った場合はエラーで停止する（物語変更時は story.ts も更新すること）。 */
function englishScenario(chapter, text) {
  return text
    .split("\n")
    .map((line) => {
      const done = (EN_LINES.get(line) ?? line).replace(new RegExp(`^@chara ${JA.shiori} `), `@chara ${EN.shiori} `);
      if (JAPANESE.test(done)) throw new Error(`${chapter} 章の英語の台本を作れません。英語の無い行: ${line}`);
      return done;
    })
    .join("\n");
}

/** 日本語版の各章状態から、英語版チュートリアル用のプロジェクト（英語 UI の Studio で同じ手順を行った構成）を生成する。 */
async function writeEnglishProject(chapter, dir, state) {
  runNew(dir, { title: EN.title, id: state.config.id, blank: true, language: "en", quiet: true });
  if (!state.blank) writeFileSync(join(dir, "scenario/start.lim"), englishScenario(chapter, state.scenario));
  // キャラクター ID と立ち絵ディレクトリ名を英語名（Shiori）に変換する（Studio は characters/<キャラクターID>/ に差分画像を配置するため）
  const rename = (path) => path.replace(new RegExp(`^${JA.shiori}/`), `${EN.shiori}/`);
  const cast = {
    ...state.cast,
    speakers: state.cast.speakers.map((s) => (s === JA.shiori ? EN.shiori : s)),
    cast: Object.fromEntries(
      Object.entries(state.cast.cast).map(([id, entry]) => [
        id === JA.shiori ? EN.shiori : id,
        { ...entry, appearances: Object.fromEntries(Object.entries(entry.appearances).map(([a, app]) => [a, { ...app, variants: Object.fromEntries(Object.entries(app.variants).map(([v, variant]) => [v, { ...variant, image: rename(variant.image) }])) }])) },
      ]),
    ),
  };
  writeFileSync(join(dir, "cast.json"), `${JSON.stringify(cast, null, 2)}\n`);
  const { languages: _languages, ...config } = state.config;
  writeFileSync(join(dir, "liminalia.json"), `${JSON.stringify({ ...config, title: EN.title, languages: ["en"] }, null, 2)}\n`);
  for (const kind of state.assets) {
    const from = join(final, "assets", kind);
    if (!existsSync(from)) continue;
    cpSync(from, join(dir, "assets", kind), { recursive: true, filter: (f) => !f.endsWith(".DS_Store") });
    if (kind === "characters" && existsSync(join(dir, "assets/characters", JA.shiori))) renameSync(join(dir, "assets/characters", JA.shiori), join(dir, "assets/characters", EN.shiori));
  }
  await checkProject(dir);
}

const pick = process.argv.slice(2).map(Number);
for (const n of pick) if (!Number.isInteger(n) || n < 1 || n > CHAPTERS) throw new Error(`章の番号は 1〜${CHAPTERS} です: ${n}`);
const wanted = new Set(pick.length > 0 ? pick : Array.from({ length: CHAPTERS }, (_, i) => i + 1));

const work = mkdtempSync(join(tmpdir(), "liminalia-chapters-"));
const downloads = join(site, "public/downloads");
mkdirSync(join(downloads, "en"), { recursive: true });
try {
  // 最終章（完成版）から第 1 章へ向かって順番に状態を巻き戻しながら出力する
  const state = finalState();
  for (let n = CHAPTERS; n >= 1; n--) {
    if (wanted.has(n)) {
      console.log(`● ${n} 章の終わり`);
      const folder = `tutorial-ch${nn(n)}`;
      const dir = join(work, folder);
      await writeProject(dir, state);

      await zipFolder(work, folder, join(downloads, `${folder}.zip`));
      console.log(`  public/downloads/${folder}.zip`);

      // 英語版チュートリアルの章完了プロジェクト（英語を原文言語として構築）
      const enWork = join(work, "en");
      await writeEnglishProject(n, join(enWork, folder), state);
      await zipFolder(enWork, folder, join(downloads, "en", `${folder}.zip`));
      console.log(`  public/downloads/en/${folder}.zip`);

      const out = join(site, "public", `play-tutorial-ch${nn(n)}`);
      rmSync(out, { recursive: true, force: true });
      if (!SAME_AS_FINAL.has(n)) {
        // 試遊用ビルドは別ディレクトリへコピーしてから書き出す（project id を分離し、ZIP 配布用フォルダにビルド中間物を残さないため）
        const play = join(work, `play-${nn(n)}`);
        cpSync(dir, play, { recursive: true });
        // 英語版ページから `?lang=en` で試遊できるよう、完成版の翻訳ファイル（lang/）と languages 設定もコピーする（未到達行の翻訳エントリは無視される）
        const langDir = join(site, "tutorial", "lang");
        if (existsSync(langDir)) cpSync(langDir, join(play, "lang"), { recursive: true });
        const id = `${state.config.id}_ch${nn(n)}`;
        writeFileSync(join(play, "liminalia.json"), `${JSON.stringify({ ...state.config, id }, null, 2)}\n`);
        // アセットが 1 つも存在しない第 1・2 章で `lim build` が空の assets/ を扱えず失敗するのを避けるため、
        // 試遊用ビルドにのみ 1×1 のダミー PNG を配置するワークアラウンド
        if ([...state.assets].every((kind) => !existsSync(join(final, "assets", kind)) || readdirSync(join(final, "assets", kind)).length === 0)) {
          writeFileSync(join(play, "assets/images/blank.png"), Buffer.from(BLANK_PNG, "base64"));
        }
        // Vite のバンドルとプラグインはプロセスごとに解放する。全章分を同居させるとピークメモリが増える。
        execFileSync(process.execPath, [lim, "build", play, "browser", "--no-verify"], { cwd: engine, stdio: ["ignore", "pipe", "pipe"] });
        cpSync(join(play, "dist/browser", id), out, { recursive: true });
        console.log(`  public/play-tutorial-ch${nn(n)}/`);
      }
    }
    if (n > 1) REWIND[n](state);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
