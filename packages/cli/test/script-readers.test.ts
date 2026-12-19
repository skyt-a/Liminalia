import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * プロジェクトのシナリオ一覧を取得する各箇所（CLI 各コマンド、Studio サーバー、VS Code 拡張、MCP。モバイル版 Studio は Studio サーバー経由）が、
 * 本体のシナリオのみを対象にするか、パック（packs/<ディレクトリ>/scenario）も含めるかを READERS テーブルで一元管理・検証する。
 * ランタイムでは導入済みパックの同名シナリオが本体側を上書きし、本体の voice-lock.json と（パック側に翻訳が無い場合の）本体の翻訳をパック内セリフにも適用する。
 * そのため、翻訳キー、ボイス番号、ビルド対象、整形、統計、校正、検索、カバレッジ等のコマンドはパックも読み込み、出力時は packs/<ディレクトリ>/scenario/<シナリオ名> として表示する。
 * 本体のみを対象とするのは、Studio のシナリオ編集機能（パック編集 UI を持たないため）、本編シナリオを生成・更新するインポート／書き戻し、本編フローのみを扱うテストプレイや撮影系に限る。
 *
 * - シナリオ一覧取得関数（listScenarioFiles / listProjectScenarioFiles / projectScripts、および Studio の ws.files() / this.files()）を呼ぶファイルはすべて READERS に登録すること
 * - reads: "packs" のファイル（または via 指定先）はパック読み込み API（listPackSources / listPackScenarioFiles / parsePacks / projectPacks / projectPackScripts）を使用すること
 * 新たにシナリオ一覧を取得するファイルを追加した場合は、対象範囲（"main" / "packs"）と理由を READERS に追記すること（未登録ならテストが失敗する）。
 */

type Reads = { reads: "main"; why: string } | { reads: "packs"; why: string; via?: string };

