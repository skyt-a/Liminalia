import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { applyTranslationTable, translationToCsv, translationToXliff, type TranslationFile } from "@liminalia/lang";
import { listUiThemes, loadProject, type Project } from "@liminalia/project";
import type { Value } from "@liminalia/runtime";
import { isPluginTemplate } from "../../plugin-templates.ts";
import { STUDIO_LANGUAGE_HEADER, type DataWriteRequest, type PartFileName, type PartFileWriteRequest, type PluginList, type PluginPart, type ReloadResult, type SearchRequest, type WriteRequest, type UndoJournalApply, type UndoJournalState } from "../../protocol.ts";
import { readScenes, setCheckSeverity, setSceneInfo } from "../check-config.ts";
import { commandDefaultsHash, readCommandDefaults, setCommandDefaults } from "../command-defaults.ts";
import { localizedError } from "../errors-en.ts";
import { readImportReport } from "../import-report.ts";
import { renameLabel } from "../labels.ts";
import { macroUses } from "../macros.ts";
import { catalogPlugins, installPlugin } from "../manage-catalog.ts";
import {
  scenarioFileToReveal,
  castBackup,
  castBackups,
  castUsage,
  partHistory,
  partHistoryItem,
  readPartFile,
  writePartFile,
  createScenario,
  duplicateScenario,
  listVariables,
  renameCast,
  renameScenario,
  renameVariable,
  renameMacro,
  listPlugins,
  readTranslation,
  setExtra,
  readSettings,
  restartNeeded,
  setSettings,
  setLanguages,
  setPlugins,
  configListHash,
  applyThemeUndoable,
  readUiCss,
  setUiCssRules,
  writeUiCss,
  configPartHash,
  createPlugin,
  localPluginDir,
  updatePlugin,
  setUi,
  setVariable,
  translationContext,
  translationStatus,
  writeTranslation,
  trashScenario,
} from "../manage.ts";
import { catalogGuide, guideFolder, guideSummaries, pluginGuide, setGuideStep } from "../plugin-guide.ts";
import { moveScenes } from "../scene-move.ts";
import { addScreenScript, copyScreenUndoable, readScreenFiles, resetScreenUndoable, screenDiff, writeScreenFile } from "../screen-files.ts";
import { screenTable, screenTemplateRules } from "../screens.ts";
import { searchProject } from "../search.ts";
import { speakerLines } from "../speaker-lines.ts";
import { ignoreVariant, textReport, unignoreVariant } from "../stats.ts";
import { readStudioState, writeStudioState } from "../studio-state.ts";
import { saveTheme, trashTheme } from "../themes.ts";
import { gzipOnce, StudioError, StudioWorkspace } from "../workspace.ts";
import { pluginStamp, readJson, json, jsonGzip, revealFolder, revealFile, UNHANDLED, type RouteContext, type RouteResult } from "./shared.ts";

