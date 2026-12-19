/**
 * パフォーマンス計測・負荷検証用のベンチマークプロジェクト生成ヘルパー（templates/default を一時ディレクトリへコピーして拡張）。
 * dev/measure-studio.ts および各種検証スクリプトから使用する（元テンプレートは変更しない）。
 *
 * - long: 8,000行規模の単一シナリオファイル（テンプレート本文のラベルとジャンプ先に連番を振って複製）
 * - many: 小規模ファイル 300個（10フォルダ × 各30ファイル、各10シーン）、変数 3,000個、診断警告 1,500件、背景アセット 2,000個
 * - branchy: 14段の選択肢迷路の先にどのルートからも到達できない行を配置（未到達行探索に十数秒を要するケース）
 */
import { cpSync, linkSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const SHAPES = ["long", "many", "branchy", "history"] as const;
export type Shape = (typeof SHAPES)[number];

/** 生成したベンチマーク形状における計測対象の代表ファイルと行番号。 */
export interface ShapeInfo {
  /** エディタで開いて計測する対象シナリオ名。 */
  file: string;
  /** 1文字入力のレイテンシ計測に使用する本文行番号。 */
  editLine: number;
  /** 現在のルートでは未到達となる行番号（該当なしの場合は null）。 */
  unreachable: number | null;
  /** 未到達行が存在するシナリオ名（省略時は file と同一）。 */
  reachFile?: string;
}

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");

export function makeShape(shape: Shape, dir: string): ShapeInfo {
  cpSync(TEMPLATE, dir, { recursive: true });
  const scenario = join(dir, "scenario");
  if (shape === "long") {
    const src = readFileSync(join(scenario, "start.lim"), "utf8").split("\n");
    // ファイル先頭のコメント行（最初のラベルより前）は先頭に1回だけ出力する
    const first = src.findIndex((l) => /^# /.test(l));
    const body = src.slice(first).filter((l) => !l.startsWith("@jump epilogue"));
    const out = src.slice(0, first);
    for (let k = 0; out.length < 8000; k++) {
      for (const l of body) out.push(l.replace(/^# (\S+)/, `# $1_${k}`).replace(/(-> |@jump |@call )#([a-z_]+)/g, (_m, p: string, n: string) => `${p}#${n}_${k}`));
    }
    writeFileSync(join(scenario, "big.lim"), out.join("\n"));
    const editLine = out.findIndex((l, i) => i > 4000 && l.startsWith("　")) + 1;
    return { file: "big", editLine, unreachable: null };
  }
  if (shape === "many") {
    const files: string[] = [];
    for (let f = 0; f < 300; f++) {
      const folder = `part${String(Math.floor(f / 30)).padStart(2, "0")}`;
      const name = `${folder}/ch${String(f).padStart(3, "0")}`;
      files.push(name);
      const lines: string[] = [];
      for (let s = 0; s < 10; s++) {
        lines.push(`# s${s}`, `@set game.v${f}_${s} = ${s}`, `@bg hill_dusk.webp`, `アカリ「${f} の ${s} の台詞です」`, `　${f} の ${s} の地の文です。`, `@chara ソウ normal at=right`, `ソウ「返事です」`);
        // 診断警告（存在しないアセット参照）を意図的に発生させる
        if (s < 5) lines.push(`@se missing_${f}_${s}.wav`);
        lines.push("");
      }
      lines.push(f < 299 ? `@jump ${`part${String(Math.floor((f + 1) / 30)).padStart(2, "0")}`}/ch${String(f + 1).padStart(3, "0")}` : "@stop");
      mkdirSync(join(scenario, folder), { recursive: true });
      writeFileSync(join(scenario, `${name}.lim`), lines.join("\n"));
    }
    // エントリからの終端（epilogue.lim）の末尾から生成ファイル群の先頭へジャンプさせる
    const start = join(scenario, "epilogue.lim");
    writeFileSync(start, readFileSync(start, "utf8").replace(/@stop\s*$/, "") + `\n@jump ${files[0]}\n`);
    const bg = join(dir, "assets/backgrounds");
    for (let i = 0; i < 2000; i++) linkSync(join(bg, "hill_night.webp"), join(bg, `many_${String(i).padStart(4, "0")}.webp`));
    return { file: files[0]!, editLine: 4, unreachable: null };
  }
  // branchy: 14段の選択肢（いずれを選んでも次段へ合流）を構築し、各段の間に地の文ページを挟む
  const lines: string[] = ["# maze", "@bg hill_night.webp"];
  for (let d = 0; d < 14; d++) {
    for (let p = 0; p < 12; p++) lines.push(`　${d} 段目の ${p} ページ目の地の文です。`);
    lines.push("@choice", `  - 右へ ${d} -> #d${d}`, `  - 左へ ${d} -> #d${d}`, `  - まっすぐ ${d} -> #d${d}`, "@end", `# d${d}`);
  }
  // history は見かけ上同じ遷移先でも選択履歴を読むので、全枝の探索と中断処理を測れる。
  const condition = shape === "history" ? Array.from({ length: 14 }, (_, d) => `chosen("右へ ${d}") && `).join("") : "";
  lines.push(`@if ${condition}game.never == 1`);
  const unreachable = lines.length + 1;
  lines.push("　どのルートでも届かない行です。", "@end", "@stop");
  writeFileSync(join(scenario, "maze.lim"), lines.join("\n"));
  const start = join(scenario, "start.lim");
  writeFileSync(start, readFileSync(start, "utf8").replace(/^# start\n/m, "# start\n@jump maze\n"));
  return { file: "maze", editLine: 3, unreachable };
}
