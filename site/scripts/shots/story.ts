/**
 * チュートリアル題材「図書室の栞」の日英シナリオテキスト定義。
 * Studio 撮影時に入力する文言や、機能別ガイド撮影用に追加するサンプル文言の元データとして使う。
 * 英語版チュートリアルは英語を原文言語とするプロジェクトとして作成し、公開用の完成版（tutorial/）は日本語を原文として
 * 英語翻訳ファイル（tutorial/lang/en.json）もこのデータから生成する（writeTranslation）。
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runI18n } from "../../../packages/cli/src/commands/i18n.ts";

export type Lang = "ja" | "en";

export interface Story {
  /** 作品タイトル（新規プロジェクト作成画面で入力する名前）。 */
  title: string;
  /** キャラクター ID と話者の名前。 */
  shiori: string;
  /** 地の文（先頭の字下げは Studio が付けるので書かない）。 */
  quiet: string;
  girl: string;
  bell: string;
  /** 台詞（括弧の中だけ）。 */
  hello: string;
  intro: string;
  borrow: string;
  /** 選択肢の文。 */
  pickStars: string;
  pickTales: string;
  /** 各選択肢の分岐先テキスト。 */
  stars: string;
  tales: string;
  chime: string;
  thanks: string;
  home: string;
  /** 7 章: 変数に入れる本の名前と、それを使う二行。 */
  bookStars: string;
  bookTales: string;
  thanksBook: string;
  homeBook: string;
  /** 8 章: 物語の終わりの「タイトル画面へ戻る」に書く結末の名前（title=）。 */
  endingTitle: string;
  /** 第1章のプロジェクト作成時に Studio が初期挿入するテンプレート行。 */
  starter: string;
  // ---- Studio ガイド撮影用の追加データ（完成版の tutorial/ には含めない） ----
  /** after/epilogue.lim 用の地の文と台詞（構文チェック撮影用に差分名のタイポと句読点重複を意図的に含める）。 */
  epilogueProse: string;
  epilogueWelcome: string;
  epilogueAsk: string;
  /** ごみ箱に入れる下書きの一行。 */
  draft: string;
  /** テキストのインポートに貼る文。 */
  importText: string;
  /** キャラクターのメモ。 */
  memo: string;
  /** コメント。 */
  comment: string;
  /** 書き出し画面のエディション一覧。 */
  editions: string[];
}

const JA: Story = {
  title: "図書室の栞",
  shiori: "栞",
  quiet: "放課後の図書室は、いつもより静かだった。",
  girl: "返却の棚の前で、見慣れない女の子が本を抱えている。",
  bell: "扉の鈴が小さく鳴って、女の子が顔を上げた。",
  hello: "こんにちは。この図書室ははじめてですか？",
  intro: "わたしは栞。ここで本の整理を手伝っています",
  borrow: "よかったら、一冊借りていきませんか",
  pickStars: "星の図鑑を借りる",
  pickTales: "古い童話集を借りる",
  stars: "星の図鑑ですか。今夜は晴れるそうですよ",
  tales: "童話集……。わたしも小さいころ、よく読みました",
  chime: "下校のチャイムが鳴った。",
  thanks: "返しに来たときに、感想を聞かせてくださいね",
  home: "帰り道、借りた本を胸に抱えて、坂をくだった。",
  bookStars: "星の図鑑",
  bookTales: "童話集",
  thanksBook: "{= game.book}、返しに来たときに感想を聞かせてくださいね",
  homeBook: "帰り道、借りた{= game.book}を胸に抱えて、坂をくだった。",
  endingTitle: "帰り道",
  starter: "ここから物語を書きます",
  epilogueProse: "次の日の放課後、図書室の扉を開けた。",
  epilogueWelcome: "おかえりなさい。。",
  epilogueAsk: "感想、聞かせてくださいね",
  draft: "下書き",
  importText: "栞「この本、続きもあるんですよ」\n　栞は棚の上の段を指さした。\n【栞】取ってきますね。",
  memo: "図書委員。放課後は返却の棚の整理を手伝っている。",
  comment: "チャイムの前に、窓の外が暗くなる一文があるとよさそう",
  editions: ["体験版", "全年齢版"],
};

