import { readFileSync, statSync } from "node:fs";
import { extname, relative, resolve } from "node:path";
import { exportScriptText, exportVoiceScript } from "@liminalia/project";
import { containedPath } from "@liminalia/project/contained-path";
import { STUDIO_LANGUAGE_HEADER } from "../../protocol.ts";
import { AUDIO_COMPRESS_BITRATES, AUDIO_COMPRESS_FORMATS, compressAudioPreview, type AudioCompressBitrate, type AudioCompressFormat } from "../asset-compress.ts";
import { assetRequests, assetRequestsCsv, writeAssetRequests } from "../asset-requests.ts";
import { assetUsageJson, listAssetsJson } from "../assets.ts";
import { ASSET_LIMIT } from "../data-store.ts";
import {
  assetFolderToReveal,
  assetFileToReveal,
  makeAssetFolder,
  renameAsset,
  replaceAsset,
  restoreTrash,
  listTrash,
  trashAsset,
  trashAssets,
} from "../manage.ts";
import { readBody } from "../request-body.ts";
import { addSampleAssets } from "../samples.ts";
import { closeSignal } from "../stream.ts";
import { assetThumb } from "../thumbs.ts";
import { lockVoices } from "../voice-lock.ts";
import { voiceList } from "../voices.ts";
import { readJson, send, json, jsonGzip, revealFolder, revealFile, UNHANDLED, type RouteContext, type RouteResult } from "./shared.ts";

