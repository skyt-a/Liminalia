import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { JAPANESE, japaneseStrings } from "../../lang/test/source-strings.ts";
import { S_EN } from "../src/client/strings-en.ts";
import { englishLabel, englishRecordText } from "../src/model/record-text.ts";

/**
 * TaskRecord に日本語で記録されるステータスメッセージ群（進行経過、失敗理由、承認タイトル、相談注記）の英語翻訳テスト。
 * UI が英語表示モードの際、描画直前に client/strings.ts の recordText を通して変換される。
 */
const PACKAGES = resolve(import.meta.dirname, "../..");

describe("記録の文の英語", () => {
  it("作業の経過と失敗の理由", () => {
    expect(englishRecordText("作業コピーを作っています")).toBe("Making the working copy");
    expect(englishRecordText("エージェントを起こしています")).toBe("Starting the agent");
    expect(englishRecordText("エージェントが失敗しました")).toBe("The agent failed");
    expect(englishRecordText("制作画面を閉じたので止まりました")).toBe("Stopped because Studio was closed");
    expect(englishRecordText("尋ねずに許可しました: コマンドを動かす: lim check（作業コピーの中）")).toBe("Allowed without asking: Run a command: lim check (inside the working copy)");
    expect(englishRecordText("尋ねずに許可しました: ファイルを書き換える scenario/start.lim")).toBe("Allowed without asking: Edit a file scenario/start.lim");
  });

  it("つなぎ方の失敗: 終わり方、ログイン、時間切れ（差し込んだ名前とコマンドは残す。続く行はそのまま）", () => {
    expect(englishRecordText("エージェントが終わりました（1）\nTypeError: boom")).toBe("The agent exited (1)\nTypeError: boom");
    expect(englishRecordText("Antigravity にログインしていません。ターミナルで agy を一度起動してログインしてください（auth required）")).toBe("Not logged in to Antigravity. Start agy once in a terminal to log in (auth required)");
    expect(englishRecordText("Codex にログインしていません。ターミナルで codex login を実行してください（401）")).toBe("Not logged in to Codex. Run codex login in a terminal (401)");
    expect(englishRecordText("エージェントの起動（initialize）が 60 秒たっても返りません")).toBe("Starting the agent (initialize) didn't respond within 60 seconds");
  });

  it("相談: 失敗、整合性チェックを読み取れなかった知らせ、校閲", () => {
    expect(englishRecordText("整合性チェックの結果を読み取れませんでした（答えをそのまま出しています）")).toBe("Couldn't read the consistency check result (the answer is shown as it is)");
    expect(englishRecordText("AI の返事が 3 分を超えたので止めました")).toBe("Stopped because the AI's reply took more than 3 minutes");
    expect(englishRecordText("AI の相談が失敗しました")).toBe("The AI consultation failed");
    expect(englishRecordText("校閲結果が行の作りを保てませんでした（2 行目の話者が変わっています、4 行目が本文でなくなっています）。 校閲していない案は出していません。もう一度お試しください。")).toBe(
      "The review didn't keep the structure of the lines (The speaker on line 2 has changed, Line 4 is no longer text). No unreviewed proposal is shown. Please try again.",
    );
    expect(englishRecordText("### 案の意図\n短く言い切らせました\n\n### 校閲結果\n全行を監査し、校正案を確かめました。")).toBe("### Intent of the proposal\n短く言い切らせました\n\n### Review result\nAudited every line and confirmed the proofread proposal.");
  });

  it("案に添える注意（話者、コマンド、素材）と、エンジンのチェックの文", () => {
    expect(englishRecordText("話者に登録していない名前の台詞の形です: ミサキ")).toBe("Looks like dialogue by a name that isn't a registered speaker: ミサキ");
    expect(englishRecordText("コマンドにありません: @spin")).toBe("Not a known command: @spin");
    expect(englishRecordText("素材にないファイルです: cape.png")).toBe("Not a file in the assets: cape.png");
    // エンジンの構文チェックメッセージは英語診断テーブルを使って翻訳する
    expect(englishRecordText("チェック: 文字列が閉じていません")).toBe("Check: The string isn't closed");
    // 診断翻訳テーブルに未登録のメッセージは原文のまま出力する
    expect(englishRecordText("チェック: 表に無い診断の文です")).toBe("Check: 表に無い診断の文です");
  });

  it("案の名前に添わる、選んだ設定の名前（承認の段階）は、画面の英語と同じ言葉になる。エージェントが出した名前はそのまま", () => {
    const levels = S_EN.agents.approvalLevels;
    expect(englishLabel("編集を自動許可")).toBe(levels[""]);
    expect(englishLabel("毎回確認")).toBe(levels.ask);
    expect(englishLabel("すべて自動許可")).toBe(levels.all);
    expect(englishLabel("Opus high 毎回確認")).toBe(`Opus high ${levels.ask}`);
    // 旧表記の記録との互換
    expect(englishLabel("編集は任せる")).toBe(levels[""]);
    expect(englishLabel("毎回尋ねる")).toBe(levels.ask);
    expect(englishLabel("すべて任せる")).toBe(levels.all);
  });

  it("表に無い文（エージェントが書いた文）は、そのまま", () => {
    expect(englishRecordText("灯台の前で別れる結びにしました")).toBe("灯台の前で別れる結びにしました");
    expect(englishRecordText("Read scenario/start.lim")).toBe("Read scenario/start.lim");
  });
});

