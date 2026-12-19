import { PLAN_JOBS_MAX, PLAN_PARALLEL_MAX } from "@liminalia/editor/agent-types";
import { sceneRanges } from "@liminalia/editor/plan";

/**
 * 計画実行（親子エージェントによるタスク分割、docs/design/ai-mode.md 第 10 章 1）で親エージェントに渡すプロンプト定義。
 * 親は読み取り専用の相談セッションで動作し、渡されたシナリオ・シーン一覧のみを根拠にサブタスク配列を JSON で出力する（出力は `@liminalia/editor/plan` の `parsePlanAnswer` で検証）。
 * 特定作品固有の前提はハードコードせず、作品ルールは「資料と指示」の設定から相談セッション側が添付する。
 */

export const PLAN_INSTRUCTIONS = [
  "あなたは、ビジュアルノベルの台本（Liminalia の .lim 形式）の作業を、複数のエージェントが同時に進められるように分ける役です。",
  "ファイルを書き換えたり、コマンドを動かしたりせず、答えだけを返してください。",
  "依頼、シナリオの一覧、変数、シーン間の演出を根拠に分けてください。演出はコマンドからの推定です。",
].join("\n");

/** シナリオファイル一覧（名前と本文）からプロンプト用のシーン一覧テキストを生成する（肥大化防止のためファイル数・シーン数に上限を設ける）。 */
export function sceneListing(files: readonly { file: string; text: string }[]): string {
  const out: string[] = [];
  for (const { file, text } of files.slice(0, 60)) {
    const lines = text.split("\n");
    out.push(`- ${file}（全 ${lines.length} 行）`);
    for (const s of sceneRanges(text).slice(0, 80)) {
      const first = lines.slice(s.from, s.to).find((l) => l.trim() !== "" && !l.startsWith("@") && !l.startsWith("//") && !l.startsWith("#"));
      out.push(`  - #${s.label} ${s.from}〜${s.to} 行${first ? `: ${first.trim().slice(0, 40)}` : ""}`);
    }
  }
  return out.join("\n");
}

/** 親エージェントへ送信する計画作成プロンプトを組み立てる（サブタスク一覧を JSON 形式で出力させる）。 */
export function planPrompt(request: string, files: readonly { file: string; text: string }[], target?: { file: string; line?: number; to?: number; label?: string }, context = ""): string {
  return [
    "## 作者の頼み",
    request,
    ...(target ? ["", `作者が選んでいた対象: ${target.file}${target.label ? ` の #${target.label}` : target.line ? `${target.to && target.to > target.line ? ` の ${target.line}〜${target.to} 行` : ` の ${target.line} 行`}` : ""}`] : []),
    "",
    "## 台本のファイルとシーン",
    sceneListing(files),
    context,
    "",
    "## 答え方",
    "この頼みを、別々の作業コピーで同時に進められる子の仕事に分けて、子の仕事の一覧を JSON で答えてください。形は次のとおりです。",
    "```json",
    '{ "shared": "全タスクで共有する決定事項", "jobs": [ { "title": "子の仕事の名前", "scope": { "file": "start", "scenes": ["start", "night"] }, "prompt": "この子に頼むこと", "after": [0] } ] }',
    "```",
    "決まり:",
    `- 子の仕事は 2 件から ${PLAN_JOBS_MAX} 件まで。作者の頼みが小さくて分ける意味がなければ、1 件でかまいません。同時に動かせるのは ${PLAN_PARALLEL_MAX} 件までなので、細かく分けすぎないでください。`,
    "- shared には共通の変数名、移動先のファイル名とラベル名、シーン間で引き継ぐ背景、BGM、立ち絵を具体的に書いてください。新しい名前はここで決めて各担当で統一します。",
    "- scope は担当です。file は上の一覧のファイルの名前、scenes は上の一覧にあるシーンの名前（# を除く）。scenes を省くと、ファイル全体が担当になります。",
    "- 担当は、どの子とも重ならないようにしてください。同じシーンを二つの仕事に入れないでください。ファイル全体を担当にした仕事があると、同じファイルのほかの仕事と重なります。",
    "- prompt は、その子に渡す頼みです。その子の担当の中だけを変える内容にしてください。作者の頼みの趣旨と、守ってほしい決まりを入れてください。",
    "- after は、先に終わっていてほしい仕事の番号（0 始まり。自分より前の番号だけ）です。ほかの子の結果を踏まえて確かめる仕事にだけ付け、ほかは省いてください。",
    "- JSON のほかに、分け方を一言で添えてかまいません。",
  ].join("\n");
}