const READERS: Record<string, Reads> = {
  // ---- 本体とパックの両方を対象にする箇所 ----
  "cli/src/commands/check.ts": { reads: "packs", why: "検査（訳とボイスの鍵が使われているか、パックの訳）" },
  "cli/src/commands/voice-lock.ts": { reads: "packs", why: "番号の固定（パックの台詞にも振り、初めて作るときはパックを重ねて流す）" },
  "cli/src/commands/i18n.ts": { reads: "packs", why: "訳の更新（パックだけが使う訳を残し、訳を持たないパックの行を並べる）" },
  "cli/src/commands/migrate.ts": { reads: "packs", why: "書式の移行（パックの台本も移し、訳とボイスの鍵を移す）" },
  "cli/src/commands/build.ts": { reads: "packs", why: "書き出し（パックを入れ、フローチャートに重ねる）" },
  "cli/src/commands/build/assets.ts": { reads: "packs", why: "書き出しの素材参照検査とハッシュ集計（パックの台本も対象に含める）" },
  "cli/src/commands/unused.ts": { reads: "packs", why: "使っていない素材（パックの中の名前も字面で探す）", via: "project/src/asset-uses.ts" },
  "cli/src/commands/mcp-authoring.ts": { reads: "packs", why: "MCP の voice_script（収録用の台本）と fmt（lim fmt と同じ fmtTargets でパックの台本も整える）" },
  "cli/src/commands/mcp-studio.ts": { reads: "packs", why: "MCP の coverage（lim coverage と同じ packFileCoverage でパックの台本も流す）。ほかの道具は制作画面の口と同じ", via: "cli/src/pack-overlay.ts" },
  "cli/src/fonts.ts": { reads: "packs", why: "書体の切り詰めに残す字（書き出しはパックも入れる）" },
  "project/src/index.ts": { reads: "packs", why: "収録用の台本、フローチャートの重ね、パックの台本の読み方（projectPackScripts）" },
  "project/src/scenario-files.ts": { reads: "packs", why: "台本とパックの一覧の口（listScenarioFiles、listPackSources）" },
  "studio/src/server/workspace.ts": { reads: "packs", why: "制作画面のチェック（lim check と同じ）" },
  "studio/src/server/voice-lock.ts": { reads: "packs", why: "制作画面の「番号を固定」（lim voice-lock と同じ）" },
  "studio/src/server/manage.ts": { reads: "packs", why: "制作画面の訳の画面（lim i18n と同じ）。ほかの管理は本体だけ" },
  "studio/src/server/asset-uses.ts": { reads: "packs", why: "制作画面の使っていない素材（lim unused と同じ。パックも字面で探す）", via: "project/src/asset-uses.ts" },
  "vscode/src/project.ts": { reads: "packs", why: "VS Code の検査（lim check と同じ）" },
  "cli/src/commands/fmt.ts": { reads: "packs", why: "台本を整える（パックの台本も整え、パックの位置で出す）" },
  "cli/src/commands/coverage.ts": { reads: "packs", why: "網羅（パックの台本も、すべてのパックを重ねてそのパックを一番後ろにしてファイルごとに流し、すべてのパックを重ねた「はじめから」も流す）", via: "cli/src/pack-overlay.ts" },
  "cli/src/commands/reach.ts": { reads: "packs", why: "届くか（パックの台本の場所と結末は、本体にすべてのパックを重ねてそのパックを一番後ろにした「はじめから」から探す）", via: "cli/src/pack-overlay.ts" },
  "cli/src/commands/stats.ts": { reads: "packs", why: "文字数と分量（パックの台本も数える）" },
  "cli/src/commands/proofread.ts": { reads: "packs", why: "校正の書き出しと本文の抜き出しと書き戻し（パックの台本も）" },
  "studio/src/server/search.ts": { reads: "packs", why: "全体の検索と置換（パックの台本も探す。制作画面にパックの台本を書く口が無いので、置換ではパックの行を読み取り専用で出して飛ばす）" },
  "studio/src/server/stats.ts": { reads: "packs", why: "文字数と表記ゆれ（lim stats と同じ）" },
  // ---- 本体のシナリオのみを対象にする箇所 ----
  "cli/src/lan-player.ts": { reads: "main", why: "Studio の LAN テストプレイは、開いたプロジェクトの本編をブラウザで再生する" },
  "cli/src/gate.ts": { reads: "main", why: "AI の作業コピーの取り込み前の関門（届かない行は、作業コピーの本体の台本で流す。パックは AI に任せない）" },
  "cli/src/commands/query.ts": { reads: "main", why: "定義と参照（本体の名前空間。素材はパックも文字の一致による推測として読む）" },
  "studio/src/server/assets.ts": { reads: "main", why: "制作画面の素材の使用箇所（パックは素材名の文字検索で別に読む）" },
  "cli/src/commands/import.ts": { reads: "main", why: "取り込み（本体の台本を作る）" },
  "cli/src/commands/import-story.ts": { reads: "main", why: "Ren'Py の作品から作る（取り込んだ本体の台本から「はじめから」を決める）" },
  "cli/src/playtest-avoid.ts": { reads: "main", why: "遊びの確かめの避ける結末（本体の流れ）" },
  "cli/src/video-plan.ts": { reads: "main", why: "動画の書き出し（本体の流れ）" },
  "ks-import/src/backport/index.ts": { reads: "main", why: "TyranoScript への書き戻し（本体の台本）" },
  "ks-import/src/project.ts": { reads: "main", why: "TyranoScript の取り込み（本体の台本を作る）" },
  "story-import/src/node.ts": { reads: "main", why: "ink と Yarn の取り込み（本体の台本を作る）" },
  "studio-mobile/src/sw/export.ts": { reads: "main", why: "ブラウザで作る Web ZIP（追加パックがある作品は CLI へ案内する）" },
  "studio-desktop/src/engine/run.ts": { reads: "main", why: "制作アプリの録画の始まりと終わり（本体の台本の位置）" },
  "studio/src/server/asset-requests.ts": { reads: "main", why: "素材の頼みの一覧（本体の台本の命令から）" },
  "studio/src/server/agents.ts": { reads: "main", why: "定期実行の AI の読み直しに渡す台本と、AI でテストプレイが流す台本（本体の台本。AI に任せる口は本体の台本だけで、パックの台本は開く口が無い）" },
  "studio/src/server/character/ask.ts": { reads: "main", why: "キャラクターに聞くの話の範囲（本体の台本の台詞と、選んだ行まで。話の範囲の行は、制作画面で開ける本体の台本から選ぶ）" },
  "studio/src/server/character/knowledge.ts": { reads: "main", why: "制作画面で選んだ本体の行を対象に、複数ルートの知識を比較する" },
  "studio/src/server/lore-harvest.ts": { reads: "main", why: "制作画面で開ける本体の台本から、確認と反映ができる設定候補を抽出する" },
  "studio/src/server/routes/agents.ts": { reads: "main", why: "キャラクターに聞くの話の範囲の行と、AI でテストプレイを始める場所が、本体の台本にあるかを確かめる（どちらも制作画面で開ける本体の台本から選ぶ）" },
  "studio/src/server/agent-assets.ts": { reads: "main", why: "AI の案の素材の指定を、反映した素材の名前に書き換えるとき、本体の台本からマクロの仕様を集める（案の台本は作業コピーの本体の台本）" },
  "studio/src/server/plan/continuity.ts": { reads: "main", why: "分割実行で共有する変数と演出は、各タスクが編集できる本体のシナリオから集める" },
  "studio/src/server/agent-plan.ts": { reads: "main", why: "計画の親に渡す台本のファイルとシーンの一覧（子の担当は本体の台本のシーン。パックは AI に任せない）" },
  "studio/src/server/consult/project.ts": { reads: "main", why: "AI の相談の文脈（使っているコマンドを本体の台本から拾う。相談の対象は本体の台本で、パックの台本は開く口が無い）" },
  "studio/src/server/check-config.ts": { reads: "main", why: "チェックの設定の画面（本体の台本の診断を数える）" },
  "studio/src/server/command-defaults.ts": { reads: "main", why: "命令の既定値の画面（本体の台本の使い方）" },
  "studio/src/server/agent-targets.ts": { reads: "main", why: "AI に渡す対象を、制作画面で開ける本体の台本から選ぶ" },
  "studio/src/server/labels.ts": { reads: "main", why: "ラベルの一覧と名前の変更（本体の台本を書き換える）" },
  "studio/src/server/macros.ts": { reads: "main", why: "マクロの一覧（本体の台本）" },
  "studio/src/server/scene-move.ts": { reads: "main", why: "シーンの移動（本体の台本を書き換える）" },
  "studio/src/server/speaker-lines.ts": { reads: "main", why: "話者ごとの台詞の一覧（本体の台本を開いて直す）" },
  "studio/src/server/plugin-guide.ts": { reads: "main", why: "プラグインのはじめにの「シナリオに追加済み」（本体の台本でそのコマンドを使っているか。パックの台本は制作画面で足す口が無い）" },
  "studio/src/server/target.ts": { reads: "main", why: "飛び先の補完と解決（本体の台本の名前）" },
  "studio/src/server/voices.ts": { reads: "main", why: "ボイスの割り当て（本体の台本に @voice を書く画面。収録用の台本の書き出しは project の exportVoiceScript）" },
};