const EN: Story = {
  title: "Shiori of the Library",
  shiori: "Shiori",
  quiet: "After school, the library was quieter than usual.",
  girl: "By the returns shelf stood a girl I had never seen before, with an armful of books.",
  bell: "The bell on the door gave a small ring, and the girl looked up.",
  hello: "Hello. Is this your first time in the library?",
  intro: "I'm Shiori. I help keep the books in order here.",
  borrow: "Would you like to borrow a book before you go?",
  pickStars: "Borrow the star atlas",
  pickTales: "Borrow the old book of fairy tales",
  stars: "The star atlas? I hear the sky will be clear tonight.",
  tales: "Fairy tales... I read them all the time when I was little.",
  chime: "The chime rang to send everyone home.",
  thanks: "When you bring it back, tell me what you thought.",
  home: "On the way home, I walked down the hill, holding the book to my chest.",
  bookStars: "star atlas",
  bookTales: "book of fairy tales",
  thanksBook: "When you bring back the {= game.book}, tell me what you thought.",
  homeBook: "On the way home, I walked down the hill, holding the {= game.book} to my chest.",
  endingTitle: "The Way Home",
  starter: "Your story starts here",
  epilogueProse: "The next day after school, I opened the library door.",
  epilogueWelcome: "Welcome back!",
  epilogueAsk: "Tell me what you thought.",
  draft: "Draft",
  importText: `Shiori "This book has a sequel, you know."\nShiori pointed to the top shelf.\nShiori: I'll go get it.`,
  memo: "Library committee member. Helps sort the returns shelf after school.",
  comment: "A line before the chime about the sky getting dark outside might be nice.",
  editions: ["Trial", "All ages"],
};

export function story(lang: Lang): Story {
  return lang === "en" ? EN : JA;
}

/**
 * 台詞行を組み立てる（日本語は 話者「…」、英語は 話者 "…": Studio の「台詞」パーツと同じ書式）。
 * 「{= game.book}、…」のように先頭が英字の日本語台詞もあるため、仮名・漢字の有無で日本語か判定する。
 */
export const say = (s: Story, text: string) => (/[\u3040-\u30ff\u3400-\u9fff]/.test(text) ? `${s.shiori}「${text}」` : `${s.shiori} "${text}"`);
/**
 * 地の文の行を組み立てる。日本語は Studio の「地の文」パーツと同様に先頭へ全角空白の字下げを付け、
 * 英語テキストには字下げを付けない（Studio は原文言語が日本語のプロジェクトのみ自動字下げする）。
 */
export const prose = (text: string) => (/^[\x00-\x7F“‘…]/.test(text) ? text : `　${text}`);

/** 8 章で物語の終わりに書く結末の種類（@title-screen の ending=）。 */
export const ENDING_KIND = "good";

/** 第8章で末尾の地の文の直後に追加するエンディング遷移行（「タイトルへ」パーツで ending と title を指定した形式。空白を含まない値は引用符なしで出力される）。 */
export const endingLine = (s: Story) => `@title-screen ending=${ENDING_KIND} title=${/\s/.test(s.endingTitle) ? `"${s.endingTitle}"` : s.endingTitle}`;

/** 第6章で選択肢の分岐先シーンをまとめて記述するコードブロック（「コードで見ると」の記載内容と一致）。 */
export function branches(s: Story): string {
  return `
# stars
@chara ${s.shiori} surprised
${say(s, s.stars)}
@jump #ending

# tales
@chara ${s.shiori} think
${say(s, s.tales)}

# ending
@se chime.wav
${prose(s.chime)}
@chara ${s.shiori} smile
${say(s, s.thanks)}
@scene-change hill_dusk.webp
${prose(s.home)}
`;
}

/** 構文チェック等の撮影用にサブフォルダへ配置するシナリオファイル内容（意図的なエラー例を含む）。 */
export function epilogue(s: Story): string {
  return `# epilogue\n@bg hill_dusk.webp\n${prose(s.epilogueProse)}\n@chara ${s.shiori} smlie\n${say(s, s.epilogueWelcome)}\n${say(s, s.epilogueAsk)}\n`;
}

/**
 * 公開用のチュートリアル完成版（日本語原文）に英語翻訳を追加する。
 * liminalia.json の languages に "en" を追加し、lang/en.json のテンプレートを生成した上で対訳テキストを反映する。
 * 英語の台詞は “ ” で囲み、地の文の字下げは行わない。変数 game.book は式評価値で翻訳対象外となるため、@set 側の文字列リテラルも英語訳を登録する。
 */
