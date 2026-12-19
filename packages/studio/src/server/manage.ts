import { managedPath } from "./managed-path.ts";
import { renameInDeclaredData } from "./data-rename.ts";
import { assetRenameLeft, isRenamedCss, renameCssAssets } from "./asset-rename.ts";
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { containedPath, within } from "@liminalia/project/contained-path";
import { isRealDir, removeStoreEntry, requireStoreDir, storeDir } from "./store-dir.ts";
import {
  normalizeBooleanArgs,
  appearanceKey,
  applyUiTheme,
  plainText,
  UI_THEMES,
  type UiConfig,
  castProblems,
  projectMacros,
  checkUi,
  FORBIDDEN_PROPERTIES,
  isVariablePath,
  renameVariableInLine,
  variableUses,
  collectTranslatable,
  exchangeContext,
  updateTranslation,
  type ExchangeContext,
  type TranslationSources,
  type Cast,
  type Script,
  type Statement,
  type TranslationFile,
  type UiSourceText,
  type VoiceLock,
  themeFitsScreen,
  type UiThemePreset,
  checkSeverityConfig,
  setCssRules,
  uiCssFiles,
  UI_CSS_DEFAULT,
  type CssRuleEdit,
} from "@liminalia/lang";
import { assetTextFiles, fileNameProblems, readAssetTextFiles, listPackSources, listUiThemes, PROJECT_ID_MAX, PROJECT_ID_PATTERN, unsafeProjectId } from "@liminalia/project";
import { plainName } from "@liminalia/project/contained-path";
import { packTranslationScope, parsePacks } from "@liminalia/plugin-host";
import type { Value } from "@liminalia/runtime";
import type {
  AssetRenameResult,
  AssetReplaceResult,
  AssetTrashResult,
  CastRenameRequest,
  CastRenameResult,
  CastUsage,
  FileText,
  HistoryEntry,
  PartFileName,
  PartFileWrite,
  MacroRenameResult,
  ProjectSettings,
  PartRead,
  PartWrite,
  ScenarioRenameResult,
  SettingsResult,
  StudioState,
  TestRenameResult,
  TrashEntry,
  TrashItem,
  TranslationStatus,
  TranslationView,
  VariableInfo,
} from "../protocol.ts";
import { SETTINGS_KEYS } from "../protocol.ts";
import { HISTORY_DIR, hashText, StudioError, writeAtomic, type StudioWorkspace } from "./workspace.ts";
import { BACKUP_DIR, keepVersion, listVersions, versionStamp, versionTime } from "./versions.ts";
import { moveVoiceLockKeys, renameBaselines, specLookup } from "./labels.ts";
import { renameReviewFile } from "./reviews.ts";
import { readStudioState, STUDIO_SHARED_FILE, STUDIO_STATE_FILE, writeStudioState } from "./studio-state.ts";
import { withRollback, type Remember } from "./undo.ts";
import { moveFile, moveStep, putFile, removeEmptyDir, textStep, writeOrRemove, type Step } from "./file-undo.ts";
import { assetProblem } from "./data-store.ts";
import { imageHeadSize } from "./image-head.ts";
import { targetVariables } from "@liminalia/editor/label-rename";
import { translationMoves } from "@liminalia/editor/label-follow";
import {
  castNameProblem,
  configFileLeft,
  macroNameProblem,
  moveCastImages,
  moveTranslationEntries,
  renameInCast,
  renameStateAssets,
  renameStateCast,
  renameStateFile,
  renameStateVariable,
  renameTranslationFileKeys,
  renameTranslationSpeaker as renameTranslationSpeakerIn,
  renameVoiceLockFileKeys,
  renameVoiceLockSpeaker,
  rewriteAssetInScript,
  rewriteInlineAssets,
  rewriteCastInScript,
  rewriteConfigAssets,
  rewriteConfigCast,
  rewriteConfigFile,
  rewriteConfigMacro,
  rewriteConfigVariable,
  rewriteFileInScript,
  rewriteMacroInScript,
  rewriteSpeakerInScript,
  rewriteVariableInScript,
} from "@liminalia/editor/name-rename";
import { assetUsage } from "./assets.ts";
import { configPartHash, configStep, refuseNotUtf8, updateConfig, updateConfigPart, writeConfigText } from "./manage-shared.ts";
export { assetKinds, assetUsage, listAssets } from "./assets.ts";
import { renameInTests } from "./test-rename.ts";

/**
 * Studio の素材・シナリオ・変数・設定・翻訳・キャラクター管理（Node.js サーバー側）。
 * 素材一覧・使用箇所・リネーム・ゴミ箱移動・フォルダ作成、およびキャスト ID・話者名のリネームを扱う。
 * リネーム時は参照元のシナリオ行（StudioWorkspace の書き込み経路を通すため変更履歴に残る）やキャスト定義も一括更新する。
 *
 * - ゴミ箱は `.liminalia/trash/<id>/<カテゴリ>/<パス>` に配置し、`restoreTrash` で元のパスへ復元する（同名ファイルが存在する場合は拒否）。最大 `TRASH_KEEP` 件保持し、
 *   移動した項目一覧は `<id>/.items.json` に記録して `listTrash` で参照する
 * - `cast.json` の更新時は変更前の版を `.liminalia/backups/cast-<日時>.json` に保存する（立ち絵調整サーバーと同じ保存先・命名規則）
 * - `liminalia.json` と翻訳ファイル（`lang/<言語>.json`）の更新時は変更前を `.liminalia/history/@config/`・`@lang/<言語>/` に保存し、
 *   部分更新 API（`ui`・`extra`・基本/ビルド設定・翻訳）では読み取り後に外部変更があれば書き込まず競合を返す
 */

const TRASH_DIR = join(".liminalia", "trash");
const TRASH_KEEP = 100;
/** ゴミ箱エントリ ID の形式（日時スタンプ、同一ミリ秒時は `-連番` 付き）。 */
const TRASH_ID = /^[0-9]{8}-[0-9]{6}-[0-9]{3}(-[0-9]+)?$/;
/** ゴミ箱内でシナリオファイルを格納する仮想カテゴリ名（素材カテゴリ名と衝突しないよう `@` 始まり）。 */
export const SCENARIO_TRASH = "@scenario";
/** 各ゴミ箱エントリ配下のメタデータファイル名（`.` 始まりにして復元対象カテゴリから除外）。 */
const TRASH_ITEMS = ".items.json";
/** ゴミ箱一覧で 1 エントリあたりに返す代表アイテム数の上限。 */
const TRASH_LIST_ITEMS = 20;
/** ゴミ箱内でカスタムテーマ（`themes/<id>` 全体）を格納する仮想カテゴリ名。 */
export const THEME_TRASH = "@themes";
const BACKUP_KEEP = 20;

export { configPartHash, configStep, refuseNotUtf8, updateConfig, updateConfigPart, writeConfigText } from "./manage-shared.ts";
export { createPlugin, listPlugins, localPluginDir, setPlugins, updatePlugin } from "./manage-plugins.ts";

// ---- 素材管理 ----

/** 素材のパス変更マップ（moves）に合わせて、シナリオ・翻訳・キャスト・設定・データ・CSS 内の参照を一括更新する。 */
function rewriteAssetReferences(ws: StudioWorkspace, kind: string, moves: Map<string, string>, remember: Remember) {
  const scriptLeft: { file: string; line: number }[] = [];
  const files: string[] = [];
  const before = scriptMap(ws);
  // マクロ定義（@define）の素材型引数に渡されたパスも書き換える
  const macros = projectMacros(ws.files().map((file) => [file, ws.script(file).script] as const));
  for (const file of ws.files()) {
    const { text, hash, script } = ws.script(file);
    const r = rewriteAssetInScript(text, script, ws.commands, kind, moves, macros);
    for (const line of r.left) scriptLeft.push({ file, line });
    if (r.changed.length === 0) continue;
    writeScriptUndoable(ws, file, r.text, hash, text, remember);
    files.push(file);
  }
  // 本文中の `{img …}` や `{@…}` が書き換わった行は原文ハッシュが変わるため、翻訳キーと訳文内のパスも追従更新する
  followLineKeys(ws, before, (t) => rewriteInlineAssets(t, ws.commands, kind, moves, macros) ?? t, remember);

  let cast = false;
  if (kind === "characters") {
    cast = updateCastUndoable(ws, (c) => moveCastImages(c, moves), false, remember);
    // Studio メタデータ内の顔切り抜き設定（立ち絵画像パスをキーに保持）も更新する
    updateStudioStateUndoable(ws, (s) => renameStateAssets(s, moves), remember);
  }
  const config: string[] = [];
  updateConfigUndoable(
    ws,
    (raw) => {
      config.push(...rewriteConfigAssets(raw, kind, moves));
      if (config.length === 0) return false;
    },
    remember,
  );
  // プラグインがスキーマ宣言したプロジェクトデータ（data/*.json）内の素材パス参照を更新する
  const data = new Set<string>();
  for (const [a, b] of moves) for (const f of renameInDeclaredData(ws, { kind: "asset", folder: kind, from: a, to: b }, remember)) data.add(f);
  // プロジェクト CSS（ui.css および同ディレクトリ配下）内の `url()` と `@import` を更新する
  const css: string[] = [];
  const kindDir = `${relative(ws.project.root, ws.project.paths.assets).split(sep).join("/")}/${kind}`;
  for (const { source, file } of assetTextFiles(ws.project)) {
    if (!isRenamedCss(source, file)) continue;
    const rel = relative(ws.project.root, file).split(sep).join("/");
    const text = readFileSync(file, "utf8");
    const next = renameCssAssets(text, rel, kindDir, moves);
    if (next === text) continue;
    writeTextUndoable(file, next, rel, remember);
    css.push(rel);
  }
  // 自動更新対象外で手動確認が必要な箇所（残存参照および式リテラル・データ・翻訳・テンプレート・プラグイン内の文字列一致箇所、VS Code の F2 と同基準）を抽出する
  const scenarios = ws.files().map((file) => {
    const { text, script } = ws.script(file);
    return { file, text, script };
  });
  const left = assetRenameLeft({ scenarios, scriptLeft, config: ws.readConfig(), texts: readAssetTextFiles(ws.project) }, ws.commands, kind, moves);
  return { files, cast, left, ...(config.length > 0 ? { config } : {}), ...(data.size > 0 ? { data: [...data] } : {}), ...(css.length > 0 ? { css } : {}) };
}

/**
 * 素材ファイルまたはフォルダをリネームする。参照しているシナリオ行、キャストの立ち絵パス（`characters` の場合）、
 * `liminalia.json` の `ui`・`extra`・`items` 内の素材参照、および顔切り抜き設定（`.liminalia/studio.json` の `heads`）も一括更新する。
 * 途中で書き込みに失敗した場合は、素材ファイル自体も含めて変更済み箇所をすべてロールバックする。
 */
export function renameAsset(ws: StudioWorkspace, kind: string, from: string, to: string): AssetRenameResult {
  const root = kindRoot(ws, kind);
  const src = managedPath(root, from, "素材");
  const dest = managedPath(root, to, "素材");
  if (!existsSync(src)) throw new StudioError(404, `${kind}/${from} がありません`);
  if (existsSync(dest)) throw new StudioError(409, `${kind}/${to} はすでにあります`);
  if ((dest + sep).startsWith(src + sep)) throw new StudioError(400, "フォルダをそのフォルダの中へは移動できません");
  refuseNotUtf8(ws);
  const isDir = statSync(src).isDirectory();
  /** 変更前パス → 変更後パスの対応表。 */
  const moves = new Map<string, string>();
  if (isDir) for (const f of filesUnder(src)) moves.set(`${from}/${f}`, `${to}/${f}`);
  else moves.set(from, to);

  let undo: string | null = null;
  const out = withRollback(RENAME_FAILED, (remember) => {
    const made = mkdirSync(dirname(dest), { recursive: true });
    renameSync(src, dest);
    ws.forgetAssets();
    const moved = moveStep(`${kind}/${from}`, src, dest, made ?? null);
    remember(
      `${kind}/${from}`,
      () => {
        moved.undo();
        ws.forgetAssets();
      },
      moved,
    );
    return { moved: [...moves.values()], ...rewriteAssetReferences(ws, kind, moves, remember) };
  }, (steps) => (undo = steps ? ws.journals.add(steps, () => ws.forgetAssets()) : null));
  return undo ? { ...out, undo } : out;
}

/**
 * 素材ファイルを新しいバイナリ（圧縮後のデータなど）で差し替える。`to` が `from` と異なる場合（例: `.png` → `.webp`）は元ファイルを退避して
 * 新ファイルを配置し、シナリオ・キャスト・設定・データ・CSS の参照も単一の Undo 可能操作として一括更新する。
 */