const PACKAGES = resolve(import.meta.dirname, "../..");
/** シナリオ一覧を取得する関数呼び出しの検出パターン。 */
const LISTS = /\b(?:listScenarioFiles|listProjectScenarioFiles|projectScripts)\(|\b(?:ws|this)\.files\(\)/;
/** パック内のシナリオを読み込む API 呼び出しの検出パターン。 */
const PACK_READERS = /\b(?:listPackSources|listPackScenarioFiles|parsePacks|projectPacks|projectPackScripts)\(|addDir\("pack"/;

function sources(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === "dist") continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.tsx?$/.test(name) && !name.endsWith(".d.ts")) out.push(relative(PACKAGES, path).split("\\").join("/"));
    }
  };
  for (const pkg of readdirSync(PACKAGES)) for (const sub of ["src", "scripts"]) if (statSync(join(PACKAGES, pkg)).isDirectory() && readdirSync(join(PACKAGES, pkg)).includes(sub)) walk(join(PACKAGES, pkg, sub));
  return out;
}

const text = (rel: string) => readFileSync(join(PACKAGES, rel), "utf8");

describe("作品の台本の一覧を作る所と、パックを読むか", () => {
  const callers = sources().filter((rel) => LISTS.test(text(rel)));

  it("台本の一覧を作る所は、どれも表にある（足したら、本体だけかパックも読むかを決めて書く）", () => {
    expect(callers.filter((rel) => !(rel in READERS))).toEqual([]);
  });

  it("表のファイルは、今も台本の一覧を作る（古い行が残っていない）", () => {
    expect(Object.keys(READERS).filter((rel) => !callers.includes(rel))).toEqual([]);
  });

  it("パックも読む所は、パックを読む口を使う", () => {
    const missing = Object.entries(READERS).filter(([rel, r]) => r.reads === "packs" && !PACK_READERS.test(text(r.via ?? rel))).map(([rel]) => rel);
    expect(missing).toEqual([]);
  });
});
