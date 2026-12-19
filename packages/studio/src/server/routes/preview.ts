import type { IncomingMessage, ServerResponse } from "node:http";
import type { Project } from "@liminalia/project";
import { DEFAULT_COVERAGE_RUNS } from "@liminalia/runtime";
import { MODEL_THUMBNAIL_LIMIT, MODEL_THUMBNAIL_ROUTE, type ModelThumbnail } from "../../model-thumbnail.ts";
import { PLAY_FROM_ROUTE, PLAY_FROM_SAVE_ROUTE, STUDIO_API, STUDIO_LANGUAGE_HEADER, type CoverageEvent, type ProfileRequest, type ShotRequest, type ReviewAction } from "../../protocol.ts";
import { packSweep } from "../../sweep-wire.ts";
import { sweepRange } from "../../sweep.ts";
import { browserProvider } from "../browser.ts";
import { readModelThumbnail, storeModelThumbnail } from "../model-thumbnails.ts";
import { playFromPage, type PlayFromStore } from "../play-from.ts";
import { replayInStudio } from "../play-replay.ts";
import { profileEvents } from "../profile.ts";
import { readRegressImage, regressEvents } from "../regress.ts";
import { readBody } from "../request-body.ts";
import { applyReview, attachReviewShot, feedbackRecording, feedbackShot, importFeedback, listReviews, readReviews } from "../reviews.ts";
import { captureShot, readShot, takePlayShot, takeShot, type PlayShotRequest } from "../shot.ts";
import { closeSignal, streamLines } from "../stream.ts";
import { resolveShotTarget } from "../target.ts";
import { gzipOnce, StudioError, type StudioWorkspace } from "../workspace.ts";
import { serverBase, readJson, send, json, jsonGzip, UNHANDLED, type RouteContext, type RouteResult } from "./shared.ts";

/** ワークスペースの読み込みを待たずに応答するサムネイルと「ここから遊ぶ」の API。 */
export async function handlePreviewPreRoute(req: IncomingMessage, res: ServerResponse, url: URL, path: string, project: Project, playFrom: PlayFromStore): Promise<boolean> {
  if (path === `${STUDIO_API}${MODEL_THUMBNAIL_ROUTE}`) {
    const slot = url.searchParams.get("slot") ?? "";
    const signature = url.searchParams.get("signature") ?? "";
    if (req.method === "GET") {
      json(res, 200, { png: readModelThumbnail(project, slot, signature), started: Date.now() });
      return true;
    }
    if (req.method === "POST") {
      const body = JSON.parse((await readBody(req, MODEL_THUMBNAIL_LIMIT)).toString("utf8")) as { started: number; thumbnail: ModelThumbnail };
      storeModelThumbnail(project, slot, signature, body.started, body.thumbnail);
      json(res, 200, {});
      return true;
    }
  }
  if (req.method === "GET" && path === `${STUDIO_API}${PLAY_FROM_SAVE_ROUTE}`) {
    res.setHeader("Cache-Control", "no-store");
    json(res, 200, { save: playFrom.get(url.searchParams.get("id"))?.save ?? null });
    return true;
  }
  if (path === `${STUDIO_API}${PLAY_FROM_ROUTE}`) {
    if (req.method === "POST") {
      const id = playFrom.put(await readJson<unknown>(req));
      if (id === null) json(res, 400, { error: "save、file、line を送ってください" });
      else json(res, 200, { id });
      return true;
    }
    if (req.method === "GET") {
      send(res, 200, playFromPage(playFrom.get(url.searchParams.get("id")), url.searchParams.get("start"), url.searchParams.get("skip")), "text/html; charset=utf-8");
      return true;
    }
  }
  return false;
}