export function replaceAsset(ws: StudioWorkspace, kind: string, from: string, to: string, body: Buffer): AssetReplaceResult {
  const bad = assetProblem(ws.project.paths.assets, kind, to, body.length);
  if (bad) throw new StudioError(bad.status, bad.message);
  const root = kindRoot(ws, kind);
  const src = managedPath(root, from, "素材");
  const dest = managedPath(root, to, "素材");
  if (!existsSync(src)) throw new StudioError(404, `${kind}/${from} がありません`);
  if (!statSync(src).isFile()) throw new StudioError(400, `${kind}/${from} はファイルではありません`);
  const relFrom = relative(root, src).split(sep).join("/");
  const relTo = relative(root, dest).split(sep).join("/");

  if (relFrom === relTo) {
    const steps = putFile(ws.journals, `${kind}/${relTo}`, dest, body, root);
    const undo = ws.journals.add(steps, () => ws.forgetAssets());
    ws.forgetAssets();
    const st = statSync(dest);
    const size = imageHeadSize(dest, st.mtimeMs, st.size);
    return { kind, from: relFrom, to: relTo, bytes: st.size, ...(size ?? {}), files: [], cast: false, left: [], ...(undo ? { undo } : {}) };
  }

  if (existsSync(dest)) throw new StudioError(409, `${kind}/${relTo} はすでにあります`);
  refuseNotUtf8(ws);
  const moves = new Map<string, string>([[relFrom, relTo]]);
  let undo: string | null = null;
  const refs = withRollback(
    RENAME_FAILED,
    (remember) => {
      const wrote = putFile(ws.journals, `${kind}/${relTo}`, dest, body, root);
      for (const s of wrote) {
        remember(
          s.name,
          () => {
            s.undo();
            ws.forgetAssets();
          },
          s,
        );
      }
      const stash = ws.journals.stashPath();
      const removed = moveFile(`${kind}/${relFrom}`, src, stash, null);
      remember(
        `${kind}/${relFrom}`,
        () => {
          removed.undo();
          ws.forgetAssets();
        },
        removed,
      );
      ws.forgetAssets();
      return rewriteAssetReferences(ws, kind, moves, remember);
    },
    (steps) => (undo = steps ? ws.journals.add(steps, () => ws.forgetAssets()) : null),
  );
  const st = statSync(dest);
  const size = imageHeadSize(dest, st.mtimeMs, st.size);
  return { kind, from: relFrom, to: relTo, bytes: st.size, ...(size ?? {}), ...refs, ...(undo ? { undo } : {}) };
}

/** 単一の素材ファイルまたはフォルダをゴミ箱へ移動する（⌘Z 用の Undo ジャーナル ID も返す）。 */
export function trashAsset(ws: StudioWorkspace, kind: string, path: string): AssetTrashResult {
  const root = kindRoot(ws, kind);
  const src = managedPath(root, path, "素材");
  if (!existsSync(src)) throw new StudioError(404, `${kind}/${path} がありません`);
  const moved = statSync(src).isDirectory() ? filesUnder(src).map((f) => `${path}/${f}`) : [path];
  const { id, step } = moveAllToTrash(ws, [{ src, kind, path }]);
  ws.forgetAssets();
  const undo = ws.journals.add([step], () => ws.forgetAssets());
  return { id, moved, ...(undo ? { undo } : {}) };
}

/**
 * 複数の素材ファイルを単一のゴミ箱 ID にまとめて移動する（件数が多くても古い履歴の自動削除で一部だけ欠けることがなく、一括復元できる）。
 * いずれか 1 件でも未存在またはディレクトリの場合は何も移動しない。⌘Z 用の Undo ジャーナル ID も返す。
 */
export function trashAssets(ws: StudioWorkspace, items: readonly { kind: string; path: string }[]): AssetTrashResult {
  const { id, moved, step } = trashAssetFiles(ws, items);
  const undo = ws.journals.add([step], () => ws.forgetAssets());
  return { id, moved, ...(undo ? { undo } : {}) };
}

/** 複数素材をまとめてゴミ箱へ移動し、Undo ステップのみを返す（テーマ適用処理の複合 Undo エントリに組み込む用）。 */
function trashAssetsStep(ws: StudioWorkspace, items: readonly { kind: string; path: string }[]): Step {
  return trashAssetFiles(ws, items).step;
}

function trashAssetFiles(ws: StudioWorkspace, items: readonly { kind: string; path: string }[]): { id: string; moved: string[]; step: Step } {
  if (items.length === 0) throw new StudioError(400, "ごみ箱に入れる素材がありません");
  const seen = new Set<string>();
  const moves: { src: string; kind: string; path: string }[] = [];
  for (const { kind, path } of items) {
    if (seen.has(`${kind}/${path}`)) continue;
    seen.add(`${kind}/${path}`);
    const src = managedPath(kindRoot(ws, kind), path, "素材");
    if (!existsSync(src)) throw new StudioError(404, `${kind}/${path} がありません`);
    if (!statSync(src).isFile()) throw new StudioError(400, `${kind}/${path} はファイルではありません`);
    moves.push({ src, kind, path });
  }
  const { id, step } = moveAllToTrash(ws, moves);
  ws.forgetAssets();
  return { id, moved: moves.map((m) => `${m.kind}/${m.path}`), step };
}

/**
 * ファイルまたはディレクトリを移動する。別ボリューム間では `renameSync` が `EXDEV` で失敗するためコピー後に元を削除する
 * （素材フォルダを外部ドライブに置いている場合でもプロジェクト内の `.liminalia/trash` へ移動できるようにするため）。`rename` 引数はテストでの差し替え用。
 */
export function moveAcross(src: string, dest: string, rename: (a: string, b: string) => void = renameSync): void {
  try {
    rename(src, dest);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
    cpSync(src, dest, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
    rmSync(src, { recursive: true, force: true });
  }
}

/** `src` を `.liminalia/trash/<id>/<kind>/<path>` へ移動してゴミ箱 ID を返す（古いエントリは `TRASH_KEEP` 件までに整理）。 */
export function moveToTrash(ws: StudioWorkspace, src: string, kind: string, path: string): string {
  return moveAllToTrash(ws, [{ src, kind, path }]).id;
}

/**
 * 複数項目を単一のゴミ箱 ID 配下へ移動し、ゴミ箱 ID と ⌘Z 用 Undo ステップを返す。
 * Undo で元の場所へ戻して該当ゴミ箱エントリを削除し、Redo で同じ ID へ再移動する（自動整理でゴミ箱エントリが既に消えていた場合は復元しない）。
 */
function moveAllToTrash(ws: StudioWorkspace, moves: readonly { src: string; kind: string; path: string }[]): { id: string; step: Step } {
  // `.liminalia/trash` がシンボリックリンクの場合はプロジェクト外のファイルを操作しないよう拒否する
  const trash = requireStoreDir(ws.project.root, TRASH_DIR);
  const base = versionStamp(new Date());
  let id = base;
  for (let i = 1; existsSync(join(trash, id)); i++) id = `${base}-${i}`;
  const items: TrashItem[] = [];
  const placed: { src: string; dest: string }[] = [];
  for (const { src, kind, path } of moves) {
    const dest = join(trash, id, kind, ...path.split("/"));
    mkdirSync(dirname(dest), { recursive: true });
    const folder = statSync(src).isDirectory();
    moveAcross(src, dest);
    placed.push({ src, dest });
    items.push({ kind, path, ...(folder ? { folder: true } : {}) });
  }
  const list = `${JSON.stringify(items)}\n`;
  writeAtomic(join(trash, id, TRASH_ITEMS), list);
  // 保持上限を超えた古いゴミ箱エントリを削除する（ID 形式に一致する名前のみ対象とし、シンボリックリンクはリンク自体のみ外す）
  const ids = readdirSync(trash)
    .filter((name) => TRASH_ID.test(name))
    .sort()
    .reverse();
  for (const old of ids.slice(TRASH_KEEP)) removeStoreEntry(join(trash, old));
  const dir = join(trash, id);
  const step: Step = {
    name: `.liminalia/trash/${id}`,
    key: `trash:${id}`,
    undo: () => {
      for (const p of placed) {
        mkdirSync(dirname(p.src), { recursive: true });
        moveAcross(p.dest, p.src);
      }
      removeStoreEntry(dir);
    },
    redo: () => {
      for (const p of placed) {
        mkdirSync(dirname(p.dest), { recursive: true });
        moveAcross(p.src, p.dest);
      }
      writeAtomic(join(dir, TRASH_ITEMS), list);
    },
    isAfter: () => placed.every((p) => existsSync(p.dest) && !existsSync(p.src)),
    isBefore: () => placed.every((p) => existsSync(p.src) && !existsSync(p.dest)),
  };
  return { id, step };
}

/** 指定したゴミ箱 ID の項目を元の場所へ復元する（復元先に同名ファイルが既に存在する場合は何も復元せず拒否）。 */
export function restoreTrash(ws: StudioWorkspace, id: string): { restored: string[] } {
  if (!TRASH_ID.test(id)) throw new StudioError(400, `ごみ箱の ID として使えません: ${id}`);
  // ゴミ箱ディレクトリまたは対象 ID がシンボリックリンクの場合は外部ファイルの混入を防ぐため拒否する
  const dir = requireStoreDir(ws.project.root, TRASH_DIR, id);
  if (!existsSync(dir)) throw new StudioError(404, `ごみ箱に ${id} はありません`);
  // ゴミ箱内は `<カテゴリ>/<パス>`（シナリオは `@scenario/<パス>`）構造のため、削除単位の最上位ファイル・フォルダごとに復元する。
  // ゴミ箱内に混入したシンボリックリンクは外部ファイルを指す恐れがあるため復元対象から除外する
  const tops: { from: string; to: string; rel: string; limit: string }[] = [];
  const { root, paths } = ws.project;
  for (const k of readdirSync(dir, { withFileTypes: true })) {
    const kind = k.name;
    if (kind.startsWith(".") || !k.isDirectory()) continue;
    const base = kind === SCENARIO_TRASH ? paths.scenario : kind === THEME_TRASH ? join(root, "themes") : join(paths.assets, kind);
    // 復元先の境界ディレクトリを決定する（カテゴリフォルダ自体がリンクでも外部へ出ないよう検証し、意図的に外部配置された素材・シナリオフォルダはそのルートを境界とする）
    const limit = kind === THEME_TRASH ? root : outerLimit(root, kind === SCENARIO_TRASH ? paths.scenario : paths.assets);
    const walk = (d: string): void => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.isSymbolicLink()) continue;
        const p = join(d, e.name);
        const rel = relative(join(dir, kind), p);
        const to = join(base, rel);
        if (e.isDirectory() && isRealDir(to)) walk(p);
        else tops.push({ from: p, to, rel: `${kind}/${rel.split(sep).join("/")}`, limit });
      }
    };
    walk(join(dir, kind));
  }
  // 復元先パスがシンボリックリンク経由で境界ディレクトリの外へ出ないか検証する
  const outside = tops.filter((t) => !containedPath(t.limit, t.to));
  if (outside.length > 0) throw new StudioError(409, `復元先がフォルダの外を指すリンクを通るので戻せません: ${outside.map((t) => t.rel).join("、")}`);
  const taken = tops.filter((t) => lstatSync(t.to, { throwIfNoEntry: false }) !== undefined);
  if (taken.length > 0) throw new StudioError(409, `復元先に同じ名前のものがあります: ${taken.map((t) => t.rel).join("、")}`);
  for (const t of tops) {
    mkdirSync(dirname(t.to), { recursive: true });
    moveAcross(t.from, t.to);
  }
  removeStoreEntry(dir);
  ws.forgetAssets();
  return { restored: tops.map((t) => t.rel) };
}

/**
 * ゴミ箱内のエントリ一覧を新しい順で返す（カテゴリとパスは 1 エントリあたり最大 `TRASH_LIST_ITEMS` 件、移動日時付き。復元は `restoreTrash`）。
 * `.items.json` を持たない旧形式のエントリはディレクトリ直下のファイル・フォルダから一覧を補完する。
 */
export function listTrash(ws: StudioWorkspace): TrashEntry[] {
  // ゴミ箱がシンボリックリンクなら空配列を返し、個別エントリがシンボリックリンクのものも一覧から除外する
  const trash = storeDir(ws.project.root, TRASH_DIR);
  if (trash === null || !existsSync(trash)) return [];
  const ids = readdirSync(trash)
    .filter((id) => TRASH_ID.test(id) && isRealDir(join(trash, id)))
    .sort()
    .reverse();
  return ids.map((id) => {
    const dir = join(trash, id);
    let items: TrashItem[];
    try {
      items = (JSON.parse(readFileSync(join(dir, TRASH_ITEMS), "utf8")) as TrashItem[]).filter((i) => typeof i?.kind === "string" && typeof i?.path === "string");
    } catch {
      // `.items.json` を読み取れない場合はディレクトリ構造から項目一覧を再構築する
      items = readdirSync(dir)
        .filter((kind) => !kind.startsWith(".") && isRealDir(join(dir, kind)))
        .flatMap((kind) => readdirSync(join(dir, kind), { withFileTypes: true }).map((e): TrashItem => ({ kind, path: e.name, ...(e.isDirectory() ? { folder: true } : {}) })));
    }
    const shown = items.slice(0, TRASH_LIST_ITEMS).map((item) => {
      // カスタムテーマは `theme.json` の表示名（name）を取得して添える
      if (item.kind !== THEME_TRASH) return item;
      try {
        const name = (JSON.parse(readFileSync(join(dir, THEME_TRASH, item.path, "theme.json"), "utf8")) as { name?: unknown }).name;
        return typeof name === "string" ? { ...item, name } : item;
      } catch {
        // `theme.json` を読み取れない場合はテーマ ID のまま返す
        return item;
      }
    });
    const time = versionTime(id);
    return { id, time: time === null ? statSync(dir).mtime.toISOString() : new Date(time).toISOString(), items: shown, total: items.length };
  });
}

/** 指定した素材カテゴリ配下に新しいサブフォルダを作成する。 */
export function makeAssetFolder(ws: StudioWorkspace, kind: string, path: string): void {
  const dir = managedPath(kindRoot(ws, kind), path, "フォルダ");
  if (existsSync(dir)) throw new StudioError(409, `${kind}/${path} はすでにあります`);
  mkdirSync(dir, { recursive: true });
  ws.forgetAssets();
}

/** OS ファイラで開く素材フォルダの実パスを検証・取得する（シンボリックリンク経由のディレクトリ外脱出を拒否）。 */
export function assetFolderToReveal(ws: StudioWorkspace, kind: string, path: string): string {
  const root = kindRoot(ws, kind);
  if (path) managedPath(root, path, "フォルダ");
  mkdirSync(ws.project.paths.assets, { recursive: true });
  let dir = ws.project.paths.assets;
  for (const part of [kind, ...(path ? path.split("/") : [])]) {
    dir = join(dir, part);
    try {
      const info = lstatSync(dir);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new StudioError(400, `フォルダを開けません: ${kind}/${path}`);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      mkdirSync(dir);
    }
  }
  return dir;
}

