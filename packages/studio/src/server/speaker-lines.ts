import { plainText } from "@liminalia/lang";
import type { SpeakerLine } from "../protocol.ts";
import { visitStatements } from "./manage.ts";
import type { StudioWorkspace } from "./workspace.ts";

/**
 * 指定話者群の全シナリオ台詞一覧を抽出する（キャラクター画面の「台詞」一覧用）。
 * ルビは親文字のみのプレーンテキストとし、ファイル名の自然順・行番号順で返す（集計範囲は GET /cast/usage と同じく `@if`・`@define` 内部も含む）。
 */
export function speakerLines(ws: StudioWorkspace, speakers: ReadonlySet<string>): SpeakerLine[] {
  const out: SpeakerLine[] = [];
  const files = [...ws.files()].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  for (const file of files) {
    visitStatements(ws.script(file).script.body, (s) => {
      if (s.kind === "say" && speakers.has(s.speaker)) out.push({ file, line: s.line, speaker: s.speaker, text: plainText(s.content) });
    });
  }
  return out;
}
