import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { assertScenariosUtf8, ScenarioEncodingError } from "@liminalia/project";
import type { PartRead, PartWrite } from "../protocol.ts";
import { textStep, type Step } from "./file-undo.ts";
import { HISTORY_DIR, hashText, StudioError, writeAtomic, type StudioWorkspace } from "./workspace.ts";
import { keepVersion } from "./versions.ts";

/**
 * UTF-8 として不正なシナリオファイル（Shift_JIS など）が含まれている場合は一括リネームを開始せず中断する（`@liminalia/project` の `assertScenariosUtf8`、`lim fmt` や `lim migrate` と共通）。
 * 文字化けしたテキストで上書きすると復元不能になり、該当ファイル内の参照更新も漏れるため、1 ファイルも書き込む前に拒否する。
 */
export function refuseNotUtf8(ws: StudioWorkspace): void {
  try {
    assertScenariosUtf8(ws.project.paths.scenario);
  } catch (e) {
    if (e instanceof ScenarioEncodingError) throw new StudioError(400, e.message);
    throw e;
  }
}

/** `liminalia.json` を `before` から現在値へ更新した Undo ステップを生成する（Undo 時も変更履歴を経由して書き戻す）。 */
export function configStep(ws: StudioWorkspace, before: string): Step {
  const path = join(ws.project.root, "liminalia.json");
  return textStep("liminalia.json", path, before, readFileSync(path, "utf8"), (text) => {
    if (text === null) return;
    writeConfigText(ws, text);
    ws.variablesChanged();
    ws.targetsChanged();
  });
}

/**
 * `liminalia.json` を更新する（既存プロパティとキー順を維持し、変更前の内容は `.liminalia/history/@config/` に保存、保存後にワークスペースの変数定義を再読み込み）。
 * `mutate` が `false` を返した場合はファイル書き込みを行わない（内容不変のときに手書きのフォーマットを崩さないため）。
 */
export function updateConfig(ws: StudioWorkspace, mutate: (raw: Record<string, unknown>) => void | false): void {
  const path = join(ws.project.root, "liminalia.json");
  const before = readFileSync(path, "utf8");
  const raw = JSON.parse(before) as Record<string, unknown>;
  if (mutate(raw) === false) return;
  writeConfigText(ws, `${JSON.stringify(raw, null, 2)}\n`);
  ws.variablesChanged();
}

/** `liminalia.json` を指定テキストで保存する（変更前の内容を `.liminalia/history/@config/` に残し、内容が同一なら書き込まない）。 */
export function writeConfigText(ws: { project: { root: string } }, text: string): void {
  const path = join(ws.project.root, "liminalia.json");
  const before = existsSync(path) ? readFileSync(path, "utf8") : null;
  if (text === before) return;
  if (before !== null) keepVersion(join(ws.project.root, HISTORY_DIR, "@config"), ".json", before);
  writeAtomic(path, text);
}

/** `liminalia.json` の部分セクション（`ui`・`extra`・基本/ビルド設定）の競合検出用ハッシュを算出する。 */
export function configPartHash(value: unknown): string {
  return hashText(JSON.stringify(value ?? null));
}

/**
 * `liminalia.json` の特定セクションを更新する（`updateConfig` 経由）。`part` は生オブジェクトから対象セクションを取り出す関数。
 * `baseHash` 指定時に該当セクションが外部で変更されていた場合は書き込まず現在値を返し、成功時（内容不変で書き込み省略した場合を含む）は更新後のハッシュを返す。
 */
export function updateConfigPart<T>(ws: StudioWorkspace, part: (raw: Record<string, unknown>) => T, baseHash: string | undefined, mutate: (raw: Record<string, unknown>) => void): PartWrite<T> {
  const out: { conflict: PartRead<T> | null; hash: string | null } = { conflict: null, hash: null };
  updateConfig(ws, (raw) => {
    const before = part(raw);
    const hash = configPartHash(before);
    if (baseHash !== undefined && hash !== baseHash) {
      out.conflict = { value: before, hash };
      return false;
    }
    mutate(raw);
    out.hash = configPartHash(part(raw));
  });
  return out.conflict ? { ok: false, current: out.conflict } : { ok: true, hash: out.hash };
}