/** TaskRecord に保存される単体文ではない日本語リテラル（結合後の文で別途検証する断片、AI 向けプロンプト、UI 側で翻訳するラベル、ログなど）の除外パターン。 */
const NOT_RECORD_TEXT = [
  /^作業コピーの(中|外)$/,
  /^ネットワーク$/,
  // 実行後チェックおよび反映処理が API エラー（{ error }）として返すメッセージ（errors-en.ts 側で翻訳される）
  /^実行中のエージェントを中止してから承認の範囲を狭めてください$|^動いている途中です$|^相談には続けて頼めません|^反映したか捨てた仕事には頼めません|^エージェントがもう動いていません$|^作業コピーがありません$|^仕事 X はありません$/,
  // 計画タスクの API エラーメッセージ（errors-en.ts 側で翻訳）およびサブタスクへ送信する日本語プロンプトテンプレート
  /^計画の依頼には続けて頼めません|^子の仕事が終わってから、まとめて反映してください$|^子の仕事が動いているか、まとめ直しています。終わってから、まとめて反映してください$|^親が分けている途中です$|^この計画は直せません$|^台本にないファイルかシーンの仕事があります|^動かし始めた仕事は変えられません$|^この計画は、確認のあとにだけ始められます$|^子の仕事がありません$|^担当が重なっています: 仕事 X と XX$|^ ほか X 組$|^エージェント X が見つかりません$|^計画の依頼ではありません$/,
  /^ファイル全体$|^X\n\n担当: /,
  // メッセージ組み立て用の断片（終了文に続く標準エラー出力や自動校閲失敗メッセージの接頭辞と理由。結合後の全文は上のテストで検証済み）
  /（X）X$/,
  /^X 校閲していない案は出していません|^校閲した全文を受け取れませんでした。$|^校閲結果が行の作りを保てませんでした（X）。$/,
  // AI エージェントへ送信するプロンプトテンプレート（日本語のまま送信する）
  /^X\n\n## 使えるコマンド|^いまの案をチェックしたら|^- 案の X 行目|^## これまでのやり取り|^作者: X|^X 行目 |^## これまでの作業経緯|^## 前回の応答以降の差分|^- ターン X 作者の指示:|^\s*X の応答:|^現在の作業コピーで変更されているファイル|^現在のチェックのエラー:|^## 直近の別エージェントとのやり取り|^作者（作業依頼 → X）:|^作業結果 \(X\):|^変更ファイル: X/,
  // クライアント UI 側の辞書で翻訳されるラベル文字列（承認レベル名やエージェント接続方式の説明）
  /^(承認|編集は任せる|毎回尋ねる|すべて任せる)$|^作業コピーの中のファイルの編集は|^ファイルの編集も|^何も尋ねずに通す|^(Claude Code|Codex App Server|Google Antigravity)（/,
];

describe("記録に文を書く場所の日本語が、すべて表で英語になる", () => {
  it("作業の経過と失敗、つなぎ方、相談、案のチェック", () => {
    const files = ["agents/src/tasks.ts", "agents/src/rpc.ts", "agents/src/consult.ts", "studio/src/server/consult/service.ts", "studio/src/model/lim-lines.ts"].concat(
      readdirSync(resolve(PACKAGES, "agents/src/adapters"))
        .filter((f) => f.endsWith(".ts"))
        .map((f) => `agents/src/adapters/${f}`),
    );
    const missing = japaneseStrings(PACKAGES, files)
      .filter(({ text }) => !NOT_RECORD_TEXT.some((re) => re.test(text)))
      .filter(({ text }) => JAPANESE.test(englishRecordText(text.replace(/\bX+\b/g, "x").trim())))
      .map(({ where, text }) => `${where} ${text}`);
    expect(missing).toEqual([]);
  });
});
