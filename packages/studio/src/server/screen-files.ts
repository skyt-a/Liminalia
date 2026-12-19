import { existsSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { copyScreen, diffScreen, resetScreen, SCREEN_ORIGINALS_DIR, screenRegistered, screenScriptPath, screenTemplatePath, splitTemplateParts, writeScreenScript } from "@liminalia/project/screen-copy";
import { pluginScreens } from "@liminalia/project/screen-templates";
import type { ScreenCopyResult, ScreenDiffInfo, ScreenFiles, ScreenOverride, ScreenResetResult } from "../protocol.ts";
import { moveStep, type Step } from "./file-undo.ts";
import { configStep } from "./manage.ts";
import { screenTemplateRules } from "./screens.ts";
import { keepVersion, writeAtomic } from "./versions.ts";
import { ENGINE_VERSION, HISTORY_DIR, StudioError, type StudioWorkspace } from "./workspace.ts";

/**
 * ゲーム画面タブのテンプレート欄で使用するカスタム画面テンプレート・画面スクリプト（JS）の読み書き（docs/design/screen-templates.md「写し出し」）。
 * 実処理は `lim screens` と共通の `@liminalia/project/screen-copy` を呼び出し、変更されたファイルと `liminalia.json` を
 * ゲーム画面タブ上で ⌘Z 可能な Undo エントリとして記録する（標準画面リセット時にリネーム退避されたファイルも Undo で元の名前に戻る）。
 */

type Rules = NonNullable<ReturnType<typeof screenTemplateRules>>;

function rules(): Rules {
  const r = screenTemplateRules();
  if (!r) throw new StudioError(400, "テンプレートで作れる画面の定義がありません");
  return r;
}

/** テンプレートカスタマイズに対応した標準画面名か検証する（非対応なら 400）。 */
function standard(screen: unknown): string {
  const screens = rules().screens;
  if (typeof screen !== "string" || !screens[screen]) throw new StudioError(400, `${String(screen)} はテンプレートで作れる画面ではありません（テンプレートで作れる画面: ${Object.keys(screens).join("、")}）`);
  return screen;
}

const configPath = (ws: StudioWorkspace) => join(ws.project.root, "liminalia.json");
const readRaw = (ws: StudioWorkspace) => JSON.parse(readFileSync(configPath(ws), "utf8")) as Record<string, unknown>;
const abs = (ws: StudioWorkspace, file: string) => join(ws.project.root, ...file.split("/"));
const readText = (path: string): string | null => (existsSync(path) && statSync(path).isFile() ? readFileSync(path, "utf8") : null);

/**
 * `screen-copy` の CLI 向けエラー文言（`--force`・`--part` フラグや `lim screens` コマンド案内）を Studio UI 上の操作案内に言い換える。
 */
export function studioScreenMessage(message: string): string {
  return message
    .replace(/（書き直すなら --force を付けます。(?:部品|パーツ)だけを(?:足す|追加する)なら --part で選びます）/, "（今のファイルにパーツを追加するなら、コピーする範囲でパーツを選びます）")
    .replace("（書き直すなら --force を付けます）", "")
    .replace(/。コピーするなら lim screens copy \S+）/, "）");
}

/** `screen-copy` が投げるエラー（既存ファイル競合や未知パーツ指定など）を StudioError（409 / 400）に変換するラッパー。 */
function guard<T>(run: () => T): T {
  try {
    return run();
  } catch (e) {
    if (e instanceof StudioError || !(e instanceof Error)) throw e;
    throw new StudioError(/もうあります/.test(e.message) ? 409 : 400, studioScreenMessage(e.message));
  }
}

/** 当該画面を上書きしているプラグイン情報を返す（`lim screens copy` の警告および `lim check` の `template-overridden` と同一基準、後勝ち）。 */
export function screenOverride(ws: StudioWorkspace, screen: string): ScreenOverride | null {
  const std = rules().screens[screen];
  if (!std) return null;
  const raw = readRaw(ws) as { plugins?: unknown; ui?: { system?: { preset?: unknown } } };
  const preset = typeof raw.ui?.system?.preset === "string" ? raw.ui.system.preset : undefined;
  let by: ScreenOverride | null = null;
  for (const p of pluginScreens(ws.project.root, Array.isArray(raw.plugins) ? raw.plugins : [])) {
    const themed = preset !== undefined ? std.replacedBy.find((k) => p.themes?.[preset]?.includes(k)) : undefined;
    const hit = std.replacedBy.find((k) => p.replaces.includes(k));
    if (themed) by = { plugin: p.plugin, hook: themed, theme: preset! };
    else if (hit) by = { plugin: p.plugin, hook: hit };
  }
  return by;
}

/** 指定画面のカスタムテンプレート・画面 JS の内容と登録状態を返す（GET /screens/files）。 */
export function readScreenFiles(ws: StudioWorkspace, screenName: unknown): ScreenFiles {
  const screen = standard(screenName);
  const ui = readRaw(ws).ui;
  const template = screenTemplatePath(ui, screen);
  const script = screenScriptPath(ui, screen);
  // `ui.templates` の値が `.html` 以外またはプロジェクト外を指す不正値（`lim check` の `bad-ui`）である場合は登録済みとみなさない
  const value = (ui as { templates?: Record<string, unknown> } | undefined)?.templates?.[screen];
  const registered = screenRegistered(ui, screen) && typeof value === "string" && value.replace(/\\/g, "/") === template;
  return {
    screen,
    registered,
    misregistered: typeof value === "string" && !registered ? value : null,
    template: { file: template, text: readText(abs(ws, template)) },
    script: { file: script, text: readText(abs(ws, script)) },
    path: resolve(abs(ws, template)),
    overriddenBy: screenOverride(ws, screen),
  };
}

/**
 * 指定ファイル群（プロジェクト相対パス）と `liminalia.json` の変更前後を比較して `run` を実行し、差分を ⌘Z 用 Undo ステップ配列として返す。
 * 新規作成ファイルは Undo 時に削除し（その際作成した空ディレクトリも削除）、`liminalia.json` の変更前内容は履歴にも保存する。
 */
function recorded<T>(ws: StudioWorkspace, files: readonly string[], run: () => T): { result: T; steps: Step[] } {
  const root = resolve(ws.project.root);
  const before = new Map(files.map((f) => [abs(ws, f), readText(abs(ws, f))]));
  /** 操作前に未作成だった最上位の親ディレクトリを記録するマップ（Undo 後に空になった場合の削除上限）。 */
  const made = new Map<string, string | null>();
  for (const [path, text] of before) {
    if (text !== null) continue;
    let top: string | null = null;
    for (let d = dirname(path); d.startsWith(root + sep) && !existsSync(d); d = dirname(d)) top = d;
    made.set(path, top);
  }
  const configBefore = readFileSync(configPath(ws), "utf8");
  const result = guard(run);
  const steps: Step[] = [];
  for (const [path, was] of before) {
    const now = readText(path);
    if (now === was) continue;
    const name = relative(root, path).split(sep).join("/");
    const write = (text: string | null) => {
      if (text !== null) return writeAtomic(path, text);
      rmSync(path, { force: true });
      const top = made.get(path);
      if (!top) return;
      for (let d = dirname(path); d.length >= top.length; d = dirname(d)) {
        if (!existsSync(d) || readdirSync(d).length > 0) break;
        rmdirSync(d);
      }
    };
    steps.push({ name, key: path, undo: () => write(was), redo: () => write(now), isAfter: () => readText(path) === now, isBefore: () => readText(path) === was });
  }
  if (readFileSync(configPath(ws), "utf8") !== configBefore) {
    keepVersion(join(ws.project.root, HISTORY_DIR, "@config"), ".json", configBefore);
    steps.push(configStep(ws, configBefore));
  }
  return { result, steps };
}

/** テンプレートコピー時に書き込み対象となり得るファイルパス一覧を列挙する。 */
function copyTargets(ws: StudioWorkspace, screen: string): string[] {
  const ui = readRaw(ws).ui;
  const originals = splitTemplateParts(rules().screens[screen]!.template).flatMap((p) => (p.name ? [`${SCREEN_ORIGINALS_DIR}/${screen}/${p.name}.${p.version ?? 0}.html`] : []));
  return [screenTemplatePath(ui, screen), screenScriptPath(ui, screen), ...originals];
}

/** 標準画面のテンプレート（`parts` 指定時は選択パーツのみ）をプロジェクトへコピーして登録する（`lim screens copy` 相当、Undo 対応）。 */
export function copyScreenUndoable(ws: StudioWorkspace, screenName: unknown, parts: unknown): ScreenCopyResult {
  const screen = standard(screenName);
  const picked = Array.isArray(parts) ? parts.filter((p): p is string => typeof p === "string" && p !== "") : [];
  const { result, steps } = recorded(ws, copyTargets(ws, screen), () => copyScreen(ws.project.root, rules().screens, screen, { ...(picked.length > 0 ? { parts: picked } : {}), engine: ENGINE_VERSION }));
  const undo = ws.journals.add(steps);
  return { file: result.file, parts: result.parts, registered: result.registered, ...(undo ? { undo } : {}) };
}

/** カスタム画面スクリプト（JS）の雛形ファイルを生成する（`lim screens js` 相当、既存時は 409）。 */
export function addScreenScript(ws: StudioWorkspace, screenName: unknown): { file: string; text: string; undo?: string } {
  const screen = standard(screenName);
  const file = screenScriptPath(readRaw(ws).ui, screen);
  const { result, steps } = recorded(ws, [file], () => writeScreenScript(ws.project.root, rules().screens, screen));
  const undo = ws.journals.add(steps);
  return { file: result, text: readFileSync(abs(ws, result), "utf8"), ...(undo ? { undo } : {}) };
}

/**
 * テンプレートエディタからカスタムテンプレート（`"template"`）または画面 JS（`"script"`）全体を保存する。
 * `before`（読み取り時の内容、新規時は `""`）と現在のファイル内容が一致しない場合は書き込まず現在値を返す（`ok: false`）。未登録テンプレート保存時は `ui.templates` にも自動登録する。
 */
export function writeScreenFile(ws: StudioWorkspace, screenName: unknown, kind: unknown, text: unknown, before: unknown): { ok: true; file: string; text: string; undo?: string } | { ok: false; file: string; text: string } {
  const screen = standard(screenName);
  if ((kind !== "template" && kind !== "script") || typeof text !== "string" || typeof before !== "string") throw new StudioError(400, "kind（template か script）、text、before（読んだときの中身）を送ってください");
  const raw = readRaw(ws);
  const file = kind === "template" ? screenTemplatePath(raw.ui, screen) : screenScriptPath(raw.ui, screen);
  const current = readText(abs(ws, file)) ?? "";
  if (current !== before) return { ok: false, file, text: current };
  const { steps } = recorded(ws, [file], () => {
    writeAtomic(abs(ws, file), text);
    if (kind !== "template" || screenRegistered(raw.ui, screen)) return;
    const ui = (raw.ui && typeof raw.ui === "object" && !Array.isArray(raw.ui) ? raw.ui : {}) as Record<string, unknown>;
    const templates = ui.templates && typeof ui.templates === "object" && !Array.isArray(ui.templates) ? (ui.templates as Record<string, unknown>) : {};
    raw.ui = { ...ui, templates: { ...templates, [screen]: file } };
    writeAtomic(configPath(ws), `${JSON.stringify(raw, null, 2)}\n`);
  });
  const undo = ws.journals.add(steps);
  return { ok: true, file, text, ...(undo ? { undo } : {}) };
}

/** 標準テンプレートとの差分情報を返す（`lim screens diff` 相当）。 */
export function screenDiff(ws: StudioWorkspace, screenName: unknown): ScreenDiffInfo {
  const screen = standard(screenName);
  return guard(() => diffScreen(ws.project.root, rules().screens, screen));
}

/** `ui.templates` の登録を解除して標準画面へ戻す（`lim screens reset` 相当、既存のテンプレートと画面 JS は別名で退避保持し Undo で復元可能）。 */
export function resetScreenUndoable(ws: StudioWorkspace, screenName: unknown): ScreenResetResult {
  const screen = standard(screenName);
  const { result, steps } = recorded(ws, [], () => resetScreen(ws.project.root, screen));
  const moves = result.moved.map((m) => moveStep(m.from, abs(ws, m.from), abs(ws, m.to), null));
  const undo = ws.journals.add([...moves, ...steps]);
  return { ...result, ...(undo ? { undo } : {}) };
}
