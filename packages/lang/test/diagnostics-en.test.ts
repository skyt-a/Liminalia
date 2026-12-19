import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { check, checkAutoLayout, DIAGNOSTIC_CODES_EN, englishDiagnostic, parse, translateDiagnosticText, type Diagnostic } from "../src/index.ts";
import { diagnosticCodes, JAPANESE, japaneseArguments, japaneseStrings } from "./source-strings.ts";

const PACKAGES = resolve(import.meta.dirname, "../..");

/** 診断メッセージを生成するソースファイル一覧（lang の構文解析・静的チェック・設定検証、ランタイム診断、CLI / Studio のチェック処理、プラグイン検証）。 */
const DIAGNOSTIC_FILES = [
  "lang/src/args.ts",
  "lang/src/expr.ts",
  "lang/src/inline.ts",
  "lang/src/html.ts",
  "lang/src/parser.ts",
  "lang/src/check.ts",
  "lang/src/project.ts",
  "lang/src/cast.ts",
  "lang/src/missing-assets.ts",
  "lang/src/voice-lock.ts",
  "lang/src/variables.ts",
  "lang/src/flow-check.ts",
  "lang/src/sprite-flicker.ts",
  "lang/src/sound-check.ts",
  "lang/src/encoding.ts",
  "lang/src/config-check.ts",
  "lang/src/migrate.ts",
  "lang/src/endings.ts",
  "lang/src/scenario-test.ts",
  "runtime/src/headless.ts",
  "lang/src/extra.ts",
  "lang/src/cg.ts",
  "lang/src/command-defaults.ts",
  "lang/src/ui.ts",
  "lang/src/ui-css.ts",
  "lang/src/items.ts",
  "lang/src/font-tables.ts",
  "lang/src/tone.ts",
  "lang/src/i18n.ts",
  "lang/src/punctuation.ts",
  "lang/src/suppress.ts",
  "lang/src/scene-change.ts",
  "lang/src/command-lint.ts",
  "lang/src/chapters.ts",
  "lang/src/auto-layout.ts",
  "lang/src/screen-templates.ts",
  "runtime/src/coverage.ts",
  "runtime/src/runtime.ts",
  "runtime/src/commands.ts",
  "runtime/src/commands-play.ts",
  "runtime/src/value.ts",
  "cli/src/commands/check.ts",
  "plugin-host/src/project-check.ts",
];

/** 診断メッセージ本体ではない日本語リテラルや部分文字列（翻訳が外側テンプレート側で行われる断片など）。 */
const NOT_MESSAGES = new Set([
  // i18n.ts の言語表示名
  "日本語",
  "简体中文",
  "繁體中文",
  // メッセージ組み立て用の接続詞・接尾辞（check.ts の " と " / " を書きます"、voice-lock.ts の " ほか"、coverage.ts の内部ラベルなど）
  " と ",
  " を書きます",
  " ほか",
  "・",
  "別ファイルへ",
  // デフォルトの回避対象エンディング文字列（endings.ts、タイトル照合用）
  "デッドエンド",
  "ゲームオーバー",
  // 真偽値の誤記候補として照合する日本語文字列（check.ts）
  "はい",
  "オン",
  "いいえ",
  "オフ",
  // ランタイム内部の不変条件アサーション文字列（runtime.ts）
  "式は literalValue に渡さない",
  // lim check の集計サマリーと --strict 終了メッセージ（個別診断ではなく lim check --lang en 側で翻訳を持つ）
  "\nX ファイル、エラー X 件、警告 X 件",
  "\nX ファイル、エラー X 件、警告 X 件X",
  "、情報 X 件",
  "警告が X 件あります（--strict は警告も失敗にします）",
  "--strict のため、警告があるので失敗にします",
  // lim build 実行前のドラフト除外通知（診断オブジェクトではない）
  "  下書きの X ファイル（X）は書き出さないので、チェックの結果に数えません",
  // coverage.ts のルート終端種別ラベル（lim coverage のレポート見出し用）
  "ファイルの終わり（X）",
  "終わらない（X で手数の上限）",
  "エラーで止まった（X）",
  "止まった（X）",
]);