export async function handlePreviewRoutes(ctx: RouteContext): Promise<RouteResult> {
  const { req, res, url, route, project, server, ws, file, packedRanges } = ctx;
  switch (route) {
    case "POST /shot": {
      const body = await readJson<Partial<ShotRequest>>(req);
      const show = body.show as Partial<ShotRequest["show"]> | undefined;
      const validShow = (show?.type === "liminalia:stage-show" && !!show.save && typeof show.save === "object") || (show?.type === "liminalia:stage-still" && !!show.stage && typeof show.stage === "object");
      if (typeof body.file !== "string" || !Number.isInteger(body.line) || !validShow) return json(res, 400, { error: "file、line、show（stage-show か stage-still）を送ってください" });
      const shot: ShotRequest = { file: body.file, line: body.line!, show: show as ShotRequest["show"], ...(body.cast && typeof body.cast === "object" ? { cast: body.cast } : {}) };
      return json(res, 200, await takeShot(project, browserProvider(), serverBase(req), shot));
    }

    case "POST /shot/play": {
      // `lim shot` 相当のスクリーンショット撮影（MCP の screenshot ツール用）。ファイル保存せず PNG バイナリを直接レスポンスに返す
      const body = await readJson<PlayShotRequest>(req, true);
      if ((body.start !== undefined && typeof body.start !== "string") || (body.skip !== undefined && typeof body.skip !== "number") || (body.title !== undefined && typeof body.title !== "boolean") || (body.lang !== undefined && typeof body.lang !== "string")) {
        return json(res, 400, { error: "start（ファイル[#ラベル]）、skip、title、lang を送ってください" });
      }
      if (!body.title && !body.start) return json(res, 400, { error: "start か title を送ってください" });
      const target = body.title ? "" : resolveShotTarget(project, body.start!);
      return send(res, 200, await takePlayShot(project, browserProvider(), serverBase(req), body, target), "image/png");
    }

    case "GET /shots/file":
      return send(res, 200, readShot(project.root, url.searchParams.get("name") ?? ""), "image/png");

    case "POST /profile": {
      const body = await readJson<Partial<ProfileRequest>>(req, true);
      const pages = body.pages === undefined ? 30 : body.pages;
      if (typeof pages !== "number" || !Number.isInteger(pages) || pages < 1 || pages > 200) return json(res, 400, { error: "pages（1〜200）を送ってください" });
      if (body.target !== undefined && typeof body.target !== "string") return json(res, 400, { error: "target（ファイル[#ラベル]）を送ってください" });
      if (ctx.profiling.active) return json(res, 409, { error: "ほかのパフォーマンス計測が終わるまで待ってください" });
      const target = body.target ? resolveShotTarget(project, body.target) : project.config.entry;
      ctx.profiling.active = true;
      try {
        const signal = closeSignal(res);
        const events = profileEvents({ provider: browserProvider(), base: serverBase(req), root: project.root, size: project.screen, target, pages, signal, language: req.headers[STUDIO_LANGUAGE_HEADER] === "en" ? "en" : "ja" });
        return await streamLines(res, events, signal, (e) => server.config.logger.error(`Studio: 重さの計測: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`));
      } finally {
        ctx.profiling.active = false;
      }
    }

    case "POST /regress": {
      const body = await readJson<{ update?: unknown; threshold?: unknown }>(req, true);
      const threshold = body.threshold === undefined ? 0.05 : body.threshold;
      if (typeof threshold !== "number" || !(threshold >= 0 && threshold <= 100) || (body.update !== undefined && typeof body.update !== "boolean")) return json(res, 400, { error: "update（true か false）と threshold（0〜100 の %）を送ってください" });
      if (ctx.profiling.active) return json(res, 409, { error: "ほかの計測が終わるまで待ってください" });
      ctx.profiling.active = true;
      try {
        const signal = closeSignal(res);
        const events = regressEvents({ provider: browserProvider(), base: serverBase(req), project, update: body.update === true, threshold, signal });
        return await streamLines(res, events, signal, (e) => server.config.logger.error(`Studio: 見た目の確かめ: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`));
      } finally {
        ctx.profiling.active = false;
      }
    }

    case "GET /regress/file":
      return send(res, 200, readRegressImage(project, url.searchParams.get("kind") ?? "", url.searchParams.get("name") ?? ""), "image/png");

    case "GET /coverage":
      return jsonGzip(req, res, JSON.stringify(ws.lastCoverage()));

    case "POST /coverage/stream": {
      const body = await readJson<{ runs?: unknown }>(req, true);
      const runs = typeof body.runs === "number" && Number.isInteger(body.runs) && body.runs > 0 && body.runs <= 32 ? body.runs : DEFAULT_COVERAGE_RUNS;
      const signal = closeSignal(res);
      return await streamLines(res, coverageEvents(ws, runs, signal), signal, (e) => server.config.logger.error(`Studio: 全ルートテスト: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`));
    }

    case "POST /coverage": {
      const body = await readJson<{ runs?: unknown }>(req, true);
      const runs = typeof body.runs === "number" && Number.isInteger(body.runs) && body.runs > 0 && body.runs <= 32 ? body.runs : DEFAULT_COVERAGE_RUNS;
      return json(res, 200, await ws.coverage(runs));
    }

    case "POST /sweep/draft": {
      const body = await readJson<{ text?: string; line?: number }>(req);
      if (typeof body.text !== "string" || typeof body.line !== "number" || !Number.isInteger(body.line) || body.line < 1) return json(res, 400, { error: "text と line が必要です" });
      const sweep = await ws.draftSweep(file(), body.text, body.line, closeSignal(res));
      const part = sweepRange(sweep, { from: Math.max(1, body.line - 400), to: body.line + 1 });
      return jsonGzip(req, res, JSON.stringify(url.searchParams.get("compact") === "1" ? packSweep(part, url.searchParams.get("delta") === "1") : part));
    }

    case "GET /sweep": {
      const range = lineRange(url.searchParams);
      const r = await ws.sweep(file(), range ?? undefined);
      if (url.searchParams.get("compact") === "1") {
        const delta = url.searchParams.get("delta") === "1";
        const key = `${delta}/${range ? `${range.from}/${range.to}` : "all"}`;
        let entry = packedRanges.get(r.sweep);
        if (entry?.range !== key) {
          const json = JSON.stringify(packSweep(range ? sweepRange(r.sweep, range) : r.sweep, delta));
          entry = { range: key, json, gzip: gzipOnce(json, 1) };
          packedRanges.set(r.sweep, entry);
        }
        return jsonGzip(req, res, entry.json, entry.gzip);
      }
      if (range) return jsonGzip(req, res, JSON.stringify(sweepRange(r.sweep, range)));
      return jsonGzip(req, res, r.json, r.gz);
    }

    case "GET /sweep/reach": {
      const line = Number(url.searchParams.get("line"));
      if (!Number.isInteger(line) || line < 1) return json(res, 400, { error: "line（1 から）を送ってください" });
      const range = lineRange(url.searchParams);
      const r = await ws.reach(file(), line, closeSignal(res), range ?? undefined);
      if (!r.sweep) return jsonGzip(req, res, JSON.stringify(r));
      const part = range ? sweepRange(r.sweep, range) : r.sweep;
      return jsonGzip(req, res, JSON.stringify({ sweep: url.searchParams.get("compact") === "1" ? packSweep(part, url.searchParams.get("delta") === "1") : part }));
    }

    case "GET /sweep/stage":
      return jsonGzip(req, res, JSON.stringify(await ws.stageTrack(file())));

    case "GET /reviews":
      return json(res, 200, listReviews(project));

    case "POST /reviews": {
      const body = await readJson<ReviewAction>(req);
      return json(res, 200, applyReview(project, body));
    }

    case "POST /reviews/import": {
      // テストプレイ配布版からのフィードバックファイル取り込み
      const body = await readJson<{ files?: unknown }>(req);
      return json(res, 200, importFeedback(project, body.files));
    }

    case "POST /reviews/replay": {
      if (ctx.profiling.active) return json(res, 409, { error: "ほかのテストが終わるまで待ってください" });
      const id = (await readJson<{ id?: unknown }>(req)).id;
      const recording = feedbackRecording(project, typeof id === "string" ? id : null);
      ctx.profiling.active = true;
      try {
        return json(res, 200, await replayInStudio(browserProvider(), serverBase(req), recording, closeSignal(res)));
      } finally {
        ctx.profiling.active = false;
      }
    }

    case "GET /reviews/recording":
      return json(res, 200, feedbackRecording(project, url.searchParams.get("id")));

    case "GET /reviews/shot": {
      const shot = feedbackShot(project, url.searchParams.get("path"));
      return send(res, 200, shot.data, shot.type);
    }

    case "POST /reviews/shot": {
      // プレビュー画面上で投稿されたレビューコメントにサーバー側で撮影したスクリーンショットを添付する
      const body = await readJson<{ id?: unknown; comment?: unknown; show?: unknown; cast?: unknown }>(req);
      const show = body.show as Partial<ShotRequest["show"]> | undefined;
      const validShow = (show?.type === "liminalia:stage-show" && !!show.save && typeof show.save === "object") || (show?.type === "liminalia:stage-still" && !!show.stage && typeof show.stage === "object");
      if (typeof body.id !== "string" || typeof body.comment !== "string" || !validShow) return json(res, 400, { error: "id、comment、show（stage-show か stage-still）を送ってください" });
      const mark = readReviews(project).find((t) => t.id === body.id)?.stage;
      const png = await captureShot(project, browserProvider(), serverBase(req), { show: show as ShotRequest["show"], ...(body.cast && typeof body.cast === "object" ? { cast: body.cast as NonNullable<ShotRequest["cast"]> } : {}), ...(mark ? { mark } : {}) });
      return json(res, 200, attachReviewShot(project, body.id, body.comment, png));
    }
    default:
      return UNHANDLED;
  }
}

