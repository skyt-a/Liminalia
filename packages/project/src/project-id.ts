/**
 * プロジェクト ID（liminalia.json の id）をタイトルやフォルダ名から自動生成する（lim new と Studio の新規作成で共通利用。fs 非依存でブラウザでも動作）。
 * ID はセーブデータの保存ディレクトリ、ビルド出力フォルダ名、アプリ識別子に使用されるため、英数字で始まり英数字・_・- のみで構成する。
 *
 * - 英数字（全角を含む）は半角小文字へ正規化し、- と _ はそのまま残す
 * - ひらがな・カタカナはヘボン式ローマ字へ変換する（「ほしのおか」→ hoshinooka、「を」→ wo、長音「ー」は省略）
 * - 漢字などローマ字化できない文字や空白・記号は区切り文字（_）に置換する
 *
 * 漢字は読みを特定できないため変換せず、変換できた文字数が少ない名前（例:「星の丘」→ no）は採用せずにユーザーの入力を求める
 * （lim new では --id、Studio では ID 入力欄）。
 */

/** プロジェクト ID の最大文字数（Studio の ID 入力欄と共通）。 */
export const PROJECT_ID_MAX = 40;

/** プロジェクト ID に使用できる形式（英数字で始まり、英数字・_・- のみ）。 */
export const PROJECT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/**
 * パス要素として危険な ID かどうかを判定する（パス区切り /・\、制御文字、ドットのみ、空白のみ）。
 * ビルド時に <出力先>/browser/<ID> を削除して再作成するため、loadProject は該当する ID を拒否する。
 * PROJECT_ID_PATTERN に合致しないだけの ID（手書きの my.game など）は読み込みを止めず、lim check で警告する。
 */
export function unsafeProjectId(id: string): boolean {
  return /[/\\\p{Cc}]/u.test(id) || /^[.\s]*$/u.test(id);
}

/** ひらがな 1 文字のローマ字対応表（カタカナはひらがなへ正規化してから参照）。拗音などの小書き文字は直前の音と結合する。 */
const KANA: Record<string, string> = {
  あ: "a", い: "i", う: "u", え: "e", お: "o",
  か: "ka", き: "ki", く: "ku", け: "ke", こ: "ko",
  が: "ga", ぎ: "gi", ぐ: "gu", げ: "ge", ご: "go",
  さ: "sa", し: "shi", す: "su", せ: "se", そ: "so",
  ざ: "za", じ: "ji", ず: "zu", ぜ: "ze", ぞ: "zo",
  た: "ta", ち: "chi", つ: "tsu", て: "te", と: "to",
  だ: "da", ぢ: "ji", づ: "zu", で: "de", ど: "do",
  な: "na", に: "ni", ぬ: "nu", ね: "ne", の: "no",
  は: "ha", ひ: "hi", ふ: "fu", へ: "he", ほ: "ho",
  ば: "ba", び: "bi", ぶ: "bu", べ: "be", ぼ: "bo",
  ぱ: "pa", ぴ: "pi", ぷ: "pu", ぺ: "pe", ぽ: "po",
  ま: "ma", み: "mi", む: "mu", め: "me", も: "mo",
  や: "ya", ゆ: "yu", よ: "yo",
  ら: "ra", り: "ri", る: "ru", れ: "re", ろ: "ro",
  わ: "wa", ゐ: "i", ゑ: "e", を: "wo", ん: "n", ゔ: "vu",
  ぁ: "a", ぃ: "i", ぅ: "u", ぇ: "e", ぉ: "o", ゃ: "ya", ゅ: "yu", ょ: "yo", ゎ: "wa", ゕ: "ka", ゖ: "ke",
};
/** 直前の文字と結合して変換する小書き文字（ゃゅょ、ぁぃぅぇぉ）。 */
const SMALL_Y: Record<string, string> = { ゃ: "a", ゅ: "u", ょ: "o" };
const SMALL_VOWEL: Record<string, string> = { ぁ: "a", ぃ: "i", ぅ: "u", ぇ: "e", ぉ: "o" };

/** 名前から推測したプロジェクト ID。complete は漢字など変換不能な文字が含まれなかったか、usable は ID として採用可能かを表す。 */
export interface ProjectIdGuess {
  id: string;
  complete: boolean;
  usable: boolean;
}

