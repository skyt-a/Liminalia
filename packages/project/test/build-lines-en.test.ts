import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { JAPANESE, japaneseArguments } from "../../lang/test/source-strings.ts";
import { englishBuildLine } from "../src/build-lines-en.ts";

const PACKAGES = resolve(import.meta.dirname, "../..");

const BUILD_DIR = "cli/src/commands/build";
const BUILD_FILES = [
  `${BUILD_DIR}.ts`,
  ...readdirSync(resolve(PACKAGES, BUILD_DIR), { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts"))
    .map((file) => `${BUILD_DIR}/${file}`),
];

/** ビルド進捗メッセージを出力するソースファイル一覧（lim build、lim patch、デスクトップ版エンジン実行処理など）。 */
const PROGRESS_FILES = [...BUILD_FILES, "cli/src/commands/patch.ts", "cli/src/compress.ts", "cli/src/fonts.ts", "cli/src/mobile/android.ts", "cli/src/mobile/ios.ts", "cli/src/sign/mac.ts", "cli/src/sign/windows.ts", "cli/src/installer/nsis.ts", "cli/src/seed.ts", "studio-desktop/src/engine/run.ts", "cli/src/commands/check.ts"];

/** 1 行のメッセージを組み立てるための部分文字列セット（完成形の文は翻訳パターン側でカバーされる）。 */
const PARTS = new Set(["（公証まで実施）", "（公証の設定がないため署名のみ。ダウンロードして開くと警告が出る場合があります）", "外部の署名ツール（X）", "証明書（X）", "。開発用の鍵で署名しました。ストアで公開するときは Android の署名設定で鍵を指定してください", "版 X の本体に入れる", "前の書き出しの版が分からないため、どの版にも入る", "。前の書き出しと同じ鍵で暗号化", "、キャラクター", "、翻訳 X", "登録されたエディションがありません", "なし", "ブラウザ版の公開フォルダ", "ゲームのフォルダ"]);

describe("書き出しの経過の英語", () => {
  it("経過の行（step・console）と止まったときの文（fail）が、すべて表に当てはまる", () => {
    const lines = [...japaneseArguments(PACKAGES, PROGRESS_FILES, new Set(["step", "console.log", "console.warn", "console.error"])), ...japaneseArguments(PACKAGES, BUILD_FILES, new Set(["fail"]))];
    expect(lines.length).toBeGreaterThan(100);
    const missing = lines.filter(({ text }) => !PARTS.has(text)).filter(({ text }) => JAPANESE.test(englishBuildLine(text))).map(({ where, text }) => `${where} ${text}`);
    expect(missing).toEqual([]);
  });

  it("頭の空白と印を保つ", () => {
    expect(englishBuildLine("● チェック")).toBe("● Check");
    expect(englishBuildLine("  zip に圧縮")).toBe("  Compressing to zip");
    expect(englishBuildLine("  dist/game-win（12.3 MB）")).toBe("  dist/game-win (12.3 MB)");
    expect(englishBuildLine("")).toBe("");
  });

  it("参照しているのに書き出しに入らない素材の警告と、配る形の行も訳す", () => {
    expect(englishBuildLine("  警告: part1/side.lim:3: 素材 backgrounds/a.bmp は書き出しに入らない種類のファイルです（.bmp）")).toBe("  Warning: part1/side.lim:3: The asset backgrounds/a.bmp is a kind of file that isn't exported (.bmp)");
    expect(englishBuildLine("  （書き出しに入るのは .png .jpg です。書き出したゲームでは読み込めません）")).toBe("  (Exports include .png .jpg. The exported game can't load them)");
    expect(englishBuildLine("  dist/browser/game.zip（1.5 MB。index.html が zip の一番上）")).toBe("  dist/browser/game.zip (1.5 MB; index.html is at the top of the zip)");
  });

  it("古いソースマップの整理を訳す", () => {
    expect(englishBuildLine("古いソースマップを 2 件整理しました（120 KB、最新 3 件を保持）")).toBe("Cleaned up 2 old source map backups (120 KB, keeping the latest 3)");
    expect(englishBuildLine("古いソースマップを 1 件整理しました（60 KB、最新 3 件を保持）")).toBe("Cleaned up 1 old source map backup (60 KB, keeping the latest 3)");
  });

  it("デスクトップ版の CPU の誤りを訳す（LIMINALIA_ARCH の案内も）", () => {
    expect(englishBuildLine("書き出しを中止しました: Windows 版の CPU（build.windows.arch）は x64、arm64、ia32 のどれかです: universal")).toBe("Export stopped: The Windows CPU (build.windows.arch) must be one of x64, arm64, ia32: universal");
    expect(
      englishBuildLine("書き出しを中止しました: Mac 版の CPU（LIMINALIA_ARCH）は universal、arm64、x64 のどれかです: ia32。LIMINALIA_ARCH はどの書き出し先にも効くので、先ごとに決めるなら LIMINALIA_MAC_ARCH、LIMINALIA_WINDOWS_ARCH、LIMINALIA_LINUX_ARCH に書きます"),
    ).toBe("Export stopped: The Mac CPU (LIMINALIA_ARCH) must be one of universal, arm64, x64: ia32. LIMINALIA_ARCH applies to every target; to set it per target, use LIMINALIA_MAC_ARCH, LIMINALIA_WINDOWS_ARCH and LIMINALIA_LINUX_ARCH");
  });

  it("空きが足りずに止めた行も訳す", () => {
    expect(englishBuildLine("書き出しを中止しました: 空き容量が足りません: 素材のコピーに 3.48 GB 必要ですが、保存先（dist）のディスク空き容量は 3.40 GB です。空き容量を確保してからもう一度書き出してください")).toBe(
      "Export stopped: Not enough free space: copying assets needs 3.48 GB, but the disk for dist has 3.40 GB free. Free up disk space and export again",
    );
    // ビルド全体の必要空き容量見積もり
    expect(englishBuildLine("  空きの見込み: 約 1.20 GB（書き出し先（dist）のディスク空き容量 80.00 GB）")).toBe("  Estimated space: about 1.20 GB (80.00 GB free on the disk for the export folder (dist))");
    expect(englishBuildLine("  空きの見込み: 約 1.20 GB（書き出し先のディスク空き容量 80.00 GB）")).toBe("  Estimated space: about 1.20 GB (80.00 GB free on the disk for the export folder)");
    expect(englishBuildLine("書き出しを中止しました: 空き容量が足りません: 書き出しに約 6.10 GB 必要ですが、書き出し先（dist）のディスク空き容量は 5.00 GB です（アプリ本体、暗号化、配布用ファイルの分を含めた見込み）。空き容量を確保してからもう一度書き出してください")).toBe(
      "Export stopped: Not enough free space: the export needs about 6.10 GB, but the disk for the export folder (dist) has 5.00 GB free (including the app body, encryption and distribution files). Free up disk space and export again",
    );
  });

  it("組み立てて作る行も訳す", () => {
    expect(englishBuildLine("  シナリオ 1、データ 2、素材 3、キャラクター、翻訳 en")).toBe("  Scripts 1, data 2, assets 3, characters, translations en");
    expect(englishBuildLine("パッチ p1（バージョン 1.0 の本体向け。前の書き出しと同じ鍵で暗号化）:")).toBe("Patch p1 (for the game at version 1.0; encrypted with the same key as the previous export):");
    expect(englishBuildLine("  Mac 版の署名: Dev ID（公証まで実施）")).toBe("  Mac signing: Dev ID (with notarization)");
  });

  it("途中の lim check の行も読み替える", () => {
    expect(englishBuildLine("start:3 error [unknown-command] コマンド @nope はありません")).toBe("start:3 error [unknown-command] There's no command @nope");
    expect(englishBuildLine("    → ファイルの先頭に @use common を書きます")).toBe("    → Write @use common at the top of the file");
    expect(englishBuildLine("2 ファイル、エラー 1 件、警告 0 件")).toBe("2 files, 1 error, 0 warnings");
    // 件数が 1 の場合は単数形になることを確認
    expect(englishBuildLine("1 ファイル、エラー 0 件、警告 1 件、情報 1 件")).toBe("1 file, 0 errors, 1 warning, 1 note");
    expect(englishBuildLine("# インポートの報告（1 ファイル）")).toBe("# Import report (1 file)");
    expect(englishBuildLine("本文の一致: 1 / 1 ファイル（12 ページ）")).toBe("Text matches: 1 / 1 file (12 pages)");
  });

  it("--force の案内を残す（パッチの画面がこの字を探して「もう一度押す」を出す）", () => {
    expect(englishBuildLine("  シナリオ、データ、素材の差分だけでパッチを作る場合は --force を付けて実行してください（本体や設定の変更は含まれません）。")).toContain("--force");
  });

  it("インポートの報告の頭（lim import と、書き出しの途中のインポート）も訳す", () => {
    const head = [
      "# インポートの報告（3 ファイル）",
      "",
      "| 結果 | 件数 | 割合 |",
      "|---|---:|---:|",
      "| mapped | 10 | 100.00% |",
      "- 構文エラー（再読み込み）: 0 件",
      "- コマンドのチェックエラー: 1 件",
      "- 本文の一致: 3 / 3 ファイル（12 ページ）",
      "- 変換しないファイル: なし",
      "- 変換しないファイル: first.ks / make.ks",
      "- マクロ: 2 個を macros.lim の @define にしました（使うファイルには @use macros を書いています）",
      "- マクロ: @define にしたものはありません",
      "詳細: data/import-report.md",
    ];
    expect(head.map(englishBuildLine)).toEqual([
      "# Import report (3 files)",
      "",
      "| Result | Count | Share |",
      "|---|---:|---:|",
      "| mapped | 10 | 100.00% |",
      "- Syntax errors (on rereading): 0",
      "- Command check errors: 1",
      "- Text matches: 3 / 3 files (12 pages)",
      "- Files not converted: none",
      "- Files not converted: first.ks / make.ks",
      "- Macros: 2 turned into @define in macros.lim (files that use them have @use macros)",
      "- Macros: none turned into @define",
      "Full report (in Japanese): data/import-report.md",
    ]);
  });

  it("知らない行（外の道具の出力）はそのまま", () => {
    expect(englishBuildLine("vite v8.0.0 building for production...")).toBe("vite v8.0.0 building for production...");
    expect(englishBuildLine("知らない行です")).toBe("知らない行です");
  });
});