// ---- シナリオファイル管理 ----

/** OS ファイラで選択表示するシナリオファイルのパスを返す（実在する `.lim` ファイルのみ許可）。 */
export function scenarioFileToReveal(ws: StudioWorkspace, file: string): string {
  const path = ws.path(file);
  if (!ws.files().includes(file)) throw new StudioError(404, `${file}.lim がありません`);
  return path;
}

/** OS ファイラで選択表示する素材ファイルのパスを返す（途中階層のシンボリックリンクを拒否）。 */
export function assetFileToReveal(ws: StudioWorkspace, kind: string, path: string): string {
  const root = kindRoot(ws, kind);
  const target = managedPath(root, path, "素材");
  let current = ws.project.paths.assets;
  const parts = [kind, ...path.split("/")];
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    let info;
    try { info = lstatSync(current); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new StudioError(404, `${kind}/${path} がありません`);
      throw e;
    }
    if (info.isSymbolicLink() || (index === parts.length - 1 ? !info.isFile() : !info.isDirectory())) throw new StudioError(400, `フォルダを開けません: ${kind}/${path}`);
  }
  return target;
}

/** 新規シナリオファイルを作成する（`text` 省略時は先頭ラベルのみの初期テンプレート）。 */
export function createScenario(ws: StudioWorkspace, file: string, text?: string): void {
  if (existsSync(ws.path(file))) throw new StudioError(409, `${file}.lim はすでにあります`);
  const name = file.slice(file.lastIndexOf("/") + 1);
  const body = text ?? `# ${/^[\p{L}\p{N}_-]+$/u.test(name) ? name : "start"}\n`;
  const r = ws.write(file, body, null, false);
  if (!r.ok) throw new StudioError(409, `${file}.lim はすでにあります`);
}

/** シナリオファイルを複製する（既存のジャンプ先参照は書き換えず、複製先内の自己参照ラベルも元のまま維持する）。 */
export function duplicateScenario(ws: StudioWorkspace, from: string, to: string): void {
  createScenario(ws, to, ws.fileText(from).text);
}

/**
 * シナリオファイルをリネームする。全シナリオ内のジャンプ先参照（`@jump`・`@call`・`@use`・選択肢・ジャンプ先型引数）を一括更新し、
 * 変更履歴ディレクトリも移動する。あわせてファイル名を参照する以下の箇所も追従させる:
 * - `liminalia.json` の `entry`・`afterLoad`・`extra.replay` / `extra.chapters` の `target`・`extra.flowchart.titles` のキー・ジャンプ先変数の初期値
 *   （`entry` または `afterLoad` が変更された場合は `entry: true` で再起動を促す）
 * - 翻訳キー・`voice-lock.json` のキー（`"ファイル:…"`）・`reviews/` スレッドの対象ファイル名
 * - `.liminalia/studio.json` のブックマーク・ブレークポイント・前回位置・フローチャート座標、および `lim regress` のベースライン画像
 * 途中で書き込みに失敗した場合は変更済み箇所をすべてロールバックする。
 */
export function renameScenario(ws: StudioWorkspace, from: string, to: string): ScenarioRenameResult {
  const src = ws.path(from);
  const dest = ws.path(to);
  if (!existsSync(src)) throw new StudioError(404, `${from}.lim がありません`);
  if (existsSync(dest)) throw new StudioError(409, `${to}.lim はすでにあります`);
  refuseNotUtf8(ws);
  const specOf = (name: string) => ws.commands.get(name);
  const rewrite = (file: string) => {
    const { text, script } = ws.script(file);
    return rewriteFileInScript(text, script, specOf, from, to).text;
  };
  const before = ws.script(from);
  const labels: string[] = [];
  visit(before.script.body, (s) => {
    if (s.kind === "label") labels.push(s.name);
  });
  const variables = targetVariables(scriptMap(ws).values());
  return withRollback(RENAME_FAILED, (remember) => {
    const files: string[] = [];
    // リネーム対象ファイル自身の内容を更新して新ファイル名で書き込み、旧ファイルを削除する
    const own = rewrite(from);
    const created = ws.write(to, own, null, false);
    if (!created.ok) throw new StudioError(409, `${to}.lim はすでにあります`);
    remember(`${to}.lim`, () => {
      rmSync(dest, { force: true });
      ws.touched(dest);
    });
    rmSync(src);
    ws.touched(src);
    remember(`${from}.lim`, () => {
      writeAtomic(src, before.text);
      ws.touched(src);
    });
    // 変更履歴ディレクトリがシンボリックリンクでない場合のみ履歴ディレクトリも新ファイル名へ移動する
    const oldHistory = storeDir(ws.project.root, HISTORY_DIR, ...from.split("/"));
    const newHistory = storeDir(ws.project.root, HISTORY_DIR, ...to.split("/"));
    if (oldHistory !== null && newHistory !== null && existsSync(oldHistory) && !existsSync(newHistory)) {
      mkdirSync(dirname(newHistory), { recursive: true });
      renameSync(oldHistory, newHistory);
      remember(`.liminalia/history/${from}`, () => renameSync(newHistory, oldHistory));
    }
    for (const file of ws.files()) {
      if (file === to) continue;
      const { text, hash } = ws.script(file);
      const out = rewrite(file);
      if (out === text) continue;
      writeScriptUndoable(ws, file, out, hash, text, remember);
      files.push(file);
    }
    renameTranslationKeys(ws, from, to, remember);
    renameVoiceLockFile(ws, from, to, remember);
    renameReviewFile(ws.project, from, to, remember);
    for (const label of labels) renameBaselines(ws, { file: from, from: label, to: label, toFile: to }, remember);
    // Studio メタデータ（ブックマーク・ブレークポイント・前回オープン位置・フローチャート座標・シーンマーク）のファイル名を更新する
    updateStudioStateUndoable(ws, (st) => renameStateFile(st, from, to), remember);
    // `liminalia.json` 内のファイル参照（entry・afterLoad・回想/章・フローチャート見出し・ジャンプ先変数初期値・シーン情報・無音シーン指定）を更新する
    let entry = false;
    let config: string[] = [];
    let left: string[] = [];
    updateConfigUndoable(
      ws,
      (raw) => {
        left = configFileLeft(raw, from, to);
        config = rewriteConfigFile(raw, from, to, variables);
        if (config.length === 0) return false;
        entry = config.includes("entry") || config.includes("afterLoad");
      },
      remember,
    );
    if (entry) ws.targetsChanged();
    const data = renameInDeclaredData(ws, { kind: "file", from, to }, remember);
    // シナリオテスト定義内の `from`・`expect reach` および式内ジャンプ先を更新する
    const tests = renameInTests(ws, { kind: "file", from, to }, remember);
    return { files, entry, ...(data.length > 0 ? { data } : {}), ...(config.length > 0 ? { config } : {}), ...(left.length > 0 ? { left } : {}), ...(tests ? { tests } : {}) };
  });
}

/**
 * マクロ（`@define`）を一括リネームする（`lim rename macro` 相当）。`@define` 定義行と全シナリオの呼び出し（コマンド行・インライン `{@…}`・`@with`）を更新し、
 * `liminalia.json` の `commandDefaults` キーも追従させる。本文が変化した行の翻訳キーと `voice-lock.json` キーも新しい行キーへ付け替える。
 * 同名の `@define` が複数ファイルに存在する場合は `file` 引数で対象ファイルの指定を必須とし、そのファイルおよび `@use` 解決順でその定義を参照するファイル
 * （ランタイムの `findDefine` と同一基準）のみを書き換え、`commandDefaults` は旧キーを残したまま新キーへ複製する。途中失敗時はロールバックする。
 */
export function renameMacro(ws: StudioWorkspace, from: string, to: string, file?: string): MacroRenameResult {
  const defines = (f: string, name: string) => ws.script(f).script.body.some((s) => s.kind === "define" && s.name === name);
  const found = ws.files().filter((f) => defines(f, from));
  if (found.length === 0) throw new StudioError(404, `マクロ @${from} がありません（@define ${from}(…) が見つかりません）`);
  if (file !== undefined && !found.includes(file)) throw new StudioError(404, `${file}.lim に @define ${from} がありません`);
  if (found.length > 1 && file === undefined) throw new StudioError(409, `@define ${from} が ${found.map((f) => `${f}.lim`).join("、")} にあります。先に一つにしてください`);
  if (from === to) return { files: [], lines: 0, config: false };
  // 同名マクロが複数ファイルにある場合は選択された定義に解決されるファイルのみ対象とし、単一定義なら @use 漏れファイルも含め全件対象とする
  const home = (f: string): string | null => {
    if (defines(f, from)) return f;
    for (const s of ws.script(f).script.body) if (s.kind === "use" && found.includes(s.file)) return s.file;
    return null;
  };
  const only = found.length > 1 ? file! : null;
  const problem = macroNameProblem(to, ws.commands);
  if (problem) throw new StudioError(400, problem);
  if (ws.files().some((f) => ws.script(f).script.body.some((s) => s.kind === "define" && s.name === to))) throw new StudioError(409, `マクロ @${to} はすでにあります`);
  refuseNotUtf8(ws);
  const before = scriptMap(ws);
  return withRollback(RENAME_FAILED, (remember) => {
    const files: string[] = [];
    let lines = 0;
    for (const f of ws.files()) {
      if (only !== null && home(f) !== only) continue;
      const { text, hash, script } = ws.script(f);
      const r = rewriteMacroInScript(text, script, from, to);
      if (r.changed.length === 0) continue;
      writeScriptUndoable(ws, f, r.text, hash, text, remember);
      files.push(f);
      lines += r.changed.length;
    }
    // 本文中の `{@マクロ}` が書き換わった行は原文ハッシュが変わるため、翻訳キーと訳文内の `{@マクロ}` も更新する
    const esc = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    followLineKeys(ws, before, (t) => t.replace(new RegExp(`\\{@${esc}(?=[\\s}])`, "g"), `{@${to}`), remember);
    const config = updateConfigUndoable(ws, (raw) => (rewriteConfigMacro(raw, from, to, only !== null) ? undefined : false), remember);
    return { files, lines, config };
  });
}

/** シナリオファイルをゴミ箱へ移動する（エントリポイントに指定されているファイルは削除不可）。 */
export function trashScenario(ws: StudioWorkspace, file: string): AssetTrashResult {
  const src = ws.path(file);
  if (!existsSync(src)) throw new StudioError(404, `${file}.lim がありません`);
  if (ws.project.config.entry.split("#")[0] === file) throw new StudioError(400, `${file} は「はじめから」のファイルのため削除できません`);
  const id = moveToTrash(ws, src, SCENARIO_TRASH, `${file}.lim`);
  ws.touched(src);
  return { id, moved: [file] };
}

// ---- 変数管理 ----

/** シナリオ内で使用されている変数と初期値定義済み変数の一覧を返す（`game`・`system`・`temp` の順、同スコープ内は自然順ソート）。 */
export function listVariables(ws: StudioWorkspace): VariableInfo[] {
  const map = new Map<string, VariableInfo>();
  const get = (path: string): VariableInfo => {
    let v = map.get(path);
    if (!v) map.set(path, (v = { path, scope: path.split(".")[0] as VariableInfo["scope"], writes: [], reads: [] }));
    return v;
  };
  for (const [path, value] of Object.entries(ws.readVariables())) get(path).initial = value;
  for (const file of ws.files()) {
    for (const u of variableUses(ws.script(file).script, ws.commands)) {
      const v = get(u.path);
      const list = u.write ? v.writes : v.reads;
      if (!list.some((x) => x.file === file && x.line === u.line)) list.push({ file, line: u.line });
    }
  }
  const order = { game: 0, system: 1, temp: 2 };
  // 変数名に含まれる数値は数値順で比較する（`chapter_2` を `chapter_10` より前に並べる）
  return [...map.values()].sort((a, b) => order[a.scope] - order[b.scope] || a.path.localeCompare(b.path, "en", { numeric: true }));
}