function lineRange(params: URLSearchParams): { from: number; to: number } | null {
  const from = params.get("from");
  const to = params.get("to");
  if (from === null && to === null) return null;
  const n = (v: string | null, fallback: number) => {
    if (v === null) return fallback;
    const x = Number(v);
    if (!Number.isInteger(x) || x < 1) throw new StudioError(400, `行番号として使えません: ${v}`);
    return x;
  };
  return { from: n(from, 1), to: n(to, Number.MAX_SAFE_INTEGER) };
}

/** 全ルートテストの進捗と最終結果を順次生成する非同期ジェネレータ（POST /coverage/stream）。 */
async function* coverageEvents(ws: StudioWorkspace, runs: number, signal: AbortSignal): AsyncGenerator<CoverageEvent> {
  const queue: CoverageEvent[] = [];
  let wake: (() => void) | null = null;
  let finished = false;
  let failure: unknown = null;
  void ws
    .coverage(runs, (p) => {
      queue.push({ kind: "progress", ...p });
      wake?.();
    }, signal)
    .then(
      (result) => void queue.push({ kind: "done", result }),
      (e: unknown) => void (failure = e ?? new Error("全ルートテストに失敗しました")),
    )
    .finally(() => {
      finished = true;
      wake?.();
    });
  for (;;) {
    while (queue.length > 0) yield queue.shift()!;
    if (finished) {
      if (failure) throw failure;
      return;
    }
    await new Promise<void>((r) => (wake = r));
    wake = null;
  }
}
