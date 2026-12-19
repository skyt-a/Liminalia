/**
 * AI エージェント向けのシナリオ記述ガイド（`lim mcp` の scenario_guide ツールと同一内容、packages/cli/src/commands/scenario-guide.ts）を
 * Markdown ファイルとして出力するスクリプト。/llms-full.txt の生成時に参照される（未生成時は docs/design/format.md にフォールバック）。
 *   node --import tsx site/scripts/scenario-guide.ts site/src/data/scenario-guide.md
 */
import { writeFileSync } from "node:fs";
import { scenarioGuide } from "../../packages/cli/src/commands/scenario-guide.ts";

writeFileSync(process.argv[2]!, scenarioGuide());