/** 変数の初期値を設定または削除する（`remove: true` で削除、`temp` スコープの変数には初期値を設定不可）。 */
export function setVariable(ws: StudioWorkspace, path: string, value: Value, remove: boolean, create = false): void {
  if (!isVariablePath(path) || path.startsWith("temp.")) throw new StudioError(400, `初期値を設定できる変数は game.名前 か system.名前 です: ${path}`);
  forbidPath(path);
  updateConfig(ws, (raw) => {
    const vars = { ...((raw.variables as Record<string, Value> | undefined) ?? {}) };
    if (create && Object.hasOwn(vars, path)) throw new StudioError(409, `この変数にはもう初期値があります: ${path}`);
    if (remove) delete vars[path];
    else vars[path] = value;
    if (Object.keys(vars).length === 0) delete raw.variables;
    else raw.variables = Object.fromEntries(Object.entries(vars).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  });
}

/** プロトタイプ汚染を防ぐため禁止プロパティ名（`__proto__` 等、ランタイム側でも代入拒否されるもの）を含む変数パスを拒否する。 */
function forbidPath(path: string): void {
  const bad = path.split(".").find((k) => FORBIDDEN_PROPERTIES.has(k));
  if (bad) throw new StudioError(400, `${bad} は変数の名前やキーに使えません: ${path}`);
}

/**
 * 変数を一括リネームする。シナリオ内の参照・代入箇所および初期値定義キーを書き換える（`game`・`system`・`temp` 間のスコープ変更にも対応）。
 * あわせて `liminalia.json` の `ui`・`extra` 内の条件式（`"if"`）および Studio の条件付きブレークポイントも更新し、途中失敗時はロールバックする。
 */
export function renameVariable(ws: StudioWorkspace, from: string, to: string): { files: string[]; tests?: TestRenameResult } {
  if (!isVariablePath(from) || !isVariablePath(to)) throw new StudioError(400, `変数名は game.名前、system.名前、temp.名前 のどれかの形で指定します: ${to}`);
  if (from === to) return { files: [] };
  forbidPath(to);
  const used = listVariables(ws);
  if (used.some((v) => v.path === to)) throw new StudioError(409, `変数 ${to} はすでにあります`);
  refuseNotUtf8(ws);
  const before = scriptMap(ws);
  return withRollback(RENAME_FAILED, (remember) => {
    const files: string[] = [];
    for (const file of ws.files()) {
      const { text, hash, script } = ws.script(file);
      const r = rewriteVariableInScript(text, script, ws.commands, from, to);
      if (r.changed.length === 0) continue;
      writeScriptUndoable(ws, file, r.text, hash, text, remember);
      files.push(file);
    }
    // 本文中の `{= 変数}` が書き換わった行は原文ハッシュが変わるため、翻訳キーと訳文内の変数参照も更新する
    followLineKeys(ws, before, (t) => renameVariableInLine(t, from, to), remember);
    // `liminalia.json` の変数初期値キーおよび条件式（タイトル画面分岐やシステムボイス条件などの `"if"`）を更新する
    updateConfigUndoable(ws, (raw) => (rewriteConfigVariable(raw, from, to) ? undefined : false), remember);
    updateStudioStateUndoable(ws, (st) => renameStateVariable(st, from, to), remember);
    // プラグインがスキーマ宣言したプロジェクトデータ内のフラグ名および条件式を更新する
    const data = renameInDeclaredData(ws, { kind: "variable", from, to }, remember);
    // シナリオテストの `set` と `expect` 式を更新する（未更新だと旧変数が null になり expect が誤って通過する恐れがあるため）
    const tests = renameInTests(ws, { kind: "variable", from, to }, remember);
    return { files: [...files, ...data.map((d) => `data/${d}`)], ...(tests ? { tests } : {}) };
  });
}

// ---- プロジェクト設定 ----

/** `liminalia.json` のトップレベルキーの標準並び順（新規キー追加時は直前の既存キーの後ろへ挿入する）。 */
const CONFIG_ORDER = ["id", "title", "version", "author", "screen", "entry", "titleScreen", "afterLoad", "allowScript", "saves", "paths", "languages", "variables", "ui", "extra", "plugins", "import", "check", "scenes", "fmt", "build"];

/** `liminalia.json` のうち Studio の「作品」設定（基本設定・ビルド設定）で編集する項目を抽出して返す。 */
export function readSettings(ws: StudioWorkspace): ProjectSettings {
  return pickSettings(ws.readConfig() as unknown as Record<string, unknown>);
}

function pickSettings(raw: Record<string, unknown>): ProjectSettings {
  return Object.fromEntries(SETTINGS_KEYS.filter((k) => raw[k] !== undefined).map((k) => [k, raw[k]])) as ProjectSettings;
}

/**
 * プロジェクト設定を更新する。未送信または空の項目は削除し（`id`・`title`・`entry` は必須）、バリデーション違反があれば書き込まない。
 * `baseHash`（読み取り時の `configPartHash(readSettings)`）指定時に外部変更と競合していれば書き込まず現在値を返す。
 * ビルド設定など即時反映される項目以外でサーバー起動時の値から変化があれば `restart: true` を返す。
 */
export function setSettings(ws: StudioWorkspace, settings: unknown, baseHash?: string): ({ ok: true; hash: string | null } & SettingsResult) | { ok: false; current: PartRead<ProjectSettings> } {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new StudioError(400, "settings はオブジェクトで送ってください");
  const next = prune(settings) as Record<string, unknown>;
  const problems = settingsProblems(ws, next);
  if (problems.length > 0) throw new StudioError(400, problems.join("\n"));
  const r = updateConfigPart(ws, pickSettings, baseHash, (raw) => {
    for (const key of SETTINGS_KEYS) {
      if (next[key] === undefined) delete raw[key];
      else placeKey(raw, key, next[key]);
    }
  });
  if (!r.ok) return r;
  return { ...r, restart: restartNeeded(ws, ws.readConfig() as unknown as Record<string, unknown>) };
}

/**
 * サーバー再起動が必要な設定項目（基本設定およびプラグイン一覧）がサーバー起動時点の値から変化しているか判定する。
 * ビルド設定およびチェック・フォーマット設定（実行の都度 `liminalia.json` から読み直される項目）は再起動不要。
 * 保存直後および読み込み時（Undo で起動時の値に戻った際に再起動バナーを消すため）の両方で評価する。
 */
export function restartNeeded(ws: StudioWorkspace, next: Record<string, unknown>): boolean {
  const running = ws.project.config as unknown as Record<string, unknown>;
  return RESTART_KEYS.some((k) => JSON.stringify(prune(next[k]) ?? (k === "plugins" ? [] : undefined)) !== JSON.stringify(prune(running[k]) ?? (k === "plugins" ? [] : undefined)));
}

/** 空文字列・空オブジェクト・空配列を再帰的に除去する。 */
function prune(v: unknown): unknown {
  if (Array.isArray(v)) return v.length > 0 ? v : undefined;
  if (v && typeof v === "object") {
    const out = Object.fromEntries(Object.entries(v).flatMap(([k, x]) => {
      const p = prune(x);
      return p === undefined ? [] : [[k, p]];
    }));
    return Object.keys(out).length > 0 ? out : undefined;
  }
  return v === "" || v === null ? undefined : v;
}

/** 指定キーが既に存在すればその位置で値を更新し、存在しなければ `CONFIG_ORDER` に従った位置へ挿入する。 */
function placeKey(raw: Record<string, unknown>, key: string, value: unknown): void {
  if (key in raw) {
    raw[key] = value;
    return;
  }
  const at = CONFIG_ORDER.indexOf(key);
  const entries = Object.entries(raw);
  const index = entries.findIndex(([k]) => CONFIG_ORDER.indexOf(k) > at);
  entries.splice(index < 0 ? entries.length : index, 0, [key, value]);
  for (const k of Object.keys(raw)) delete raw[k];
  Object.assign(raw, Object.fromEntries(entries));
}

/** Steam Input アクションに割り当て可能なゲーム操作ターゲット一覧（`packages/desktop` の `store.cjs` 内の `INPUT_TARGETS` と同一）。 */
export const STEAM_INPUT_TARGETS: readonly unknown[] = ["a", "b", "x", "y", "lb", "rb", "lt", "rt", "select", "start", "up", "down", "left", "right", "advance", "back", "quick-save", "quick-load", "save", "load", "auto", "skip", "rollback", "rollforward", "prev-choice", "next-choice", "next-unread", "backlog", "config", "flowchart", "screenshot", "hide", "menu", "title"];

/** プロジェクト設定オブジェクトのバリデーションエラー一覧を返す。 */
function settingsProblems(ws: StudioWorkspace, s: Record<string, unknown>): string[] {
  const out: string[] = [];
  const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  const str = (v: unknown) => v === undefined || typeof v === "string";
  const bool = (v: unknown) => v === undefined || typeof v === "boolean";
  const int = (v: unknown, min: number) => v === undefined || (Number.isInteger(v) && (v as number) >= min);
  const strings = (v: unknown) => v === undefined || (Array.isArray(v) && v.every((x) => typeof x === "string"));
  const oneOf = (v: unknown, values: readonly string[]) => v === undefined || values.includes(v as string);
  const target = (name: string, v: unknown) => {
    if (typeof v !== "string") return;
    const [file = "", label] = v.split("#");
    if (!ws.files().includes(file)) return out.push(`${name} のファイル ${file} がありません`);
    if (label !== undefined && !ws.script(file).script.body.some((x) => x.kind === "label" && x.name === label)) out.push(`${name} のラベル #${label} が ${file} にありません`);
  };
  const requiredNames = { id: "プロジェクト ID", title: "タイトル", entry: "開始シナリオ" } as const;
  for (const key of ["id", "title", "entry"] as const) if (typeof s[key] !== "string") out.push(`${requiredNames[key]} は空にできません`);
  if (!str(s.version) || !str(s.author)) out.push("バージョンと作者は文字で入力してください");
  // `id` と `version` はビルド出力フォルダ・ファイル名に使われる。`id` は変更時のみ新規作成時と同じ形式を要求する（既存の手書き ID でも他項目の保存を妨げないため）
  if (typeof s.id === "string" && (unsafeProjectId(s.id) || (s.id !== ws.readConfig().id && !(PROJECT_ID_PATTERN.test(s.id) && s.id.length <= PROJECT_ID_MAX)))) out.push(`プロジェクト ID は英数字、_、- で入力し、英数字で始めて ${PROJECT_ID_MAX} 文字以内にしてください`);
  if (typeof s.version === "string" && !plainName(s.version)) out.push("バージョンに / と \\ と制御文字は使えません（書き出したファイル名に入ります）");
  if (s.screen !== undefined && !(isObj(s.screen) && int(s.screen.width, 1) && int(s.screen.height, 1) && s.screen.width !== undefined && s.screen.height !== undefined)) out.push("画面の幅と高さは 1 以上の整数で入力してください");
  target("開始シナリオ", s.entry);
  if (s.afterLoad !== undefined) target("ロード直後に呼ぶラベル", s.afterLoad);
  if (!bool(s.titleScreen) || !bool(s.allowScript)) out.push("タイトル画面と @script の設定が正しくありません");
  if (s.saves !== undefined && !(isObj(s.saves) && oneOf(s.saves.location, ["user", "portable"]) && bool(s.saves.protect) && (s.saves.carryFrom === undefined || (isObj(s.saves.carryFrom) && Object.values(s.saves.carryFrom).every((v) => typeof v === "string"))))) out.push("セーブデータの設定が正しくありません");
  if (s.paths !== undefined && !(isObj(s.paths) && Object.entries(s.paths).every(([k, v]) => ["scenario", "assets", "data", "cast", "lang", "voiceLock", "out"].includes(k) && typeof v === "string"))) out.push("フォルダ構成にはフォルダ名を入力してください");
  if (s.import !== undefined && !(isObj(s.import) && (s.import.tyrano === undefined || (isObj(s.import.tyrano) && typeof s.import.tyrano.source === "string" && str(s.import.tyrano.profile))))) out.push("インポート元（TyranoScript）のフォルダを指定してください");
  const c = s.check;
  if (c !== undefined) {
    if (!isObj(c)) out.push("構文チェックの設定が正しくありません");
    else {
      if (c.punctuation !== undefined && c.punctuation !== false && !(isObj(c.punctuation) && strings(c.punctuation.off))) out.push("句読点と括弧のチェック設定が正しくありません（オフにするか、外すチェック名の一覧を入力してください）");
      if (c.rules !== undefined && !(Array.isArray(c.rules) && c.rules.every((r) => isObj(r) && typeof r.rule === "string"))) out.push("演出チェックのルール設定が正しくありません");
      out.push(...checkSeverityConfig(c.severity).map((d) => d.message));
      if (!oneOf(c.variables, ["declared"])) out.push("未定義の変数チェックの設定が正しくありません");
    }
  }
  const fmt = s.fmt;
  if (fmt !== undefined && !(isObj(fmt) && (fmt.indent === undefined || fmt.indent === "tab" || (Number.isInteger(fmt.indent) && (fmt.indent as number) >= 0 && (fmt.indent as number) <= 8)))) out.push("自動整形の字下げは 0 から 8 の空白数かタブを指定してください");
  if (isObj(fmt) && !bool(fmt.expressions)) out.push("自動整形の設定が正しくありません");
  const b = s.build;
  if (b !== undefined) {
    if (!isObj(b)) return [...out, "書き出しの設定が正しくありません"];
    if (!str(b.bundleId) || !str(b.icon) || !str(b.winIcon) || !str(b.executableName)) out.push("バンドル ID、アイコン、実行ファイル名は文字で入力してください");
    if (b.iconBackground !== undefined && !(typeof b.iconBackground === "string" && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(b.iconBackground))) out.push("アイコンの背景色は #rrggbb の形式で入力してください");
    // `executableName` は Windows / macOS / Linux のいずれにビルドしても有効なファイル名のみ許可する
    if (typeof b.executableName === "string") {
      const problems = (["windows", "mac", "linux"] as const).flatMap((p) => fileNameProblems(b.executableName as string, p).filter((x) => x.level === "error").map((x) => x.message));
      if (problems.length > 0) out.push(`実行ファイル名: ${[...new Set(problems)].join("、")}`);
    }
    if (b.crashReport !== undefined && !(isObj(b.crashReport) && typeof b.crashReport.url === "string" && /^https?:\/\//.test(b.crashReport.url))) out.push("クラッシュレポートの送信先は http:// または https:// で始まる URL を入力してください");
    if (b.feedback !== undefined && !(isObj(b.feedback) && (b.feedback.url === undefined || (typeof b.feedback.url === "string" && /^https?:\/\//.test(b.feedback.url))))) out.push("テスト版の指摘の送信先は http:// または https:// で始まる URL を入力してください");
    if (!int(b.verifyWait, 0) || !int(b.buildNumber, 1)) out.push("確認の待ち時間は 0 以上、ビルド番号は 1 以上の整数で入力してください");
    if (!bool(b.asar) || !bool(b.resizable) || !bool(b.encrypt)) out.push("書き出しの基本設定に正しくない値があります");
    if (!strings(b.exclude) || !strings(b.forbid)) out.push("除外する素材と混入を禁止する素材は一覧で入力してください");
    if (b.variants !== undefined && !(isObj(b.variants) && Object.entries(b.variants).every(([k, v]) => /^[A-Za-z0-9_-]+$/.test(k) && isObj(v) && strings(v.forbid) && strings(v.exclude) && bool(v.contentFilter) && bool(v.feedback)))) out.push("エディションの設定が正しくありません（エディション名は英数字、_、- で入力してください）");
    if (b.subsetFonts !== undefined && !(isObj(b.subsetFonts) && Array.isArray(b.subsetFonts.files) && strings(b.subsetFonts.files) && str(b.subsetFonts.text))) out.push("サブセット化するフォントの設定が正しくありません");
    if (!oneOf(b.gpu, ["high-performance", "default"])) out.push("使用する GPU の設定が正しくありません");
    const a = b.android;
    // Android 署名設定は 3 項目すべてを揃えるかすべて省略するかのいずれかとする（`targetSdk` 等のみの指定は可）
    const signing = isObj(a) ? [a.keystore, a.alias, a.storePasswordEnv] : [];
    if (a !== undefined && !(isObj(a) && (signing.every((x) => typeof x === "string") || signing.every((x) => x === undefined)) && str(a.keyPasswordEnv))) out.push("Android の署名には、署名用ファイル、署名キー名、パスワードの環境変数名の三つを入力してください");
    if (isObj(a) && !int(a.targetSdk, 24)) out.push("Android の対象バージョンは 24 以上の整数で入力してください");
    if (b.ios !== undefined && !(isObj(b.ios) && str(b.ios.team))) out.push("iOS の開発チーム ID は文字で入力してください");
    if (isObj(b.ios) && !oneOf(b.ios.audioSession, ["ambient", "playback"])) out.push("iOS の音声設定が正しくありません");
    const m = b.mobile;
    if (m !== undefined) {
      const okAudio = m === undefined || !isObj(m) || m.audio === undefined || (isObj(m.audio) && oneOf(m.audio.format, ["m4a", "opus"]) && str(m.audio.bitrate) && strings(m.audio.folders));
      const okImages = !isObj(m) || m.images === undefined || (isObj(m.images) && oneOf(m.images.format, ["webp"]) && (m.images.quality === undefined || (typeof m.images.quality === "number" && m.images.quality >= 0 && m.images.quality <= 100)) && strings(m.images.folders));
      if (!isObj(m) || !okAudio || !okImages) out.push("モバイルアプリの設定が正しくありません");
    }
    const up = b.update;
    if (up !== undefined && !(isObj(up) && typeof up.url === "string" && /^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)[:/])/.test(up.url) && bool(up.checkOnStartup) && bool(up.steam))) out.push("自動アップデートの設定が正しくありません（URL は https:// で始めてください）");
    const shop = b.store;
    if (shop !== undefined) {
      if (!isObj(shop)) out.push("ストア配信の設定が正しくありません");
      else {
        const p = shop.products;
        if (p !== undefined && !(isObj(p) && Object.entries(p).every(([k, v]) => /^[\p{ID_Start}_][\p{ID_Continue}_]*$/u.test(k) && isObj(v) && str(v.ios) && str(v.android) && int(v.steam, 1) && Object.values(v).every((x) => typeof x === "string" || typeof x === "number"))))
          out.push("商品の設定が正しくありません（商品名は英数字で始め、各ストアの商品 ID を入力してください）");
        const d = shop.desktop;
        if (d !== undefined && !(isObj(d) && typeof d.module === "string" && d.module !== "" && (d.options === undefined || isObj(d.options)))) out.push("デスクトップ版のストアプラグインを指定してください");
        const a = shop.android;
        if (a !== undefined && !(isObj(a) && Array.isArray(a.libraries) && strings(a.libraries))) out.push("Google Play 課金用のライブラリファイルは一覧で入力してください");
      }
    }
    const mac = b.mac;
    if (mac !== undefined && !(isObj(mac) && str(mac.signIdentity) && str(mac.entitlements) && str(mac.notaryProfile) && bool(mac.notarize))) out.push("Mac の署名と公証の設定が正しくありません");
    const win = b.windows;
    if (win !== undefined) {
      const sign = isObj(win) ? win.sign : undefined;
      if (!isObj(win) || (sign !== undefined && !(isObj(sign) && str(sign.pfx) && str(sign.passwordEnv) && str(sign.timestampUrl) && strings(sign.command) && oneOf(sign.ifMissing, ["fail", "skip"])))) out.push("Windows の署名設定が正しくありません");
      if (isObj(win) && win.installer !== undefined && !(typeof win.installer === "boolean" || (isObj(win.installer) && bool(win.installer.perMachine) && bool(win.installer.desktopShortcut) && (win.installer.languages === undefined || (Array.isArray(win.installer.languages) && win.installer.languages.every((l) => l === "ja" || l === "en")))))) out.push("Windows インストーラーの設定が正しくありません");
      if (isObj(sign) && Array.isArray(sign.command) && sign.command.length > 0 && !sign.command.some((a) => typeof a === "string" && a.includes("{file}"))) out.push('Windows の署名コマンドには、署名するファイルの場所に "{file}" を入れてください');
      if (isObj(win) && win.wrap !== undefined && !(Array.isArray(win.wrap) && strings(win.wrap) && win.wrap.some((a) => String(a).includes("{file}")))) out.push('Windows のラップコマンドには、実行ファイルの場所に "{file}" を入れてください');
    }
    const br = b.browser;
    if (isObj(br) && !bool(br.encrypt)) out.push("ブラウザ版の暗号化設定が正しくありません");
    if (isObj(br) && !strings(br.studioOnlyPlugins)) out.push("配布から外す制作専用プラグインは一覧で入力してください");
    const st = b.steam;
    if (st !== undefined) {
      if (!isObj(st) || !int(st.appId, 1) || st.appId === undefined) out.push("Steam には App ID（1 以上の整数）を入力してください");
      else {
        if (st.achievements !== undefined && !(isObj(st.achievements) && Object.values(st.achievements).every((v) => typeof v === "string"))) out.push("Steam の実績は @achieve の名前と実績の API 名の組で入力してください");
        if (st.variants !== undefined && !(isObj(st.variants) && Object.values(st.variants).every((v) => int(v, 1)))) out.push("Steam のエディションごとの App ID は 1 以上の整数で入力してください");
        if (!bool(st.integration)) out.push("Steam のゲーム内連携の設定が正しくありません");
        if (!bool(st.workshop)) out.push("Steam ワークショップの設定が正しくありません");
        if (st.depots !== undefined && !(isObj(st.depots) && Object.entries(st.depots).every(([k, v]) => ["windows", "mac", "linux"].includes(k) && int(v, 1)))) out.push("Steam のデポは windows、mac、linux ごとに 1 以上のデポ ID を入力してください");
        const input = st.input;
        if (input !== undefined && !(isObj(input) && str(input.actionSet) && isObj(input.actions) && Object.values(input.actions).every((v) => typeof v === "string" && STEAM_INPUT_TARGETS.includes(v))))
          out.push(`Steam Input のアクションには有効なゲーム操作（${STEAM_INPUT_TARGETS.join("、")}）を指定してください`);
      }
    }
  }
  return out;
}

// ---- おまけ設定（extra） ----

/** おまけ設定（`liminalia.json` の `extra`）を更新する（空ならキーごと削除、`baseHash` の競合検出は `setSettings` と同様）。 */
export function setExtra(ws: StudioWorkspace, extra: unknown, baseHash?: string): PartWrite<unknown> {
  if (extra !== undefined && (!extra || typeof extra !== "object" || Array.isArray(extra))) throw new StudioError(400, "extra はオブジェクトで送ってください");
  return updateConfigPart(ws, (raw) => raw.extra ?? {}, baseHash, (raw) => {
    // 配列項目は非空のもののみ残し、CG 自動登録フラグ（`cgAuto`）はそのまま保持、ランタイム自動生成項目（`auto`）は保存しない
    const kept = Object.entries((extra ?? {}) as Record<string, unknown>).flatMap(([k, v]): [string, unknown][] => {
      if (k === "cgAuto") return v && typeof v === "object" ? [[k, v]] : [];
      if (k === "flowchart") return v === true || (v && typeof v === "object") ? [[k, v]] : [];
      const items = Array.isArray(v) && k === "cg" ? v.filter((c) => !(c as { auto?: unknown } | null)?.auto) : v;
      return Array.isArray(items) && items.length > 0 ? [[k, items]] : [];
    });
    if (kept.length === 0) delete raw.extra;
    else raw.extra = Object.fromEntries(kept);
  });
}

// ---- 多言語翻訳（i18n） ----

/** 各言語の翻訳進捗ステータスを返す。`languages` は `liminalia.json` の `languages`（先頭が原文言語）。 */
export function translationStatus(ws: StudioWorkspace): TranslationStatus {
  const languages = ws.readConfig().languages ?? [];
  const scripts = scriptMap(ws);
  const status: TranslationStatus["status"] = {};
  for (const language of languages.slice(1)) {
    const r = updateTranslation(readTranslationFile(ws, language), language, scripts, ws.castFile.speakers, translationSources(ws, language));
    // システム UI 文言（日本語・英語以外の言語のみ対象）の翻訳数はシナリオ本文の翻訳数と分けて集計する
    status[language] = { total: r.total, translated: r.translated, exists: existsSync(translationPath(ws, language)), ...(r.ui ? { ui: { total: r.ui.total, translated: r.ui.translated } } : {}) };
  }
  return { languages, status, hash: configListHash(ws, "languages") };
}

/**
 * システム画面の標準 UI 文言と英語原文テーブル（`@liminalia/web` の `ui-strings.ts` の `uiStringTable`）。
 * Studio サーバーはクライアント描画層を直接 import しないため、サーバー起動元（`web/vite.config.ts`・スマホ版 Service Worker・`lim mcp`）から注入する（未注入時は新規列挙せず既存訳のみ維持）。
 */
let uiStrings: readonly UiSourceText[] | undefined;

export function setUiStringTable(table: readonly UiSourceText[]): void {
  uiStrings = table;
}

/**
 * 翻訳対象テキストの収集元を構築する（コマンド仕様・`liminalia.json` の設定文言・`data/*.json` の翻訳対象フィールド・`setUiStringTable` で注入されたシステム UI 文言。`lim i18n` と同一基準）。
 * パック独自の翻訳ファイルがない場合は本体側の翻訳がパック内シナリオにも適用されるため対象に含め（`alsoShown`）、翻訳付きパックのみで使われる既存キーも削除せず保持する（`alsoUsedBy`）。
 */
function translationSources(ws: StudioWorkspace, language: string): TranslationSources {
  const scope = packTranslationScope(parsePacks(listPackSources(ws.project.root), ws.castFile.speakers), language);
  return { registry: ws.commands, project: ws.readConfig(), data: ws.dataTexts(), ...(uiStrings ? { ui: uiStrings } : {}), ...(scope.alsoShown.length > 0 ? { alsoShown: scope.alsoShown } : {}), ...(scope.alsoUsedBy.length > 0 ? { alsoUsedBy: scope.alsoUsedBy } : {}) };
}

/** 翻訳エクスポート（CSV / XLIFF）に付与する各キーの出現箇所と前後行コンテキストを構築する。 */
export function translationContext(ws: StudioWorkspace): ExchangeContext {
  return exchangeContext(scriptMap(ws), ws.commands);
}

/** `liminalia.json` 内の配列セクション（`languages`・`plugins`）の競合検出用ハッシュを返す。 */
export function configListHash(ws: StudioWorkspace, key: "languages" | "plugins"): string {
  const raw = JSON.parse(readFileSync(join(ws.project.root, "liminalia.json"), "utf8")) as Record<string, unknown>;
  return configPartHash(raw[key] ?? []);
}

/**
 * 指定言語の翻訳ビュー（現在のシナリオに同期し、新規行を空訳で補完・未使用訳を引き継ぎまたは保持したもの）を返す（保存は `writeTranslation`）。
 * `where` は翻訳キーからシナリオ上の出現位置へのマップ。
 */
export function readTranslation(ws: StudioWorkspace, language: string): TranslationView {
  checkLanguage(language);
  const scripts = scriptMap(ws);
  const existing = readTranslationFile(ws, language);
  const r = updateTranslation(existing, language, scripts, ws.castFile.speakers, translationSources(ws, language));
  const where: TranslationView["where"] = {};
  for (const [file, script] of scripts) for (const t of collectTranslatable(script, ws.commands)) where[t.key] ??= { file, line: t.line };
  const path = translationPath(ws, language);
  const hash = existsSync(path) ? hashText(readFileSync(path, "utf8")) : null;
  return { file: r.file, where, outdated: JSON.stringify(r.file) !== JSON.stringify(existing), hash };
}

/**
 * 指定言語の翻訳ファイル（`paths.lang/<言語>.json`）を保存する（変更前の内容は `.liminalia/history/@lang/<言語>/` に保存）。
 * `baseHash`（読み取り時の `TranslationView.hash`、新規時は null）指定時に外部変更と競合していれば書き込まず現在値を返す。
 */
export function writeTranslation(ws: StudioWorkspace, language: string, file: TranslationFile, baseHash?: string | null): PartWrite<TranslationView> {
  checkLanguage(language);
  if (!file || typeof file !== "object" || (file.lines !== undefined && typeof file.lines !== "object")) throw new StudioError(400, "翻訳ファイルの形式ではありません");
  const path = translationPath(ws, language);
  const current = existsSync(path) ? readFileSync(path, "utf8") : null;
  const currentHash = current === null ? null : hashText(current);
  if (baseHash !== undefined && baseHash !== currentHash) {
    const view = readTranslation(ws, language);
    return { ok: false, current: { value: view, hash: view.hash } };
  }
  const text = `${JSON.stringify({ ...file, language }, null, 2)}\n`;
  if (text !== current) {
    if (current !== null) keepVersion(join(ws.project.root, HISTORY_DIR, "@lang", language), ".json", current);
    writeAtomic(path, text);
  }
  return { ok: true, hash: hashText(text) };
}

/**
 * 対応言語リスト（`liminalia.json` の `languages`、先頭が原文言語）を更新する（変更前は履歴に保存）。
 * `baseHash`（読み取り時の `TranslationStatus.hash`）指定時に外部変更と競合していれば書き込まず現在の配列を返す。
 */
export function setLanguages(ws: StudioWorkspace, languages: string[], baseHash?: string): PartWrite<string[]> {
  for (const l of languages) checkLanguage(l);
  if (new Set(languages).size !== languages.length) throw new StudioError(400, "同じ言語が重複しています");
  return updateConfigPart(ws, (raw) => (raw.languages ?? []) as string[], baseHash, (raw) => {
    // 原文言語が英語のみのプロジェクト等ではシステム画面を英語にするため 1 要素でも保持し、空配列またはデフォルトと同じ `["ja"]` のみの場合はキーを削除する
    if (languages.length === 0 || (languages.length === 1 && languages[0] === "ja")) delete raw.languages;
    else raw.languages = languages;
  });
}

function checkLanguage(language: string): void {
  if (!/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(language)) throw new StudioError(400, `言語コードとして使えません: ${language}（"en"、"zh-Hans" など）`);
}

/**
 * リネーム追従用の翻訳ファイルまたは `voice-lock.json` を読み込む。破損等で読み取れない場合は例外を投げて呼び出し側のロールバックを発動させる
 * （スキップして続行するとそのファイルだけ旧キーのまま取り残され、翻訳やボイス紐付けが暗黙に外れてしまうため）。
 */
function readForRename<T>(path: string, shown: string): T {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch (e) {
    throw new StudioError(400, `${shown} を読めないので、名前の変更に合わせて書き換えられません。${shown} を直してから、もう一度変更してください（${e instanceof Error ? e.message : String(e)}）`);
  }
}

/** シナリオファイル改名時に全翻訳ファイル内のキー（`"ファイル:…"`）のファイル名部分を書き換える（既存の訳文を維持）。 */
function renameTranslationKeys(ws: StudioWorkspace, from: string, to: string, remember: Remember): void {
  const dir = ws.project.paths.lang;
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    const path = join(dir, f);
    const file = readForRename<TranslationFile>(path, `lang/${f}`);
    const next = renameTranslationFileKeys(file, from, to);
    if (JSON.stringify(next) !== JSON.stringify(file)) writeTextUndoable(path, `${JSON.stringify(next, null, 2)}\n`, `lang/${f}`, remember);
  }
}

/** シナリオファイル改名時に `voice-lock.json` 内のキー（`"ファイル:v…"`）のファイル名部分を書き換える（固定番号を維持）。 */
function renameVoiceLockFile(ws: StudioWorkspace, from: string, to: string, remember: Remember): void {
  const path = ws.project.paths.voiceLock;
  if (!existsSync(path)) return;
  const lock = readForRename<VoiceLock>(path, "voice-lock.json");
  const next = renameVoiceLockFileKeys(lock, from, to);
  if (JSON.stringify(next) !== JSON.stringify(lock)) writeTextUndoable(path, `${JSON.stringify(next, null, 2)}\n`, "voice-lock.json", remember);
}

function translationPath(ws: StudioWorkspace, language: string): string {
  return join(ws.project.paths.lang, `${language}.json`);
}

function readTranslationFile(ws: StudioWorkspace, language: string): TranslationFile | null {
  const path = translationPath(ws, language);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as TranslationFile;
  } catch {
    throw new StudioError(400, `${language}.json を JSON として読み込めません`);
  }
}

function scriptMap(ws: StudioWorkspace): Map<string, Script> {
  return new Map(ws.files().map((f) => [f, ws.script(f).script] as const));
}

// ---- ゲーム UI 設定・テーマ・CSS ----

/** ゲームの外観・操作設定（`liminalia.json` の `ui`）を更新する（空なら削除、スキーマ不正は拒否、`baseHash` は `setSettings` と同様）。 */
export function setUi(ws: StudioWorkspace, ui: unknown, baseHash?: string): PartWrite<UiConfig> {
  const problems = checkUi(ui);
  if (problems.length > 0) throw new StudioError(400, problems.map((p) => p.message).join("\n"));
  return updateConfigPart(ws, (raw) => (raw.ui ?? {}) as UiConfig, baseHash, (raw) => {
    if (!ui || Object.keys(ui as object).length === 0) delete raw.ui;
    else raw.ui = ui;
  });
}

/**
 * 画面パーツ欄・CSS 欄が編集対象とするプロジェクト CSS ファイル（`ui.css` の先頭要素、未設定時は `ui/screens.css`）とその内容を返す。
 * `assets` はプロジェクトルートからの素材フォルダ相対パス（外部配置時は省略）で、未保存 CSS のライブプレビュー時に `url()` を `/assets/` へ解決するために使う。
 */
export function readUiCss(ws: StudioWorkspace): { file: string; text: string; assets?: string } {
  const file = uiCssFiles(ws.readUi())[0] ?? UI_CSS_DEFAULT;
  const path = join(ws.project.root, ...file.split("/"));
  const assets = relative(ws.project.root, ws.project.paths.assets).split(sep).join("/");
  const inside = assets !== "" && !assets.startsWith("..") && !/^[a-z]:|^\//i.test(assets);
  return { file, text: existsSync(path) && statSync(path).isFile() ? readFileSync(path, "utf8") : "", ...(inside ? { assets } : {}) };
}

/** プロジェクト CSS ファイルを書き込み、未登録なら `ui.css` に追加する Undo ステップ列を構築する（内容不変かつ登録済みなら空配列）。 */
function writeUiCssSteps(ws: StudioWorkspace, file: string, before: string, text: string): Step[] {
  const path = join(ws.project.root, ...file.split("/"));
  const existed = existsSync(path);
  const steps: Step[] = [];
  if (text !== before || !existed) {
    if (existed) {
      steps.push(textStep(file, path, before, text));
      writeAtomic(path, text);
    } else steps.push(...putFile(ws.journals, file, path, text, ws.project.root));
  }
  // `ui.css` に未登録であれば既存の設定項目と並び順を保ったまま追加する
  if (!uiCssFiles(ws.readUi()).includes(file)) {
    const configBefore = readFileSync(join(ws.project.root, "liminalia.json"), "utf8");
    updateConfig(ws, (raw) => {
      const ui = (raw.ui && typeof raw.ui === "object" ? raw.ui : {}) as Record<string, unknown>;
      raw.ui = { ...ui, css: [...(Array.isArray(ui.css) ? ui.css : []), file] };
    });
    steps.push(configStep(ws, configBefore));
  }
  return steps;
}

/**
 * ゲーム画面タブの CSS エディタからプロジェクト CSS ファイル全体を保存する。`before`（読み取り時の内容）または `file`（対象ファイルパス）が
 * 現在の状態と一致しない場合（`ui.css` の先頭ファイルが切り替わった場合を含む）は書き込まず現在値を返す（`ok: false`）。
 * CSS ファイルと `liminalia.json` 更新をまとめた ⌘Z 用 Undo ID も返す。
 */
export function writeUiCss(ws: StudioWorkspace, text: unknown, before: unknown, file?: unknown): { ok: true; file: string; text: string; undo?: string } | { ok: false; file: string; text: string } {
  if (typeof text !== "string" || typeof before !== "string") throw new StudioError(400, "text と before（読んだときの中身）を送ってください");
  const current = readUiCss(ws);
  if (current.text !== before || (typeof file === "string" && file !== current.file)) return { ok: false, file: current.file, text: current.text };
  const undo = ws.journals.add(writeUiCssSteps(ws, current.file, current.text, text));
  return { ok: true, file: current.file, text, ...(undo ? { undo } : {}) };
}

/**
 * 画面パーツ欄からプロジェクト CSS の個別ルール（`セレクタ { プロパティ: 値; }`）を更新・削除する（`@liminalia/lang` の `setCssRules`）。
 * 書き込み先は `ui.css` の先頭ファイル（未設定時は `ui/screens.css` を新規作成して `ui.css` に追加）とし、⌘Z 用 Undo ID も返す。
 */
export function setUiCssRules(ws: StudioWorkspace, edits: unknown): { file: string; text: string; undo?: string } {
  if (!Array.isArray(edits) || edits.length === 0) throw new StudioError(400, "edits（selector、property、value の並び）を送ってください");
  const list: CssRuleEdit[] = [];
  for (const e of edits as unknown[]) {
    const o = e as Partial<CssRuleEdit> | null;
    const ok = !!o && typeof o.selector === "string" && o.selector.trim() !== "" && !/[{}]/.test(o.selector) && typeof o.property === "string" && /^-?[a-z][a-z0-9-]*$/.test(o.property) && (o.value === undefined || o.value === null || (typeof o.value === "string" && !/[{};]/.test(o.value)));
    if (!ok) throw new StudioError(400, "値に { } や ; は使えません");
    list.push({ selector: o.selector!, property: o.property!, value: typeof o.value === "string" && o.value.trim() !== "" ? o.value : undefined });
  }
  const { file, text: before } = readUiCss(ws);
  const text = setCssRules(before, list);
  const undo = ws.journals.add(writeUiCssSteps(ws, file, before, text));
  return { file, text, ...(undo ? { undo } : {}) };
}

/** UI テーマを適用する（テーマ素材をプロジェクトへコピーし、適用後の `ui` 設定を保存して返す）。 */
export function applyTheme(ws: StudioWorkspace, id: string): UiConfig {
  return applyThemeUndoable(ws, id).ui;
}

/**
 * UI テーマを適用し、⌘Z 用の Undo ID も返す。コピーした新テーマ素材・`liminalia.json` の `ui` 更新・ゴミ箱へ移動した旧テーマ素材・
 * 空ディレクトリの整理を単一エントリに記録するため、Undo で素材と設定の双方が適用前の状態へ完全に戻る。
 */
export function applyThemeUndoable(ws: StudioWorkspace, id: string): { ui: UiConfig; undo?: string } {
  const themes = listUiThemes(ws.project.root);
  const theme = themes.find((t) => t.id === id);
  if (!theme) throw new StudioError(404, `テーマがありません: ${id}`);
  if (!themeFitsScreen(theme, ws.project.screen)) throw new StudioError(400, `テーマ「${theme.name}」は縦長のプロジェクト専用です（このプロジェクトの画面は ${ws.project.screen.width}×${ws.project.screen.height}）`);
  const steps: Step[] = [];
  copyThemeAssets(ws, theme, steps);
  const ui = applyUiTheme(ws.readUi() ?? {}, theme, themes);
  const configPath = join(ws.project.root, "liminalia.json");
  const configBefore = readFileSync(configPath, "utf8");
  setUi(ws, ui);
  steps.push(configStep(ws, configBefore));
  ws.forgetAssets();
  // プリセットテーマがコピーした未変更素材のうち、他から一切参照されていないものだけをゴミ箱へ整理する。
  // ユーザーが編集した素材、カスタムテーマの素材、シナリオや別テーマから参照されている素材は残す。
  try {
    const root = join(ws.project.paths.assets, "images", "themes");
    const usage = assetUsage(ws);
    const sourceLines = new Map<string, string[]>();
    const unused: { kind: string; path: string }[] = [];
    for (const old of UI_THEMES) {
      if (old.id === theme.id) continue;
      const folder = join(root, old.id);
      if (!existsSync(folder) || !lstatSync(folder).isDirectory()) continue;
      for (const [name, content] of Object.entries(old.assets ?? {})) {
        const path = `themes/${old.id}/${name}`;
        const file = join(folder, name);
        const used = (usage[`images/${path}`] ?? []).some((use) => {
          if (use.in !== "text") return true;
          // 素材一覧用の緩いテキスト検索は `@choice` や JSON の `"frame":` 等にもヒットするため、
          // ここでは実パスまたはファイル名自体が値として記述されている箇所のみを使用中とみなす
          const key = `${use.scenario ? "scenario" : "file"}:${use.where}`;
          let lines = sourceLines.get(key);
          if (!lines) {
            try { lines = (use.scenario ? ws.script(use.where).text : readFileSync(join(ws.project.root, use.where), "utf8")).split("\n"); }
            // 読み取れないファイルからの参照は安全側に倒して使用中とみなす（削除しない）
            catch { return true; }
            sourceLines.set(key, lines);
          }
          const line = lines[use.line - 1] ?? "";
          if (line.includes(path)) return true;
          const stem = name.replace(/\.[^.]+$/, "");
          return [...line.matchAll(/(["'])(.*?)\1(?!\s*:)/g)].some((m) => m[2] === name || m[2] === stem);
        });
        if (!used && existsSync(file) && lstatSync(file).isFile() && readFileSync(file, "utf8") === content) unused.push({ kind: "images", path });
      }
    }
    if (unused.length) steps.push(trashAssetsStep(ws, unused));
    for (const old of UI_THEMES) {
      if (old.id === theme.id) continue;
      const removed = removeEmptyDir(`images/themes/${old.id}`, join(root, old.id));
      if (removed) steps.push(removed);
    }
    const removedRoot = removeEmptyDir("images/themes", root);
    if (removedRoot) steps.push(removedRoot);
  } catch (e) {
    // テーマ設定自体は適用済みのため、旧素材のクリーンアップ失敗で適用全体をエラーにはしない
    console.warn("使っていないテーマ素材を整理できませんでした", e);
  }
  const undo = ws.journals.add(steps, () => ws.forgetAssets());
  return { ui, ...(undo ? { undo } : {}) };
}

/** `assets/images/` 配下のテーマ素材格納サブディレクトリ名（`@liminalia/project` の `copyUiThemeAssets` と同一）。 */
const themeAssetDir = (id: string) => `themes/${id}`;

/** テーマ付属の画像素材を `assets/images/themes/<テーマID>` へコピーし（`copyUiThemeAssets` と同仕様）、⌘Z 用の Undo ステップを追加する。 */
function copyThemeAssets(ws: StudioWorkspace, theme: UiThemePreset, steps: Step[]): void {
  const top = join(ws.project.paths.assets, "images");
  const to = join(top, themeAssetDir(theme.id));
  const puts: { name: string; dest: string; data: () => string | Uint8Array }[] = Object.entries(theme.assets ?? {}).map(([name, content]) => ({ name, dest: join(to, name), data: () => content }));
  const from = join(ws.project.root, "themes", theme.id, "assets");
  if (theme.local && existsSync(from)) {
    // カスタムテーマの素材はプロジェクト内の実ファイルのみをコピーする（シンボリックリンク経由での外部ファイル混入を防ぐ）
    if (!containedPath(ws.project.root, from)) throw new StudioError(409, `テーマの素材がフォルダの外を指すリンクを通るので写せません: themes/${theme.id}/assets`);
    for (const f of realFilesUnder(from)) puts.push({ name: f, dest: join(to, ...f.split("/")), data: () => readFileSync(join(from, ...f.split("/"))) });
  }
  // コピー先がシンボリックリンク経由で素材ディレクトリ外へ出ないか書き込み前に一括検証する
  const limit = outerLimit(ws.project.root, ws.project.paths.assets);
  const outside = puts.filter((p) => !containedPath(limit, p.dest));
  if (outside.length > 0) throw new StudioError(409, `テーマの素材がフォルダの外を指すリンクを通るので写せません: ${outside.map((p) => `images/${themeAssetDir(theme.id)}/${p.name}`).join("、")}`);
  for (const p of puts) steps.push(...putFile(ws.journals, `images/${themeAssetDir(theme.id)}/${p.name}`, p.dest, p.data(), top));
}

// ---- 設定パートファイル直接編集・履歴復元（"@config" = liminalia.json、"@lang/<言語>" = 翻訳ファイル） ----

/** 設定パート識別子から実ファイルパスと変更履歴ディレクトリパスを解決する。 */
function partFile(ws: StudioWorkspace, part: string): { path: string; history: string; lang: string | null } {
  if (part === "@config") return { path: join(ws.project.root, "liminalia.json"), history: join(ws.project.root, HISTORY_DIR, "@config"), lang: null };
  if (typeof part === "string" && part.startsWith("@lang/")) {
    const language = part.slice("@lang/".length);
    checkLanguage(language);
    return { path: translationPath(ws, language), history: join(ws.project.root, HISTORY_DIR, "@lang", language), lang: language };
  }
  throw new StudioError(400, `設定のファイルとして扱えません: ${String(part)}（"@config"、"@lang/en" など）`);
}

/** 設定パートファイルの現在テキストを読み取る（未作成の翻訳ファイルは空文字列）。 */
export function readPartFile(ws: StudioWorkspace, part: PartFileName): FileText {
  const { path } = partFile(ws, part);
  const text = existsSync(path) ? readFileSync(path, "utf8") : "";
  return { file: part, text, hash: hashText(text) };
}

/** サーバー再起動が必要なトップレベル設定キー一覧（基本設定および `plugins`。ビルド・チェック・整形設定は都度読み込まれるため除外）。 */
const RESTART_KEYS = [...SETTINGS_KEYS.filter((k) => k !== "build" && k !== "check" && k !== "fmt"), "plugins"] as const;

/**
 * 設定パートファイルを指定テキストで書き換える（Undo・変更履歴からの復元用）。`baseHash` が現在値のハッシュと異なる場合は書き込まず現在値を返す。
 * 変更前の内容は履歴に保存し、`liminalia.json` は JSON オブジェクト検証後にワークスペースの変数定義を再読み込みする。
 * 翻訳ファイルに空文字列が渡された場合はファイルを削除する（新規作成前の未存在状態への Undo 用）。
 */
export function writePartFile(ws: StudioWorkspace, part: PartFileName, text: string, baseHash: string): PartFileWrite {
  if (typeof text !== "string") throw new StudioError(400, "text を文字で送ってください");
  const { path, history, lang } = partFile(ws, part);
  const current = existsSync(path) ? readFileSync(path, "utf8") : null;
  if (hashText(current ?? "") !== baseHash) return { ok: false, current: { file: part, text: current ?? "", hash: hashText(current ?? "") } };
  if (lang === null) {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (e) {
      throw new StudioError(400, `liminalia.json として読めません: ${(e as Error).message}`);
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new StudioError(400, "liminalia.json は { ... } の形式で書いてください");
    writeConfigText(ws, text);
    ws.variablesChanged();
    return { ok: true, hash: hashText(text), restart: restartNeeded(ws, raw as Record<string, unknown>) };
  }
  if (text !== "") {
    try {
      JSON.parse(text);
    } catch (e) {
      throw new StudioError(400, `翻訳ファイルとして読めません: ${(e as Error).message}`);
    }
  }
  if (text !== (current ?? "")) {
    if (current !== null) keepVersion(history, ".json", current);
    if (text === "") rmSync(path, { force: true });
    else writeAtomic(path, text);
  }
  return { ok: true, hash: hashText(text), restart: false };
}

/** 設定パートファイルの変更履歴一覧を新しい順で返す。 */
export function partHistory(ws: StudioWorkspace, part: PartFileName): HistoryEntry[] {
  return listVersions(partFile(ws, part).history, ".json").map((v) => ({ id: v.id, time: new Date(v.time).toISOString(), bytes: v.bytes }));
}

/** 設定パートファイルの指定履歴バージョンの内容を返す（`id === "current"` なら現在値）。 */
export function partHistoryItem(ws: StudioWorkspace, part: PartFileName, id: string): FileText {
  if (id === "current") return readPartFile(ws, part);
  if (!/^[0-9]{8}-[0-9]{6}-[0-9]{3}(-[0-9]+)?$/.test(id)) throw new StudioError(400, `変更履歴の ID として使えません: ${id}`);
  const path = join(partFile(ws, part).history, `${id}.json`);
  if (!containedPath(ws.project.root, path) || !lstatSync(path, { throwIfNoEntry: false })?.isFile()) throw new StudioError(404, `${part} の変更履歴 ${id} はありません`);
  const text = readFileSync(path, "utf8");
  return { file: part, text, hash: hashText(text) };
}

// ---- キャラクター・キャスト管理 ----

/** キャスト ID・話者名のシナリオ内使用箇所と、立ち絵差分ごとの使用回数を集計する。 */
export function castUsage(ws: StudioWorkspace): CastUsage {
  const cast: CastUsage["cast"] = {};
  const speakers: CastUsage["speakers"] = {};
  const variants: NonNullable<CastUsage["variants"]> = {};
  const variantUses: NonNullable<CastUsage["variantUses"]> = {};
  const entries = ws.castFile.cast as Cast;
  const files = [...ws.files()].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  for (const file of files) {
    visit(ws.script(file).script.body, (s, body, index) => {
      if (s.kind === "say") speakers[s.speaker] = (speakers[s.speaker] ?? 0) + 1;
      if (s.kind !== "command") return;
      const args = castArgs(ws, s);
      for (const a of args) (cast[a.who] ??= []).push({ file, line: s.line });
      const who = args[0]?.who;
      const entry = who === undefined ? undefined : entries[who];
      const shown = entry ? variantArg(ws, s) : null;
      if (!entry || !shown) return;
      const named = shown.appearance && entry.appearances[shown.appearance] ? shown.appearance : null;
      const appearance = named ?? (entry.appearances[appearanceKey(entry)]?.variants[shown.variant] ? appearanceKey(entry) : Object.keys(entry.appearances).find((k) => entry.appearances[k]!.variants[shown.variant]));
      if (appearance === undefined || !entry.appearances[appearance]?.variants[shown.variant]) return;
      const table = ((variants[who!] ??= {})[appearance] ??= {});
      table[shown.variant] = (table[shown.variant] ?? 0) + 1;
      const useTable = ((variantUses[who!] ??= {})[appearance] ??= {});
      const preview = followingPreview(ws, body, index, who!);
      (useTable[shown.variant] ??= []).push({ file, line: s.line, ...(preview ? { preview } : {}) });
    });
  }
  return { cast, speakers, variants, variantUses };
}

/** 立ち絵差分変更コマンドの直後に続く台詞または地の文を 1 行抜粋する（ラベル・場面転換・同一キャラの次の `@chara` で打ち切る）。 */
function followingPreview(ws: StudioWorkspace, body: Statement[], index: number, who: string): string | undefined {
  for (let i = index + 1; i < body.length; i++) {
    const next = body[i]!;
    if (next.kind === "say") {
      const text = plainText(next.content).replace(/\s+/g, " ").trim();
      return text ? `${next.speaker}「${text}」` : undefined;
    }
    if (next.kind === "prose") {
      const text = plainText(next.content).replace(/\s+/g, " ").trim();
      return text || undefined;
    }
    if (next.kind === "label") return undefined;
    if (next.kind === "command") {
      if (next.name === "scene-change" || next.name === "jump" || next.name === "call" || next.name === "return") return undefined;
      if (next.name === "chara" && castArgs(ws, next)[0]?.who === who) return undefined;
    }
  }
  return undefined;
}

/** コマンド文にリテラル指定された立ち絵差分名と立ち絵セット名を抽出する（差分型引数がなければ null）。 */
function variantArg(ws: StudioWorkspace, s: Extract<Statement, { kind: "command" }>): { variant: string; appearance: string | null } | null {
  const spec = ws.commands.get(s.name);
  if (!spec) return null;
  let variant: string | null = null;
  let appearance: string | null = null;
  let pos = 0;
  for (const a of normalizeBooleanArgs(spec, s.args)) {
    const key = a.key ?? spec.positional[pos++];
    const kind = key ? spec.params[key]?.type.kind : undefined;
    if (a.value.kind !== "string") continue;
    if (kind === "variant") variant ??= a.value.value;
    if (kind === "appearance") appearance ??= a.value.value;
  }
  return variant === null ? null : { variant, appearance };
}

// ---- cast.json のバックアップ履歴（.liminalia/backups/cast-<日時>.json、立ち絵調整サーバーと共通） ----

/** `cast.json` のバックアップ履歴一覧を新しい順で返す。 */
export function castBackups(ws: StudioWorkspace): HistoryEntry[] {
  // バックアップディレクトリがシンボリックリンクなら空とみなし、シンボリックリンクの履歴ファイルも除外する
  const dir = storeDir(ws.project.root, BACKUP_DIR);
  if (dir === null || !existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => e.name)
    .filter((f) => /^cast-\d{8}-\d{6}-\d{3}\.json$/.test(f))
    .sort()
    .reverse()
    .map((f) => ({ id: f.slice(5, -5), time: stampTime(f.slice(5, -5)), bytes: statSync(join(dir, f)).size }));
}

/** 指定した `cast.json` バックアップの内容を返す（`id === "current"` なら現在の `cast.json`）。 */
export function castBackup(ws: StudioWorkspace, id: string): FileText {
  const backups = storeDir(ws.project.root, BACKUP_DIR);
  const path = id === "current" ? ws.project.paths.cast : /^\d{8}-\d{6}-\d{3}$/.test(id) && backups !== null ? join(backups, `cast-${id}.json`) : null;
  if (!path || !existsSync(path) || (id !== "current" && !lstatSync(path).isFile())) throw new StudioError(404, `cast.json の変更履歴 ${id} がありません`);
  const text = readFileSync(path, "utf8");
  return { file: "cast.json", text, hash: hashText(text) };
}

/** ローカル時刻スタンプ（`20260101-093000-123` 形式）を ISO 8601 文字列に変換する。 */
function stampTime(id: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-(\d{3})$/.exec(id)!;
  const [y, mo, d, hh, mi, ss, ms] = m.slice(1).map(Number) as [number, number, number, number, number, number, number];
  return new Date(y, mo - 1, d, hh, mi, ss, ms).toISOString();
}

/**
 * キャスト ID または話者名を一括リネームする。シナリオ内の参照（キャスト型引数・台詞行頭の話者名）と `cast.json` を更新し、以下の関連箇所も追従させる:
 * - キャスト ID 変更時: 顔切り抜き設定（`.liminalia/studio.json` の `faces`）・キャラクターメモ（`castNotes`）・システムボイス担当（`ui.systemVoice` の `character`）
 * - 話者名変更時: 翻訳ファイルの話者名マップ（`lang/<言語>.json` の `speakers` およびコンテキスト `speaker`）・`voice-lock.json`（話者＋原文ハッシュから成るキーの付け替え）
 * 途中で書き込みに失敗した場合は変更済み箇所をすべてロールバックする。
 */
export function renameCast(ws: StudioWorkspace, req: CastRenameRequest): CastRenameResult {
  const { from, to } = req;
  if (castNameProblem(to)) throw new StudioError(400, `名前として使えません: ${to}`);
  if (from === to) return { files: [], lines: 0 };
  const current = ws.castFile;
  if (req.kind === "cast") {
    if (!(from in current.cast)) throw new StudioError(404, `キャラクター ${from} がありません`);
    if (to in current.cast) throw new StudioError(409, `キャラクター ${to} はすでにあります`);
  }
  // キャスト ID と同時に表示名も変更する場合（`speakerToo`）は、片方だけ適用されて失敗しないよう事前に両方のバリデーションを行う
  if (req.kind === "speaker" || req.speakerToo) {
    const known = current.speakers.includes(from) || Object.values(current.cast as Cast).some((c) => c.speaker === from);
    if (!known) throw new StudioError(404, `話者 ${from} がありません`);
    if (current.speakers.includes(to)) throw new StudioError(409, `話者 ${to} はすでにあります`);
  }
  refuseNotUtf8(ws);

  let undo: string | null = null;
  const out = withRollback(RENAME_FAILED, (remember) => {
    const first = renameCastIn(ws, req.kind, from, to, remember);
    if (req.kind !== "cast" || !req.speakerToo) return first;
    // 表示名も同じ名前へ一括更新する（単一操作として ⌘Z でまとめて戻せる）
    const second = renameCastIn(ws, "speaker", from, to, remember);
    return {
      files: [...new Set([...first.files, ...second.files])],
      lines: first.lines + second.lines,
      ...(first.data || second.data ? { data: [...new Set([...(first.data ?? []), ...(second.data ?? [])])] } : {}),
      ...(first.tests || second.tests ? { tests: second.tests ?? first.tests! } : {}),
    };
  }, (steps) => (undo = steps ? ws.journals.add(steps) : null));
  return undo ? { ...out, undo } : out;
}

/** キャスト ID または話者名のリネーム実処理（`renameCast` の内部実装、変更箇所は `remember` に記録）。 */
function renameCastIn(ws: StudioWorkspace, kind: "cast" | "speaker", from: string, to: string, remember: Remember): CastRenameResult {
  const before = scriptMap(ws);
  const specOf = specLookup(ws, before.values());
  const req = { kind, from, to };
  const files: string[] = [];
  let count = 0;
  for (const file of ws.files()) {
    const { text, hash, script } = ws.script(file);
    const r = req.kind === "cast" ? rewriteCastInScript(text, script, specOf, from, to) : rewriteSpeakerInScript(text, script, from, to);
    if (r.changed.length === 0) continue;
    writeScriptUndoable(ws, file, r.text, hash, text, remember);
    files.push(file);
    count += r.changed.length;
  }

  updateCastUndoable(
    ws,
    (c, file) => {
      renameInCast(c, file, req.kind, from, to);
      return true;
    },
    true,
    remember,
  );

  if (req.kind === "cast") {
    // 本文中の `{@chara …}` が書き換わった行は原文ハッシュが変わるため翻訳キーと voice-lock キーを更新する
    followLineKeys(ws, before, (t) => t, remember);
    updateStudioStateUndoable(ws, (st) => renameStateCast(st, from, to), remember);
    updateConfigUndoable(ws, (raw) => (rewriteConfigCast(raw, from, to) ? undefined : false), remember);
  } else {
    renameTranslationSpeaker(ws, from, to, remember);
    // 台詞のロックキーは話者名と原文から生成されるため、`voice-lock.json` のキーと記録話者名を付け替える
    moveVoiceLockKeys(ws, before, scriptMap(ws), remember);
    const path = ws.project.paths.voiceLock;
    if (existsSync(path)) {
      let lock: VoiceLock | null = null;
      try {
        lock = JSON.parse(readFileSync(path, "utf8")) as VoiceLock;
      } catch (e) {
        if (!(e instanceof SyntaxError)) throw e;
      }
      if (lock) writeTextUndoable(path, `${JSON.stringify(renameVoiceLockSpeaker(lock, from, to), null, 2)}\n`, "voice-lock.json", remember);
    }
  }
  const data = req.kind === "cast" ? renameInDeclaredData(ws, { kind: "cast", from, to }, remember) : [];
  // 話者名変更時はシナリオテストの `expect text` 内の話者指定も更新する（キャラクター ID はテスト期待値には現れない）
  const tests = req.kind === "speaker" ? renameInTests(ws, { kind: "speaker", from, to }, remember) : undefined;
  return { files, lines: count, ...(data.length > 0 ? { data } : {}), ...(tests ? { tests } : {}) };
}

/** 翻訳ファイル内の話者名テーブル（`speakers`）のキーと各項目の参照話者名（`speaker`）を更新する。 */
function renameTranslationSpeaker(ws: StudioWorkspace, from: string, to: string, remember: Remember): void {
  const dir = ws.project.paths.lang;
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    const path = join(dir, f);
    const file = readForRename<TranslationFile>(path, `lang/${f}`);
    const next = renameTranslationSpeakerIn(file, from, to);
    if (JSON.stringify(next) !== JSON.stringify(file)) writeTextUndoable(path, `${JSON.stringify(next, null, 2)}\n`, `lang/${f}`, remember);
  }
}

/**
 * 行数を変えないシナリオ書き換えの後に、本文が変化した行の翻訳キーおよび `voice-lock.json` キーを同じ行の新しいキーへ付け替える。
 * `rewrite` は訳文テキスト内のインライン参照も同様に書き換える変換関数。
 */
function followLineKeys(ws: StudioWorkspace, before: ReadonlyMap<string, Script>, rewrite: (text: string) => string, remember: Remember): void {
  const after = scriptMap(ws);
  const moves = translationMoves(before, after);
  const dir = ws.project.paths.lang;
  if (moves.size > 0 && existsSync(dir)) {
    for (const f of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
      const path = join(dir, f);
      const file = readForRename<TranslationFile>(path, `lang/${f}`);
      const next = moveTranslationEntries(file, moves, rewrite);
      if (next) writeTextUndoable(path, `${JSON.stringify(next, null, 2)}\n`, `lang/${f}`, remember);
    }
  }
  moveVoiceLockKeys(ws, before, after, remember);
}

/** コマンド文内のキャスト型引数（リテラル文字列指定のもの）の名前と列位置を抽出する。 */
function castArgs(ws: StudioWorkspace, s: Extract<Statement, { kind: "command" }>): { who: string; column: number }[] {
  const spec = ws.commands.get(s.name);
  if (!spec) return [];
  const out: { who: string; column: number }[] = [];
  let pos = 0;
  for (const a of normalizeBooleanArgs(spec, s.args)) {
    const key = a.key ?? spec.positional[pos++];
    if (key && spec.params[key]?.type.kind === "cast" && a.value.kind === "string") out.push({ who: a.value.value, column: a.column });
  }
  return out;
}

function visit(body: Statement[], fn: (s: Statement, body: Statement[], index: number) => void): void {
  for (let i = 0; i < body.length; i++) {
    const s = body[i]!;
    fn(s, body, i);
    if (s.kind === "if") for (const b of s.branches) visit(b.body, fn);
    if (s.kind === "define") visit(s.body, fn);
  }
}
export { visit as visitStatements };

/**
 * `cast.json` を更新する。`mutate` が `true` を返した場合のみ変更前のバックアップを保存して書き込み、`withSpeakers` 指定時は `speakers` も更新する。
 * 書き込み後はウォッチャー通知を待たず即座に StudioWorkspace のキャスト定義を再読み込みする。
 */
function updateCast(ws: StudioWorkspace, mutate: (cast: Cast, file: { speakers: string[] }) => boolean, withSpeakers = false): boolean {
  const path = ws.project.paths.cast;
  const raw = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>) : {};
  const cast = structuredClone((raw.cast ?? {}) as Cast);
  const file = { speakers: [...((raw.speakers as string[] | undefined) ?? [])] };
  if (!mutate(cast, file)) return false;
  const problems = castProblems(cast);
  if (problems.length > 0) throw new StudioError(400, `キャラクターの設定に問題があります: ${problems.map((p) => p.message).join("\n")}`);
  if (existsSync(path)) backup(ws, path);
  writeAtomic(path, JSON.stringify({ ...raw, ...(withSpeakers ? { speakers: file.speakers } : {}), cast }, null, 2) + "\n");
  ws.changed(path);
  return true;
}

function backup(ws: StudioWorkspace, path: string): void {
  // バックアップディレクトリ（`.liminalia/backups`）がシンボリックリンクの場合は書き込みも削除も拒否する
  const dir = requireStoreDir(ws.project.root, BACKUP_DIR);
  mkdirSync(dir, { recursive: true });
  const dest = join(dir, `cast-${versionStamp(new Date())}.json`);
  // 保存先に同名のシンボリックリンクが存在する場合はリンク自体を削除してからコピーする
  if (lstatSync(dest, { throwIfNoEntry: false })?.isSymbolicLink()) removeStoreEntry(dest);
  copyFileSync(path, dest);
  const old = readdirSync(dir)
    .filter((f) => f.startsWith("cast-") && f.endsWith(".json"))
    .sort()
    .reverse()
    .slice(BACKUP_KEEP);
  for (const f of old) removeStoreEntry(join(dir, f));
}

// ---- 一括リネーム用のロールバック付き書き込みヘルパー（./undo.ts） ----

const RENAME_FAILED = "名前を変更できませんでした。素材やシナリオのフォルダ、.liminalia に書き込めるか確認してください。";

/** シナリオを StudioWorkspace 経由で書き込み（変更履歴保存・クライアント通知）、ロールバック手順を記録する。 */
function writeScriptUndoable(ws: StudioWorkspace, file: string, text: string, hash: string, original: string, remember: Remember): void {
  const w = ws.write(file, text, hash, false);
  if (!w.ok) throw new StudioError(409, `${file}.lim がほかで変更されたため、保存できませんでした`);
  const now = () => (existsSync(ws.path(file)) ? ws.fileText(file) : null);
  // StudioWorkspace の書き込み経路を通す（変更履歴に残り、開いているクライアントへ通知される）
  const put = (to: string) => {
    const r = ws.write(file, to, now()?.hash ?? null, false);
    if (!r.ok) throw new StudioError(409, `${file}.lim がほかで変更されました`);
  };
  remember(`${file}.lim`, () => put(original), { key: ws.path(file), redo: () => put(text), isAfter: () => now()?.text === text, isBefore: () => now()?.text === original });
}

/** テキストファイルを更新し（内容同一ならスキップ）、元の内容へ戻すロールバック手順を記録する。 */
function writeTextUndoable(path: string, text: string, name: string, remember: Remember): void {
  const before = existsSync(path) ? readFileSync(path, "utf8") : null;
  if (before === text) return;
  writeAtomic(path, text);
  const step = textStep(name, path, before, text);
  remember(name, step.undo, step);
}

/** `liminalia.json` を更新し（`updateConfig`）、変更履歴経由で元に戻すロールバック手順を記録する（変更があれば `true`）。 */
function updateConfigUndoable(ws: StudioWorkspace, mutate: (raw: Record<string, unknown>) => void | false, remember: Remember): boolean {
  const path = join(ws.project.root, "liminalia.json");
  const before = readFileSync(path, "utf8");
  updateConfig(ws, mutate);
  const after = readFileSync(path, "utf8");
  if (after === before) return false;
  const step = configStep(ws, before);
  remember(
    "liminalia.json",
    () => {
      if (readFileSync(path, "utf8") !== after) throw new StudioError(409, "liminalia.json がほかで変更されました");
      step.undo();
    },
    step,
  );
  return true;
}

/** `cast.json` を更新し（`updateCast`）、元の内容へ戻すロールバック手順を記録する（変更があれば `true`）。 */
function updateCastUndoable(ws: StudioWorkspace, mutate: (cast: Cast, file: { speakers: string[] }) => boolean, withSpeakers: boolean, remember: Remember): boolean {
  const path = ws.project.paths.cast;
  const before = existsSync(path) ? readFileSync(path, "utf8") : null;
  if (!updateCast(ws, mutate, withSpeakers)) return false;
  // Undo/Redo 時もウォッチャーを待たず即座にワークスペースのキャスト定義を再読み込みする
  const step = textStep("cast.json", path, before, readFileSync(path, "utf8"), (text) => {
    writeOrRemove(path)(text);
    ws.changed(path);
  });
  remember("cast.json", step.undo, step);
  return true;
}

/**
 * Studio 状態ファイル（`.liminalia/studio.json` および共有用の `.liminalia/shared.json`）を更新し、ロールバック手順を記録する。
 * `mutate` が null を返した場合は書き込まない。
 */
function updateStudioStateUndoable(ws: StudioWorkspace, mutate: (state: StudioState) => StudioState | null, remember: Remember): void {
  const state = readStudioState(ws.project);
  const next = mutate(structuredClone(state));
  if (!next || JSON.stringify(next) === JSON.stringify(state)) return;
  const files = [STUDIO_STATE_FILE, STUDIO_SHARED_FILE].map((name) => {
    const path = join(ws.project.root, name);
    return { name: name.split(sep).join("/"), path, before: existsSync(path) ? readFileSync(path, "utf8") : null };
  });
  writeStudioState(ws.project, next);
  for (const f of files) {
    const after = existsSync(f.path) ? readFileSync(f.path, "utf8") : null;
    if (after === f.before) continue;
    const step = textStep(f.name, f.path, f.before, after);
    remember(f.name, step.undo, step);
  }
}

// ---- パス検証ヘルパー ----

function kindRoot(ws: StudioWorkspace, kind: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(kind)) throw new StudioError(400, `素材の種類として使えない名前です: ${kind}`);
  return managedPath(ws.project.paths.assets, kind, "素材");
}

/**
 * 書き込み境界ディレクトリを返す。`folder` がプロジェクト内ならプロジェクトルート（内部リンクによる外部脱出を防止）、
 * 意図的にプロジェクト外へ配置されたフォルダならそのフォルダ自身を境界とする（`workspace.ts` のシナリオ書き込み先と同じ基準）。
 */
function outerLimit(root: string, folder: string): string {
  return within(root, folder) ? root : folder;
}

/** ディレクトリ配下の非シンボリックリンク実ファイル一覧（`/` 区切り相対パス）を返す（シンボリックリンクのファイル・ディレクトリは辿らない）。 */
function realFilesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.push(relative(dir, p).split(sep).join("/"));
    }
  };
  walk(dir);
  return out;
}

/** ディレクトリ配下の全ファイル一覧（`/` 区切り相対パス）を返す。 */
function filesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(relative(dir, p).split(sep).join("/"));
    }
  };
  walk(dir);
  return out;
}
