import { tr } from "../lang.ts";
import type { SaveProblem } from "../protocol.ts";
export function explain(e: unknown): { text: string } {
  const detail = e instanceof Error ? e.message : String(e);
  return { text: tr(`うまくいきませんでした（${detail}）`, `Something went wrong (${detail})`) };
}
export function saveProblemText(p: SaveProblem): string {
  return tr(`フォルダに保存できませんでした（${p.message}）`, `Couldn't save to the folder (${p.message})`);
}