export async function handleAssetRoutes(ctx: RouteContext): Promise<RouteResult> {
  const { req, res, url, route, project, ws, as, data } = ctx;
  switch (route) {
    case "POST /voice-lock":
      return json(res, 200, await lockVoices(ws));

    case "POST /asset": {
      const r = data.upload(url.searchParams.get("kind") ?? "", url.searchParams.get("path") ?? "", await readBody(req, ASSET_LIMIT), url.searchParams.get("overwrite") === "1", { journals: ws.journals, after: () => ws.forgetAssets() });
      if (r.ok) ws.forgetAssets();
      return json(res, r.ok ? 200 : 409, r);
    }

    case "GET /assets/list":
      return jsonGzip(req, res, await listAssetsJson(ws));

    case "GET /assets/usage":
      return jsonGzip(req, res, assetUsageJson(ws));

    case "GET /assets/thumb": {
      const kind = url.searchParams.get("kind") ?? "";
      const relPath = url.searchParams.get("path") ?? "";
      const size = Number(url.searchParams.get("size") ?? 256);
      const thumb = await assetThumb(ws, kind, relPath, size, closeSignal(res), req.headers["if-none-match"]);
      if (res.destroyed) return;
      if (!thumb) {
        res.statusCode = 204;
        res.setHeader("Cache-Control", "no-store");
        return res.end();
      }
      if ("notModified" in thumb) {
        res.statusCode = 304;
        res.setHeader("ETag", thumb.etag);
        return res.end();
      }
      res.statusCode = 200;
      res.setHeader("Content-Type", thumb.mime);
      res.setHeader("ETag", thumb.etag);
      res.setHeader("X-Liminalia-Thumb", "1");
      res.setHeader("Cache-Control", url.searchParams.get("v") ? "public, max-age=31536000, immutable" : "no-cache");
      return res.end(thumb.data);
    }

    case "POST /assets/rename": {
      const body = await readJson<{ kind?: unknown; from?: unknown; to?: unknown }>(req);
      if (typeof body.kind !== "string" || typeof body.from !== "string" || typeof body.to !== "string") return json(res, 400, { error: "kind、from、to を送ってください" });
      return json(res, 200, as(() => renameAsset(ws, body.kind as string, body.from as string, body.to as string)));
    }

    case "POST /assets/replace": {
      const kind = url.searchParams.get("kind") ?? "";
      const from = url.searchParams.get("from") ?? "";
      const to = url.searchParams.get("to") ?? "";
      if (!kind || !from || !to) return json(res, 400, { error: "kind、from、to を送ってください" });
      const raw = await readBody(req, ASSET_LIMIT);
      return json(res, 200, as(() => replaceAsset(ws, kind, from, to, raw)));
    }

    case "POST /assets/compress-audio": {
      const body = await readJson<{ kind?: unknown; path?: unknown; format?: unknown; bitrate?: unknown }>(req);
      if (typeof body.kind !== "string" || typeof body.path !== "string") return json(res, 400, { error: "kind、path を送ってください" });
      const format = body.format as AudioCompressFormat;
      const bitrate = body.bitrate as AudioCompressBitrate;
      if (!AUDIO_COMPRESS_FORMATS.includes(format)) return json(res, 400, { error: "format は opus か m4a で送ってください" });
      if (!AUDIO_COMPRESS_BITRATES.includes(bitrate)) return json(res, 400, { error: "bitrate は 64k、96k、128k、192k のいずれかで送ってください" });
      const r = await compressAudioPreview(ws, body.kind, body.path, format, bitrate);
      res.statusCode = 200;
      res.setHeader("Content-Type", r.mime);
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Liminalia-Original-Bytes", String(r.originalBytes));
      res.setHeader("X-Liminalia-Ext", r.ext);
      res.setHeader("X-Liminalia-Has-Loop", r.hasLoop ? "1" : "0");
      return res.end(r.data);
    }

    case "POST /assets/trash": {
      const body = await readJson<{ kind?: unknown; path?: unknown }>(req);
      if (typeof body.kind !== "string" || typeof body.path !== "string") return json(res, 400, { error: "kind、path を送ってください" });
      return json(res, 200, trashAsset(ws, body.kind, body.path));
    }

    case "POST /assets/trash-many": {
      const body = await readJson<{ items?: unknown }>(req);
      const items = body.items;
      if (!Array.isArray(items) || items.some((i: { kind?: unknown; path?: unknown } | null) => typeof i?.kind !== "string" || typeof i?.path !== "string")) return json(res, 400, { error: "items を { kind, path } の並びで送ってください" });
      return json(res, 200, trashAssets(ws, items as { kind: string; path: string }[]));
    }

    case "GET /voices":
      return jsonGzip(req, res, JSON.stringify(voiceList(ws)));

    case "GET /trash":
      return json(res, 200, listTrash(ws));

    case "POST /assets/restore": {
      const body = await readJson<{ id?: unknown }>(req);
      if (typeof body.id !== "string") return json(res, 400, { error: "id を送ってください" });
      return json(res, 200, restoreTrash(ws, body.id));
    }

    case "POST /assets/folder": {
      const body = await readJson<{ kind?: unknown; path?: unknown }>(req);
      if (typeof body.kind !== "string" || typeof body.path !== "string") return json(res, 400, { error: "kind、path を送ってください" });
      makeAssetFolder(ws, body.kind, body.path);
      return json(res, 200, { ok: true });
    }

    case "POST /assets/requests":
      // 未揃い素材（画像・音声・立ち絵差分・未収録ボイス）の依頼表を exports/asset-requests.csv に書き出す（./asset-requests.ts）
      return json(res, 200, writeAssetRequests(ws, req.headers[STUDIO_LANGUAGE_HEADER] === "en"));

    case "GET /assets/requests.csv":
      res.setHeader("Content-Disposition", 'attachment; filename="asset-requests.csv"');
      return send(res, 200, assetRequestsCsv(assetRequests(ws), req.headers[STUDIO_LANGUAGE_HEADER] === "en" || url.searchParams.get("lang") === "en"), "text/csv; charset=utf-8");

    case "POST /assets/samples":
      // テンプレート同梱の CC0 サンプル素材をプロジェクトへコピーする（./samples.ts）
      return json(res, 200, addSampleAssets(ws));

    case "POST /assets/reveal": {
      const body = await readJson<{ kind?: unknown; path?: unknown }>(req);
      if (typeof body.kind !== "string" || typeof body.path !== "string") return json(res, 400, { error: "kind、path を送ってください" });
      revealFolder(assetFolderToReveal(ws, body.kind, body.path));
      return json(res, 200, { ok: true });
    }

    case "POST /assets/reveal-file": {
      const body = await readJson<{ kind?: unknown; path?: unknown }>(req);
      if (typeof body.kind !== "string" || typeof body.path !== "string") return json(res, 400, { error: "kind、path を送ってください" });
      revealFile(assetFileToReveal(ws, body.kind, body.path));
      return json(res, 200, { ok: true });
    }

    case "GET /icon": {
      // ビルド用アプリアイコンのプレビュー取得（`build.icon`、path 指定時はその画像を返す）
      const icon = projectIcon(project.root, url.searchParams.get("path") ?? ws.readConfig().build?.icon);
      return icon ? send(res, 200, icon.data, icon.type) : json(res, 404, { error: "アイコンが見つかりません" });
    }

    case "POST /voice-script": {
      // 英語 UI からの実行時は英語ファイル名（all.csv・summary.csv）と英語ヘッダで収録用の台本を書き出す（`lim voice-script --lang en` と同仕様）
      const r = exportVoiceScript(project, undefined, req.headers[STUDIO_LANGUAGE_HEADER] === "en" ? "en" : "ja");
      revealFolder(r.folder);
      return json(res, 200, { ...r, folder: relative(project.root, r.folder) });
    }

    case "POST /script-export": {
      // 校正用テキストの書き出し（`lim script-export` と同仕様。英語 UI からは選択肢見出し等も英語化）
      const body = await readJson<{ format?: unknown }>(req);
      if (body.format !== undefined && body.format !== "text" && body.format !== "html") return json(res, 400, { error: "format は text か html で送ってください" });
      const r = exportScriptText(project, { format: body.format === "html" ? "html" : "text", lines: true, language: req.headers[STUDIO_LANGUAGE_HEADER] === "en" ? "en" : "ja" });
      revealFolder(r.folder);
      return json(res, 200, { ...r, folder: relative(project.root, r.folder) });
    }
    default:
      return UNHANDLED;
  }
}

const ICON_TYPES: Record<string, string> = { ".png": "image/png", ".ico": "image/x-icon", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };

/** プロジェクト内のアイコン画像ファイルを読み取る（プロジェクト外・非画像・未存在の場合は null）。 */
function projectIcon(root: string, path: string | undefined): { data: Buffer; type: string } | null {
  if (!path) return null;
  const full = resolve(root, path);
  const type = ICON_TYPES[extname(full).toLowerCase()];
  if (!type || !containedPath(root, full)) return null;
  try {
    return statSync(full).isFile() ? { data: readFileSync(full), type } : null;
  } catch {
    // アイコンが存在しない、または読み取れない場合は null を返す（UI 側でデフォルトアイコンを表示）
    return null;
  }
}