export async function writeTranslation(dir: string): Promise<void> {
  const configFile = join(dir, "liminalia.json");
  const config = JSON.parse(readFileSync(configFile, "utf8")) as Record<string, unknown>;
  config.languages = ["ja", "en"];
  writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);
  if (!(await runI18n(dir, "en"))) throw new Error("英語の訳のファイルを作れませんでした");
  // @set で代入する文字列リテラル（本の名前）や作品タイトルも翻訳対象に含める（英語選択時に game.book へ英語名が入るようにする）
  const pairs: [string, string][] = [
    [JA.title, EN.title],
    [JA.bookStars, EN.bookStars],
    [JA.bookTales, EN.bookTales],
    [prose(JA.quiet), EN.quiet],
    [prose(JA.girl), EN.girl],
    [prose(JA.bell), EN.bell],
    [`「${JA.hello}」`, `“${EN.hello}”`],
    [`「${JA.intro}」`, `“${EN.intro}”`],
    [`「${JA.borrow}」`, `“${EN.borrow}”`],
    [JA.pickStars, EN.pickStars],
    [JA.pickTales, EN.pickTales],
    [`「${JA.stars}」`, `“${EN.stars}”`],
    [`「${JA.tales}」`, `“${EN.tales}”`],
    [prose(JA.chime), EN.chime],
    [`「${JA.thanksBook}」`, `“${EN.thanksBook}”`],
    [prose(JA.homeBook), EN.homeBook],
    [JA.endingTitle, EN.endingTitle],
  ];
  const file = join(dir, "lang/en.json");
  const tr = JSON.parse(readFileSync(file, "utf8")) as { speakers: Record<string, string>; lines: Record<string, { source: string; text: string }> };
  tr.speakers[JA.shiori] = EN.shiori;
  const missing: string[] = [];
  for (const [source, text] of pairs) {
    const entry = Object.values(tr.lines).find((l) => l.source === source);
    if (entry) entry.text = text;
    else missing.push(source);
  }
  const untranslated = Object.values(tr.lines).filter((l) => !l.text).map((l) => l.source);
  if (missing.length || untranslated.length) throw new Error(`英語の訳が合いません。シナリオに無い文: ${missing.join(" / ") || "なし"}。訳の無い文: ${untranslated.join(" / ") || "なし"}`);
  writeFileSync(file, `${JSON.stringify(tr, null, 2)}\n`);
}

/**
 * チュートリアル完了時点の期待シナリオ全文（tutorial/scenario/start.lim の内容）。
 * チュートリアル撮影では生成されたシナリオがこれと一致することを検証してから完成版を更新する（操作ずれで崩れた内容の上書きを防ぐため）。
 * 英語版の機能別ガイド撮影でもこれをベースプロジェクトの初期シナリオとして使う。チュートリアル手順を変更した場合はここも更新する。
 */
export function finalScenario(lang: Lang): string {
  const s = story(lang);
  return [
    `// ${s.title}`,
    lang === "en" ? "// New Game starts at the top of this file (entry in liminalia.json)." : "// 「はじめから」はこのファイルの先頭から始まる（liminalia.json の entry）。",
    "",
    "# start",
    "@bgm quiet_night.wav volume=40",
    "@bg library.webp",
    prose(s.quiet),
    prose(s.girl),
    "@se chime.wav",
    prose(s.bell),
    `@chara ${s.shiori} normal`,
    say(s, s.hello),
    `@chara ${s.shiori} smile`,
    say(s, s.intro),
    say(s, s.borrow),
    "@choice",
    `- ${s.pickStars} -> #stars`,
    `- ${s.pickTales} -> #tales`,
    "@end",
    "",
    "# stars",
    `@set game.book = "${s.bookStars}"`,
    `@chara ${s.shiori} surprised`,
    say(s, s.stars),
    "@jump #ending",
    "",
    "# tales",
    `@set game.book = "${s.bookTales}"`,
    `@chara ${s.shiori} think`,
    say(s, s.tales),
    "",
    "# ending",
    "@se chime.wav",
    prose(s.chime),
    `@chara ${s.shiori} smile`,
    say(s, s.thanksBook),
    "@scene-change hill_dusk.webp",
    prose(s.homeBook),
    endingLine(s),
    "",
  ].join("\n");
}
