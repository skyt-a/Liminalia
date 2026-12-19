/**
 * 新規プロジェクト作成時の「AI を使う」初期設定シリアライズロジック（docs/design/ai-mode.md 第 18 章、Electron 非依存）。
 * スタート画面での選択結果に基づき、作成されたプロジェクトの `.liminalia/studio.json`（ローカル設定）および
 * 次回作成時の初期値ファイル（userData の `new-project.json`）に書き込むデータを構築する。
 * ON（既定）のときは何も書き込まず、OFF のときのみ `ai.enabled: false` を記録する（CLI の `lim new` や MCP の `create_project` は常に既定の ON）。
 */

/** プロジェクト内の Studio ローカル設定ファイルパス（@liminalia/studio の STUDIO_STATE_FILE と同一。テストで一致を検証）。 */
export const AI_STATE_FILE = ".liminalia/studio.json";

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** 次回新規プロジェクト作成時の「AI を使う」初期値を返す（前回が明示的に false の場合のみ false、未作成・破損・旧形式の場合は true）。 */
export function lastAiAnswer(memory: unknown): boolean {
  return !(isObject(memory) && memory.ai === false);
}

/** new-project.json に保存するオブジェクトを構築する（parent と、ai が false の場合のみ `ai: false` を記録し、既存の他フィールドは保持）。 */
export function newProjectMemory(previous: unknown, next: { parent: string; ai: boolean }): Record<string, unknown> {
  const { ai: _ai, parent: _parent, ...rest } = isObject(previous) ? previous : ({} as Record<string, unknown>);
  return { parent: next.parent, ...(next.ai ? {} : { ai: false }), ...rest };
}

/**
 * 新規プロジェクトの `.liminalia/studio.json` に書き込む JSON 文字列を生成する。
 * enabled: true の場合は null（書き込み不要）、false の場合は既存 JSON（未作成・破損時は空オブジェクト）に `ai: { enabled: false }` をマージした文字列を返す。
 */
export function studioStateForAi(current: string | undefined, enabled: boolean): string | null {
  if (enabled) return null;
  let state: Record<string, unknown> = {};
  if (current !== undefined) {
    try {
      const parsed: unknown = JSON.parse(current);
      if (isObject(parsed)) state = parsed;
    } catch {
      // パースできない既存ファイルは空オブジェクトとして初期化する
    }
  }
  return `${JSON.stringify({ ...state, ai: { enabled: false } }, null, 2)}\n`;
}