/** カタカナをひらがなへ変換する（ヴ → ゔ を含む）。 */
const hiragana = (ch: string) => {
  const c = ch.codePointAt(0)!;
  return c >= 0x30a1 && c <= 0x30f6 ? String.fromCodePoint(c - 0x60) : ch;
};

/** 名前（タイトルまたはフォルダ名）からプロジェクト ID の候補を生成する。 */
export function projectIdFromName(name: string): ProjectIdGuess {
  const chars = [...name.normalize("NFKC")].map(hiragana);
  let out = "";
  let kept = 0;
  let lost = 0;
  /** 直前の音（小書き文字との結合用。区切り文字の直後は空文字列）。 */
  let last = "";
  let doubled = false;
  const push = (romaji: string) => {
    // 促音「っ」の直後の子音を重ねる（ch の前は t を補って tch にする）
    if (doubled && /^[bcdfghjkmpqrstvwxyz]/.test(romaji)) out += romaji.startsWith("ch") ? "t" : romaji[0];
    doubled = false;
    out += romaji;
    last = romaji;
  };
  for (const ch of chars) {
    if (/^[A-Za-z0-9]$/.test(ch)) {
      push(ch.toLowerCase());
      kept++;
    } else if (ch === "-" || ch === "_") {
      out += ch;
      last = "";
      doubled = false;
    } else if (ch === "っ") {
      doubled = true;
      kept++;
    } else if (ch === "ー") {
      kept++;
    } else if (ch in SMALL_Y && /i$/.test(last) && last.length > 1) {
      // 拗音の結合（きゃ → kya、しゃ → sha、ちゃ → cha、じゃ → ja）
      const head = /^(sh|ch|j)i$/.test(last) ? last.slice(0, -1) : `${last.slice(0, -1)}y`;
      out = out.slice(0, out.length - last.length) + head + SMALL_Y[ch];
      last = head + SMALL_Y[ch];
      kept++;
    } else if (ch in SMALL_VOWEL && last !== "" && /[aiueo]$/.test(last) && last.length > 0) {
      // 外来語系小書き母音の結合（ファ → fa、ティ → ti、ウィ → wi、シェ → she、ツァ → tsa）
      const head = last === "u" ? "w" : last.replace(/(shi|chi|ji)$/, (m) => m.slice(0, -1)).replace(/(tsu|fu|vu|te|de|to|do)$/, (m) => m.slice(0, -1)).replace(/[aiueo]$/, "");
      out = out.slice(0, out.length - last.length) + head + SMALL_VOWEL[ch];
      last = head + SMALL_VOWEL[ch];
      kept++;
    } else if (ch in KANA) {
      push(KANA[ch]!);
      kept++;
    } else {
      // 漢字など変換できない文字数をカウントする（空白・記号はカウントしない）
      if (/[\p{L}\p{N}]/u.test(ch)) lost++;
      out += "_";
      last = "";
      doubled = false;
    }
  }
  const trim = (s: string) => s.replace(/_+/g, "_").replace(/^[_-]+|[_-]+$/g, "");
  const id = trim(trim(out).slice(0, PROJECT_ID_MAX));
  const complete = lost === 0;
  // 全文字変換できた場合は 2 文字以上、一部のみ変換できた場合は変換文字数が未変換文字数以上かつ 3 文字以上のときのみ採用する（例:「星の丘」→ no は不採用）
  const usable = PROJECT_ID_PATTERN.test(id) && (complete ? id.length >= 2 : kept >= lost && id.length >= 3);
  return { id, complete, usable };
}

/**
 * 複数の名前候補（フォルダ名、タイトルの順など）からプロジェクト ID を 1 つ選ぶ。
 * 全文字をローマ字変換できた候補を優先し、無ければ採用条件を満たす部分変換候補を返す。いずれも不適なら null を返し、ユーザー入力を求める。
 */
export function chooseProjectId(names: readonly (string | undefined)[]): ProjectIdGuess | null {
  const guesses = names.filter((n): n is string => typeof n === "string" && n.trim() !== "").map(projectIdFromName);
  return guesses.find((g) => g.usable && g.complete) ?? guesses.find((g) => g.usable) ?? null;
}