export async function handleProjectRoutes(ctx: RouteContext): Promise<RouteResult> {
  const { req, res, url, route, remote, windowId, project, officialPlugins, server, ws, as, file, data, drafts, checkReplies, phones, agents, announce, remember } = ctx;
  switch (route) {
    case "GET /stats":
      return jsonGzip(req, res, JSON.stringify(textReport(ws)));

    case "GET /import-report":
      return json(res, 200, readImportReport(project));

    case "POST /check/severity": {
      // 診断コード別の重要度設定（`liminalia.json` の `check.severity`、level が null なら設定解除）
      const body = await readJson<{ code?: unknown; level?: unknown }>(req);
      setCheckSeverity(ws, body.code, body.level ?? null);
      return json(res, 200, { ok: true });
    }

    case "GET /scenes":
      return json(res, 200, { scenes: readScenes(ws) });

    case "POST /scenes": {
      // シーンメタデータの更新（`liminalia.json` の `scenes` 内の `pov`・`date`・`place`）
      const body = await readJson<{ key?: unknown; info?: unknown }>(req);
      setSceneInfo(ws, body.key, body.info);
      return json(res, 200, { ok: true });
    }

    case "POST /stats/ignore": {
      const body = await readJson<{ id?: unknown }>(req);
      if (typeof body.id !== "string") return json(res, 400, { error: "id を送ってください" });
      ignoreVariant(ws, body.id);
      return json(res, 200, { ok: true });
    }

    case "POST /stats/unignore": {
      const body = await readJson<{ id?: unknown }>(req);
      if (typeof body.id !== "string") return json(res, 400, { error: "id を送ってください" });
      unignoreVariant(ws, body.id);
      return json(res, 200, { ok: true });
    }

    case "GET /project":
      res.setHeader("X-Liminalia-Events", phones.cursor());
      return jsonGzip(req, res, JSON.stringify(ws.projectInfo()));

    case "GET /file":
      return jsonGzip(req, res, JSON.stringify(ws.fileText(file())));

    case "PUT /file": {
      const body = await readJson<Partial<WriteRequest>>(req);
      if (typeof body.file !== "string" || typeof body.text !== "string" || !(typeof body.baseHash === "string" || body.baseHash === null)) {
        return json(res, 400, { error: "file、text、baseHash（新しいファイルは null）を送ってください" });
      }
      const r = as(() => ws.write(body.file!, body.text!, body.baseHash!, body.check !== false));
      // プロジェクト全体の診断結果を含むためレスポンスが大きくなり得る（対応時は gzip 圧縮）
      return r.ok ? jsonGzip(req, res, JSON.stringify(r.result)) : json(res, 409, r.conflict);
    }

    case "POST /search": {
      const body = await readJson<Partial<SearchRequest>>(req);
      const flag = (v: unknown) => v === undefined || typeof v === "boolean";
      const open = body.open as { file?: unknown; text?: unknown } | undefined;
      const text = (v: unknown) => v === undefined || typeof v === "string";
      if (typeof body.query !== "string" || !flag(body.regex) || !flag(body.body) || !flag(body.kana) || !flag(body.caseSensitive) || !flag(body.packs) || !text(body.scope) || !text(body.speaker) || (open !== undefined && (typeof open?.file !== "string" || typeof open.text !== "string"))) {
        return json(res, 400, { error: "query（と regex、body、kana、caseSensitive、packs、scope、speaker、open）を送ってください" });
      }
      return jsonGzip(req, res, JSON.stringify(searchProject(ws, body as SearchRequest)));
    }

    case "GET /history":
      return json(res, 200, ws.history(file()));

    case "GET /history/item":
      return json(res, 200, ws.historyItem(file(), url.searchParams.get("id") ?? ""));

    case "POST /check": {
      const check = ws.check();
      let reply = checkReplies.get(check);
      if (!reply) {
        const json = JSON.stringify(check);
        checkReplies.set(check, reply = { json, gzip: gzipOnce(json, 1) });
      }
      return jsonGzip(req, res, reply.json, reply.gzip);
    }

    case "GET /map": {
      const m = ws.storyMapJson();
      return jsonGzip(req, res, m.json, m.gz);
    }

    case "GET /macro/uses": {
      const name = url.searchParams.get("name") ?? "";
      if (name === "") return json(res, 400, { error: "name を送ってください" });
      return jsonGzip(req, res, JSON.stringify(macroUses(ws, name)));
    }

    case "GET /map/cast": {
      const c = ws.mapCastJson();
      return jsonGzip(req, res, c.json, c.gz);
    }

    case "GET /data":
      return json(res, 200, data.read(url.searchParams.get("name") ?? ""));

    case "PUT /data": {
      const body = await readJson<Partial<DataWriteRequest>>(req);
      if (typeof body.name !== "string" || typeof body.text !== "string" || !(typeof body.baseHash === "string" || body.baseHash === null)) {
        return json(res, 400, { error: "name、text、baseHash（新しいファイルは null）を送ってください" });
      }
      const r = data.write(body.name, body.text, body.baseHash);
      // 自身の書き込みはファイルウォッチャーで無視されるため、明示的に他ウィンドウへ変更をブロードキャストする
      if (r.ok) {
        ws.forgetData();
        announce({ type: "data-changed", name: r.name, ...(typeof windowId === "string" && windowId !== "" ? { by: windowId } : {}) });
      }
      return json(res, r.ok ? 200 : 409, r);
    }

    case "GET /undo/state": {
      // ⌘Z 実行前にディスク状態が操作直後のまま維持されているか確認する（./file-undo.ts）
      const state: UndoJournalState = ws.journals.state(url.searchParams.get("id") ?? "");
      return json(res, 200, { state });
    }

    case "POST /undo/apply": {
      // Undo/Redo で戻ったシナリオは実行元ウィンドウ自身にも再読み込みさせる必要があるため、windowId を紐付けずに実行する
      const body = await readJson<{ id?: unknown; to?: unknown }>(req);
      if (typeof body.id !== "string" || (body.to !== "undone" && body.to !== "applied")) return json(res, 400, { error: "to（undone か applied）、id を送ってください" });
      const r: UndoJournalApply = ws.journals.apply(body.id, body.to);
      return json(res, r.ok ? 200 : 409, r);
    }

    case "POST /files/reveal": {
      const body = await readJson<{ file?: unknown }>(req);
      if (typeof body.file !== "string") return json(res, 400, { error: "file を指定してください" });
      revealFile(scenarioFileToReveal(ws, body.file));
      return json(res, 200, { ok: true });
    }

    case "POST /files/create": {
      const body = await readJson<{ file?: unknown; text?: unknown }>(req);
      if (typeof body.file !== "string" || (body.text !== undefined && typeof body.text !== "string")) return json(res, 400, { error: "file（と text）を送ってください" });
      as(() => createScenario(ws, body.file as string, body.text as string | undefined));
      return json(res, 200, { ok: true });
    }

    case "POST /files/duplicate":
    case "POST /files/rename": {
      const body = await readJson<{ from?: unknown; to?: unknown }>(req);
      if (typeof body.from !== "string" || typeof body.to !== "string") return json(res, 400, { error: "from、to を送ってください" });
      if (route === "POST /files/duplicate") {
        as(() => duplicateScenario(ws, body.from as string, body.to as string));
        return json(res, 200, { ok: true });
      }
      return json(res, 200, as(() => renameScenario(ws, body.from as string, body.to as string)));
    }

    case "POST /labels/rename": {
      const body = await readJson<{ file?: unknown; from?: unknown; to?: unknown }>(req);
      if (typeof body.file !== "string" || typeof body.from !== "string" || typeof body.to !== "string") return json(res, 400, { error: "file、from、to を送ってください" });
      return json(res, 200, as(() => renameLabel(ws, body.file as string, body.from as string, body.to as string)));
    }

    case "POST /scenes/move": {
      const body = await readJson<{ file?: unknown; labels?: unknown; to?: unknown }>(req);
      if (typeof body.file !== "string" || typeof body.to !== "string" || !Array.isArray(body.labels) || !body.labels.every((l) => typeof l === "string")) return json(res, 400, { error: "file、labels、to を送ってください" });
      return json(res, 200, as(() => moveScenes(ws, body.file as string, body.labels as string[], body.to as string)));
    }

    case "POST /files/trash": {
      const body = await readJson<{ file?: unknown }>(req);
      if (typeof body.file !== "string") return json(res, 400, { error: "file を送ってください" });
      return json(res, 200, as(() => trashScenario(ws, body.file as string)));
    }

    case "GET /settings": {
      const settings = readSettings(ws);
      return json(res, 200, { settings, hash: configPartHash(settings), restart: restartNeeded(ws, ws.readConfig() as unknown as Record<string, unknown>) });
    }

    case "POST /settings": {
      const body = await readJson<{ settings?: unknown; baseHash?: unknown }>(req);
      if (typeof body.baseHash !== "string") return json(res, 400, { error: "settings と baseHash（読んだときの hash）を送ってください" });
      const r = setSettings(ws, body.settings, body.baseHash);
      return json(res, r.ok ? 200 : 409, r);
    }

    case "GET /extra": {
      // `shown` はシナリオ内で表示される画像一覧（CG 自動登録 `extra.cgAuto` をクライアント側で展開表示するために使用）
      const extra = ws.readConfig().extra ?? {};
      return json(res, 200, { extra, shown: ws.shownImages(), hash: configPartHash(extra) });
    }

    case "POST /extra": {
      const body = await readJson<{ extra?: unknown; baseHash?: unknown }>(req);
      if (typeof body.baseHash !== "string") return json(res, 400, { error: "extra と baseHash（読んだときの hash）を送ってください" });
      const r = setExtra(ws, body.extra, body.baseHash);
      return json(res, r.ok ? 200 : 409, r);
    }

    case "GET /i18n":
      return json(res, 200, translationStatus(ws));

    case "GET /i18n/file":
      return jsonGzip(req, res, JSON.stringify(readTranslation(ws, url.searchParams.get("lang") ?? "")));

    case "PUT /i18n/file": {
      const body = await readJson<{ lang?: unknown; file?: unknown; baseHash?: unknown }>(req);
      if (typeof body.lang !== "string" || !body.file || typeof body.file !== "object" || !(typeof body.baseHash === "string" || body.baseHash === null)) {
        return json(res, 400, { error: "lang、file、baseHash（読んだときの hash。無かったファイルは null）を送ってください" });
      }
      const r = writeTranslation(ws, body.lang, body.file as TranslationFile, body.baseHash);
      return r.ok ? json(res, 200, r) : jsonGzip(req, res, JSON.stringify(r), undefined, 409);
    }

    case "POST /i18n/export": {
      // 翻訳データのエクスポート: CSV または XLIFF を `exports/translation` に書き出してフォルダを開く
      const body = await readJson<{ lang?: unknown; format?: unknown }>(req);
      if (typeof body.lang !== "string" || (body.format !== "csv" && body.format !== "xliff")) return json(res, 400, { error: "lang と format（csv か xliff）を送ってください" });
      const file = readTranslation(ws, body.lang).file;
      const folder = join(project.root, "exports", "translation");
      mkdirSync(folder, { recursive: true });
      const path = join(folder, `${body.lang}.${body.format === "csv" ? "csv" : "xlf"}`);
      // 各翻訳項目の出現箇所と前後行をコンテキスト注記として付与する（英語 UI からの実行時は注記言語も英語にする）
      const options = { context: translationContext(ws), noteLanguage: req.headers[STUDIO_LANGUAGE_HEADER] === "en" ? ("en" as const) : ("ja" as const) };
      writeFileSync(path, body.format === "csv" ? `\uFEFF${translationToCsv(file, options)}` : translationToXliff(file, project.config.languages?.[0] ?? "ja", options));
      revealFolder(folder);
      return json(res, 200, { path: relative(project.root, path) });
    }

    case "POST /i18n/import": {
      const body = await readJson<{ lang?: unknown; text?: unknown }>(req);
      if (typeof body.lang !== "string" || typeof body.text !== "string") return json(res, 400, { error: "lang と text を送ってください" });
      let back;
      try {
        back = applyTranslationTable(readTranslation(ws, body.lang).file, body.text);
      } catch (e) {
        throw new StudioError(400, e instanceof Error ? e.message : String(e));
      }
      writeTranslation(ws, body.lang, back.file);
      // 構文不正な翻訳行は適用せず rejected に位置と理由を返し、原文が変更されていた行はキー一覧を返す
      return json(res, 200, { applied: back.applied, changedSource: back.changedSource, changedKeys: back.changedKeys, unknown: back.unknown, rejected: back.rejected, warnings: back.warnings });
    }

    case "POST /i18n/languages": {
      const body = await readJson<{ languages?: unknown; baseHash?: unknown }>(req);
      if (!Array.isArray(body.languages) || body.languages.some((l) => typeof l !== "string") || (body.baseHash !== undefined && typeof body.baseHash !== "string")) return json(res, 400, { error: "languages を言語の名前の配列で送ってください" });
      const r = setLanguages(ws, body.languages as string[], body.baseHash as string | undefined);
      return json(res, r.ok ? 200 : 409, r);
    }

    case "GET /plugins":
      return json(res, 200, { plugins: listPlugins(ws), hash: configListHash(ws, "plugins") } satisfies PluginList);

    case "POST /plugins": {
      const body = await readJson<{ plugins?: unknown; baseHash?: unknown }>(req);
      if (!Array.isArray(body.plugins) || body.plugins.some((p) => typeof p !== "string") || (body.baseHash !== undefined && typeof body.baseHash !== "string")) return json(res, 400, { error: "plugins をプラグインの指定の配列で送ってください" });
      const r = setPlugins(ws, body.plugins as string[], body.baseHash as string | undefined);
      return json(res, r.ok ? 200 : 409, r);
    }

    case "POST /plugins/create": {
      const body = await readJson<{ name?: unknown; parts?: unknown; template?: unknown }>(req);
      const parts = Array.isArray(body.parts) ? body.parts.filter((p): p is PluginPart => p === "commands" || p === "web" || p === "studio") : [];
      if (typeof body.name !== "string") return json(res, 400, { error: "name を送ってください" });
      if (body.template !== undefined && !isPluginTemplate(body.template)) return json(res, 400, { error: "テンプレートは basic か minigame を指定してください" });
      return json(res, 200, { spec: createPlugin(ws, body.name, parts, req.headers[STUDIO_LANGUAGE_HEADER] === "en" ? "en" : "ja", body.template) });
    }

    case "POST /plugins/update": {
      const body = await readJson<{ spec?: unknown; name?: unknown; description?: unknown }>(req);
      if (typeof body.spec !== "string") return json(res, 400, { error: "spec を送ってください" });
      updatePlugin(ws, body.spec, { ...(typeof body.name === "string" ? { name: body.name } : {}), ...(typeof body.description === "string" ? { description: body.description } : {}) });
      return json(res, 200, { ok: true });
    }

    case "POST /plugins/reveal": {
      const body = await readJson<{ spec?: unknown }>(req);
      if (typeof body.spec !== "string") return json(res, 400, { error: "spec を送ってください" });
      revealFolder(localPluginDir(ws, body.spec));
      return json(res, 200, { ok: true });
    }

    case "GET /plugins/catalog":
      if (!officialPlugins) return json(res, 200, []);
      return json(res, 200, (await catalogPlugins(ws)).map((p) => p.error ? { ...p, error: localizedError(res, p.error) } : p));

    case "POST /plugins/install": {
      if (!officialPlugins) return json(res, 404, { error: "この環境では公式のプラグインをインストールできません" });
      const body = await readJson<{ id?: unknown }>(req);
      if (typeof body.id !== "string") return json(res, 400, { error: "id を送ってください" });
      return json(res, 200, await installPlugin(ws.project.root, body.id));
    }

    case "GET /plugins/guides":
      return json(res, 200, guideSummaries(ws));

    case "GET /plugins/guide": {
      const spec = url.searchParams.get("spec");
      if (!spec) return json(res, 400, { error: "spec を送ってください" });
      return json(res, 200, await pluginGuide(ws, spec));
    }

    case "POST /plugins/guide/step": {
      const body = await readJson<{ spec?: unknown; step?: unknown; done?: unknown }>(req);
      if (typeof body.spec !== "string" || typeof body.step !== "string" || typeof body.done !== "boolean") return json(res, 400, { error: "spec と step と done を送ってください" });
      return json(res, 200, await setGuideStep(ws, body.spec, body.step, body.done));
    }

    case "POST /plugins/guide/reveal": {
      const body = await readJson<{ spec?: unknown; step?: unknown }>(req);
      if (typeof body.spec !== "string" || typeof body.step !== "string") return json(res, 400, { error: "spec と step を送ってください" });
      revealFolder(guideFolder(ws, body.spec, body.step));
      return json(res, 200, { ok: true });
    }

    case "GET /plugins/catalog/guide": {
      if (!officialPlugins) return json(res, 200, null);
      const id = url.searchParams.get("id");
      if (!id) return json(res, 400, { error: "id を送ってください" });
      return json(res, 200, await catalogGuide(ws, id));
    }

    case "GET /ui": {
      const ui = ws.readUi() ?? {};
      return json(res, 200, { ui, hash: configPartHash(ui) });
    }

    case "POST /ui": {
      const body = await readJson<{ ui?: unknown; baseHash?: unknown }>(req);
      if (typeof body.baseHash !== "string") return json(res, 400, { error: "ui と baseHash（読んだときの hash）を送ってください" });
      const r = setUi(ws, body.ui ?? {}, body.baseHash);
      return json(res, r.ok ? 200 : 409, r);
    }

    case "GET /command-defaults":
      return json(res, 200, { defaults: readCommandDefaults(ws), hash: commandDefaultsHash(ws) });

    case "POST /command-defaults": {
      const body = await readJson<{ defaults?: unknown; baseHash?: unknown }>(req);
      if (body.baseHash !== undefined && typeof body.baseHash !== "string") return json(res, 400, { error: "baseHash（読んだときの hash）を送ってください" });
      const r = setCommandDefaults(ws, body.defaults ?? {}, body.baseHash as string | undefined);
      return json(res, r.ok ? 200 : 409, r);
    }

    case "GET /ui/themes":
      return json(res, 200, listUiThemes(ws.project.root));

    case "GET /screens":
      return json(res, 200, screenTable());

    case "GET /screens/rules":
      return json(res, 200, screenTemplateRules());

    case "GET /screens/files":
      return json(res, 200, readScreenFiles(ws, url.searchParams.get("screen")));

    case "GET /screens/diff":
      return json(res, 200, screenDiff(ws, url.searchParams.get("screen")));

    case "POST /screens/copy": {
      const body = await readJson<{ screen?: unknown; parts?: unknown }>(req);
      return json(res, 200, copyScreenUndoable(ws, body.screen, body.parts));
    }

    case "POST /screens/script": {
      const body = await readJson<{ screen?: unknown }>(req);
      return json(res, 200, addScreenScript(ws, body.screen));
    }

    case "PUT /screens/file": {
      const body = await readJson<{ screen?: unknown; kind?: unknown; text?: unknown; before?: unknown }>(req);
      const r = writeScreenFile(ws, body.screen, body.kind, body.text, body.before);
      return json(res, r.ok ? 200 : 409, r);
    }

    case "POST /screens/reset": {
      const body = await readJson<{ screen?: unknown }>(req);
      return json(res, 200, resetScreenUndoable(ws, body.screen));
    }

    case "POST /ui/theme/save": {
      const body = await readJson<{ name?: unknown; overwrite?: unknown }>(req);
      const saved = saveTheme(ws, typeof body.name === "string" ? body.name : "", body.overwrite === true);
      return json(res, saved.ok ? 200 : 409, saved);
    }

    case "POST /ui/theme/trash": {
      const body = await readJson<{ id?: unknown }>(req);
      return json(res, 200, trashTheme(ws, typeof body.id === "string" ? body.id : ""));
    }

    case "GET /ui/css":
      return json(res, 200, readUiCss(ws));

    case "PUT /ui/css": {
      const body = await readJson<{ text?: unknown; before?: unknown; file?: unknown }>(req);
      const r = writeUiCss(ws, body.text, body.before, body.file);
      return json(res, r.ok ? 200 : 409, r);
    }

    case "POST /ui/css-rule": {
      const body = await readJson<{ edits?: unknown }>(req);
      return json(res, 200, setUiCssRules(ws, body.edits));
    }

    case "POST /ui/theme": {
      const body = await readJson<{ id?: unknown }>(req);
      if (typeof body.id !== "string") return json(res, 400, { error: "id を送ってください" });
      return json(res, 200, applyThemeUndoable(ws, body.id));
    }

    case "GET /variables":
      return jsonGzip(req, res, JSON.stringify(listVariables(ws)));

    case "POST /variables/set": {
      const body = await readJson<{ path?: unknown; value?: unknown; remove?: unknown; create?: unknown }>(req);
      if (typeof body.path !== "string" || !("value" in body || body.remove === true)) return json(res, 400, { error: "path と value（外すなら remove: true）を送ってください" });
      setVariable(ws, body.path, (body.value ?? null) as Value, body.remove === true, body.create === true);
      return json(res, 200, { ok: true });
    }

    case "POST /macros/rename": {
      const body = await readJson<{ from?: unknown; to?: unknown; file?: unknown }>(req);
      if (typeof body.from !== "string" || typeof body.to !== "string") return json(res, 400, { error: "from、to を送ってください" });
      const file = typeof body.file === "string" ? body.file : undefined;
      return json(res, 200, as(() => renameMacro(ws, (body.from as string).replace(/^@/, ""), (body.to as string).replace(/^@/, ""), file)));
    }

    case "POST /variables/rename": {
      const body = await readJson<{ from?: unknown; to?: unknown }>(req);
      if (typeof body.from !== "string" || typeof body.to !== "string") return json(res, 400, { error: "from、to を送ってください" });
      return json(res, 200, as(() => renameVariable(ws, body.from as string, body.to as string)));
    }

    case "GET /studio-state":
      return json(res, 200, readStudioState(project));

    case "PUT /studio-state": {
      const body = await readJson<{ state?: unknown }>(req);
      const current = readStudioState(project);
      if (remote && body.state && typeof body.state === "object") {
        const state = body.state as Record<string, unknown>;
        for (const key of ["ai", "aiApprovalRules", "aiApprovalDefault", "aiAgents", "aiRecipes", "aiInstructions", "aiInstructionsInTasks", "aiConsult", "aiRoutines"] as const) state[key] = current[key];
      }
      const saved = writeStudioState(project, body.state);
      for (const before of current.aiRoutines ?? []) {
        if (!before.run.includes("aiReview")) continue;
        const after = saved.aiRoutines?.find((r) => r.id === before.id);
        if (JSON.stringify(before) !== JSON.stringify(after) || current.aiInstructions !== saved.aiInstructions) agents.access.revoke(before.id);
      }
      return json(res, 200, saved);
    }

    case "GET /cast/usage":
      return json(res, 200, castUsage(ws));

    case "GET /part-file":
      return json(res, 200, readPartFile(ws, (url.searchParams.get("part") ?? "") as PartFileName));

    case "PUT /part-file": {
      const body = await readJson<Partial<PartFileWriteRequest>>(req);
      if (typeof body.part !== "string" || typeof body.text !== "string" || typeof body.baseHash !== "string") return json(res, 400, { error: "part、text、baseHash（読んだときの hash）を送ってください" });
      const r = writePartFile(ws, body.part, body.text, body.baseHash);
      return json(res, r.ok ? 200 : 409, r);
    }

    case "GET /part-file/history":
      return json(res, 200, partHistory(ws, (url.searchParams.get("part") ?? "") as PartFileName));

    case "GET /part-file/history/item":
      return json(res, 200, partHistoryItem(ws, (url.searchParams.get("part") ?? "") as PartFileName, url.searchParams.get("id") ?? ""));

    case "GET /cast/backups":
      return json(res, 200, castBackups(ws));

    case "GET /cast/backups/item":
      return json(res, 200, castBackup(ws, url.searchParams.get("id") ?? ""));

    case "GET /cast/lines":
      return json(res, 200, speakerLines(ws, new Set(url.searchParams.getAll("speaker"))));

    case "POST /cast/rename": {
      const body = await readJson<{ kind?: unknown; from?: unknown; to?: unknown; speakerToo?: unknown }>(req);
      if ((body.kind !== "cast" && body.kind !== "speaker") || typeof body.from !== "string" || typeof body.to !== "string") return json(res, 400, { error: "kind（cast か speaker）、from、to を送ってください" });
      return json(res, 200, as(() => renameCast(ws, { kind: body.kind as "cast" | "speaker", from: body.from as string, to: body.to as string, ...(body.speakerToo === true ? { speakerToo: true } : {}) })));
    }

    case "POST /reload": {
      drafts.close();
      let fresh: Project;
      try {
        fresh = loadProject(project.root);
      } catch (e) {
        throw new StudioError(400, e instanceof Error ? e.message : String(e));
      }
      // カスタムコマンドプラグインは Node プロセスにロード済みのため動的差し替え不可。一方、変数の初期値・UI 設定・おまけ・言語・コマンド既定値は
      // サーバー再起動なしで即時反映される（プレイヤーへは vite.config.ts の仮想モジュール経由で渡され、ビルド設定はビルド実行時に都度読み込まれる）
      // 再起動要否の比較では即時反映されるフィールドを除外して比較する
      const withoutVariables = (c: typeof project.config) => ({ ...c, variables: undefined, ui: undefined, extra: undefined, languages: undefined, commandDefaults: undefined, build: undefined });
      if (JSON.stringify([withoutVariables(fresh.config), fresh.plugins]) !== JSON.stringify([withoutVariables(project.config), project.plugins])) return json(res, 200, { ok: false, restart: "config" } satisfies ReloadResult);
      if (pluginStamp(project) !== ctx.plugins) return json(res, 200, { ok: false, restart: "plugins" } satisfies ReloadResult);
      const next = await remember(
        StudioWorkspace.open(project, { preload: true }).then((ws) => {
          ws.announce = (e) => announce(e);
          ws.enableAssetListCache();
          return ws;
        }),
      );
      server.watcher.add(next.assetFolders().map((f) => join(project.paths.assets, f)));
      return json(res, 200, { ok: true, project: next.projectInfo() } satisfies ReloadResult);
    }
    default:
      return UNHANDLED;
  }
}