describe("診断の英語", () => {
  it("全ての code に英語がある（ソースから集めた code と突き合わせる）", () => {
    const codes = diagnosticCodes(PACKAGES, [...DIAGNOSTIC_FILES, "studio/src/server/workspace.ts", "studio/src/client/model/assets.ts"]);
    // プラグイン check 実行時のエンジン側ラッパー診断コード（動的コード渡しのため手動追加）
    for (const c of ["plugin-check-failed", "plugin-check-invalid"]) codes.add(c);
    expect(codes.size).toBeGreaterThan(90);
    expect([...codes].filter((c) => !DIAGNOSTIC_CODES_EN[c]).sort()).toEqual([]);
  });

  it("code の一文に日本語が混ざっていない", () => {
    expect(Object.entries(DIAGNOSTIC_CODES_EN).filter(([, v]) => JAPANESE.test(v))).toEqual([]);
  });

  it("ソースの日本語の文が、すべて表の形に当てはまり、英語に日本語が残らない", () => {
    const missing = [...japaneseStrings(PACKAGES, DIAGNOSTIC_FILES), ...japaneseArguments(PACKAGES, ["std/src/commands/anim.ts", "std/src/commands/act.ts"], new Set(["EvalError"]))]
      .filter(({ text }) => !NOT_MESSAGES.has(text))
      .filter(({ text }) => {
        const en = translateDiagnosticText(text.trim());
        return en === null || JAPANESE.test(en);
      })
      .map(({ where, text }) => `${where} ${text}`);
    expect(missing).toEqual([]);
  });

  it("入れ子の文も訳す（パラメータの値の誤り・設定の項目）", () => {
    expect(translateDiagnosticText("x: 数値が必要です")).toBe("x: A number is required");
    expect(translateDiagnosticText("ui.text.color は文字列で書きます")).toBe("ui.text.color must be a string");
    expect(translateDiagnosticText("ui.text.size は数値で書きます")).toBe("ui.text.size must be a number");
    expect(translateDiagnosticText("foo() の引数は 1〜2 つです（3 つ書いてあります）")).toBe("foo() takes 1 to 2 arguments (3 written)");
    expect(translateDiagnosticText("ユイ のボイスが 2 件ありません: a、b ほか")).toBe("ユイ is missing 2 voice files: a, b and more");
    // 数値が 1 の場合は単数形に展開される（カタログの {1|argument} 記法）
    expect(translateDiagnosticText("ユイ のボイスが 1 件ありません: a")).toBe("ユイ is missing 1 voice file: a");
    expect(translateDiagnosticText("foo() の引数は 1 つです（2 つ書いてあります）")).toBe("foo() takes 1 argument (2 written)");
    expect(translateDiagnosticText("foo() の引数は 1 つ以上です（0 つ書いてあります）")).toBe("foo() takes 1 or more arguments (0 written)");
    expect(translateDiagnosticText("@x の名前なしのパラメータは 1 個までです")).toBe("@x takes at most 1 unnamed parameter");
    expect(translateDiagnosticText("ユイ の default の標準の差分が設定されていないため、差分を書かずに表示すると最初の smile になります")).toBe("ユイ's default has no standard variant, so showing it without a variant uses the first one, smile");
  });

  it("autoLayout の誤りは、どの項目のどの値かを英語でも言う（2026-11-19 の L9）", () => {
    const cast = { A: { appearances: { default: { variants: { normal: { frame: { positions: { "left-wide": {} } } } } } } } };
    const ds = checkAutoLayout({ enter: "Start", positions: { "2": ["left", "mid"] }, byCount: { "0": {}, "3": { left: "nowhere" } } }, cast);
    const en = ds.map((d) => englishDiagnostic(d));
    expect(en.length).toBe(4);
    expect(new Set(en.map((d) => d.message)).size).toBe(4);
    for (const d of en) {
      expect(d.message).not.toMatch(JAPANESE);
      if (d.hint) expect(d.hint).not.toMatch(JAPANESE);
    }
    expect(en.map((d) => d.message).join("\n")).toEqual(expect.stringContaining('"Start"'));
    for (const value of ["mid", "0", "nowhere"]) expect(en.some((d) => d.message.includes(value)), value).toBe(true);
  });

  it("名前は訳さず、順番の違う文も正しい場所に入れる", () => {
    expect(translateDiagnosticText("<a> を閉じる前に </b> があります（タグの入れ子が崩れています）")).toBe("</b> appears before <a> is closed (the tags are badly nested)");
    expect(translateDiagnosticText("ラベル #出口 は 12 行目にもあります")).toBe("The label #出口 is also on line 12");
  });

  it("実際の検査の診断が英語になる（文と直し方）", () => {
    const script = parse("# a\n# a\n@nope\n@if (true\n", "main", { speakers: [] });
    const all: Diagnostic[] = [...script.diagnostics, ...check(script)];
    expect(all.length).toBeGreaterThan(1);
    for (const d of all) {
      const en = englishDiagnostic(d);
      expect(en.message, d.code).not.toMatch(JAPANESE);
      if (en.hint) expect(en.hint, d.code).not.toMatch(JAPANESE);
    }
    // 元の Diagnostic.message 自体は日本語のまま保持される
    expect(all.some((d) => JAPANESE.test(d.message))).toBe(true);
  });

  it("例を手がかりにする診断は、英語では英語の例（exampleEn）を出す", () => {
    const [d] = check(parse("@chara-hide\n", "main", { speakers: [] }));
    // 使用例から補完ヒントを生成する診断は、英語モードでは exampleEn の値を使用する
    expect(d).toMatchObject({ code: "missing-param", hint: "who を追加します: @chara-hide ユイカ", hintEn: "Add who: @chara-hide Akari" });
    expect(englishDiagnostic(d!).hint).toBe("Add who: @chara-hide Akari");
    // exampleEn が未定義のコマンドは example の値をそのまま使用する
    const [bg] = check(parse("@bg time=1s\n", "main", { speakers: [] }));
    expect(bg).toMatchObject({ hint: "image か color を追加します: @bg room_night.jpg time=1s" });
    expect(englishDiagnostic(bg!).hint).toBe("Add image or color: @bg room_night.jpg time=1s");
  });

  it("形が分からない文は code の一文。code も知らなければ原文のまま", () => {
    expect(englishDiagnostic({ code: "unknown-command", message: "見たことのない文" }).message).toBe(DIAGNOSTIC_CODES_EN["unknown-command"]);
    expect(englishDiagnostic({ code: "my-plugin-code", message: "プラグインの文" }).message).toBe("プラグインの文");
  });

  it("プラグインの診断は訳があれば使い、なければ原文のまま（同じ code でも表を使わない）", () => {
    expect(englishDiagnostic({ code: "x", message: "文", messageEn: "text", hint: "案", hintEn: "idea", plugin: "p" })).toEqual({ message: "text", hint: "idea" });
    expect(englishDiagnostic({ code: "unknown-command", message: "数値が必要です", hint: "別の名前にします", plugin: "p" })).toEqual({ message: "数値が必要です", hint: "別の名前にします" });
  });

  it("テストが見る診断のファイルが揃っている（名前を変えたら、この一覧も直す）", () => {
    for (const f of DIAGNOSTIC_FILES) {
      const [pkg, dir, ...rest] = f.split("/");
      expect(readdirSync(join(PACKAGES, pkg!, dir!, ...rest.slice(0, -1)))).toContain(rest.at(-1));
    }
  });
});
