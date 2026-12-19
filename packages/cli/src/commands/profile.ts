import { relative } from "node:path";
import { loadProject } from "@liminalia/project";
import { playwrightProvider } from "@liminalia/studio/browser";
import { mb, measureProfile, profileUrl, writeProfileReport } from "@liminalia/studio/profile";
import { resolveShotTarget } from "@liminalia/studio/target";
import { startPlayerServer } from "../web.ts";
import { countEn } from "../english.ts";

// パフォーマンス計測の実装は Studio と共有する（@liminalia/studio の server/profile.ts）
export { profileMarkdown } from "@liminalia/studio/profile";
export type { ProfileReport, ProfileSample } from "@liminalia/studio/protocol";

export interface ProfileOptions {
  /** 計測開始位置（ファイル[#ラベル]）。省略時は liminalia.json の entry。 */
  target?: string;
  /** 計測しながら進めるページ数。 */
  pages: number;
  /** ページのテキスト表示完了後に次ページへ送るまでの待機時間（ミリ秒。この間のフレームレートを計測する）。 */
  wait: number;
  /** 選択肢で順に選ぶインデックス（0 始まり）。使い切った後は先頭の選択肢（0）を選ぶ。 */
  choose: number[];
  /** レポートの出力先ディレクトリ（プロジェクトルートからの相対パス。既定は exports/profile）。 */
  out?: string;
  json: boolean;
  /** "en" 指定時は出力ファイル名（profile.md, profile.json）、レポート内容、進捗・サマリー表示を英語にする。 */
  language?: "ja" | "en";
}

/**
 * lim profile [プロジェクト] [ファイル[#ラベル]] [--pages 30] [--wait 500] [--choose 0,1] [--out フォルダ] [--json] [--lang en]
 *
 * 開発サーバー上のプレイヤーを Chromium で開き、指定ページ数を自動進行しながらパフォーマンスを計測する（ゲーム画面の F10 オーバーレイと同じ指標）。
 * 各ページの表示完了後に wait ミリ秒待機して FPS 等を記録してから次へ進める（選択肢は --choose の番号を順に使用し、使い切ったら先頭を選ぶ）。
 * exports/profile に 計測.md と 計測.json（--lang en 時は profile.md と profile.json）を出力し、サマリーを表示する（--json 時は JSON のみ出力）。
 */
export async function runProfile(dirArg: string, o: ProfileOptions): Promise<boolean> {
  const en = o.language === "en";
  const project = loadProject(dirArg);
  const target = o.target === undefined ? project.config.entry : resolveShotTarget(project, o.target);
  const { server, gameUrl: url } = await startPlayerServer(project, 0, true);
  let report;
  try {
    const page = await playwrightProvider.open(profileUrl(url, target), project.screen);
    try {
      report = await measureProfile(page, target, {
        pages: o.pages,
        wait: o.wait,
        choose: o.choose,
        progress: (n, total, at) => {
          if (!o.json) process.stdout.write(`\r${en ? "Measuring" : "計測"} ${n} / ${total} ${at.padEnd(30)}`);
        },
      });
    } finally {
      await page.close();
    }
    if (!o.json) process.stdout.write("\n");
  } finally {
    await server.close();
  }
  if (o.json) {
    console.log(JSON.stringify(report, null, 2));
    return true;
  }
  const folder = writeProfileReport(project.root, report, o.out, en ? "en" : "ja");
  const sm = report.summary;
  if (en) {
    console.log(`${countEn(report.pages, "page")}: frame rate ${sm.fps.average ?? "—"} fps on average (lowest ${sm.fps.min ?? "—"}), long frames ${sm.frames.long} / ${sm.frames.count} (longest ${sm.frames.longest} ms)`);
    console.log(`JS memory ${mb(sm.memory.start)} → ${mb(sm.memory.end)} (highest ${mb(sm.memory.max)}), DOM elements up to ${sm.dom.max}`);
    console.log(`Assets loaded: ${countEn(sm.resources.image.count, "image")}, ${mb(sm.resources.image.bytes)}; ${countEn(sm.resources.audio.count, "audio file")}, ${mb(sm.resources.audio.bytes)}`);
    console.log(`Wrote to ${relative(process.cwd(), folder) || "."}`);
    return true;
  }
  console.log(`${report.pages} ページ: フレームレート 平均 ${sm.fps.average ?? "—"} fps（最低 ${sm.fps.min ?? "—"}）、長いフレーム ${sm.frames.long} / ${sm.frames.count}（一番長いもの ${sm.frames.longest} ms）`);
  console.log(`JS のメモリ ${mb(sm.memory.start)} → ${mb(sm.memory.end)}（最大 ${mb(sm.memory.max)}）、DOM の要素 最大 ${sm.dom.max}`);
  console.log(`読み込んだ素材: 画像 ${sm.resources.image.count} 個 ${mb(sm.resources.image.bytes)}、音 ${sm.resources.audio.count} 個 ${mb(sm.resources.audio.bytes)}`);
  console.log(`書き出したフォルダ: ${relative(process.cwd(), folder) || "."}`);
  return true;
}
