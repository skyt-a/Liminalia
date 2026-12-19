import type { IncomingMessage, ServerResponse } from "node:http";
import { STUDIO_API } from "../../protocol.ts";
import { adoptedRewriteOf } from "../agent-assets.ts";
import { phoneAdopt, phoneAnswer, phoneCancel, phoneDiff, phoneDiscard, phoneTasks } from "../phone-agents.ts";
import type { phoneEvents } from "../phone-events.ts";
import { readJson, json, jsonGzip, UNHANDLED, type RouteContext, type RouteResult } from "./shared.ts";

export function handlePhonePreRoute(req: IncomingMessage, res: ServerResponse, url: URL, path: string, phones: ReturnType<typeof phoneEvents>): boolean {
  if (req.method === "GET" && path === `${STUDIO_API}/events`) {
    phones.connect(res, String(req.headers["last-event-id"] || url.searchParams.get("since") || ""));
    return true;
  }
  return false;
}

export async function handlePhoneRoutes(ctx: RouteContext): Promise<RouteResult> {
  const { req, res, url, route, ws, data, agents } = ctx;
  switch (route) {
    // リモート中継時の共通 API と同じ権限ポリシーで動作するスマホ専用エンドポイント群
    case "GET /agents/phone/tasks":
      return jsonGzip(req, res, JSON.stringify(phoneTasks(agents)));

    case "GET /agents/phone/diff":
      await agents.ready();
      return json(res, 200, phoneDiff(agents, url.searchParams.get("id"), url.searchParams.get("path")));

    case "POST /agents/phone/answer":
      return json(res, 200, { task: phoneAnswer(agents, await readJson<{ id?: unknown; approval?: unknown; option?: unknown }>(req)) });

    case "POST /agents/phone/cancel":
      return json(res, 200, { task: await phoneCancel(agents, await readJson<{ id?: unknown }>(req)) });

    case "POST /agents/phone/adopt":
      return json(res, 200, { task: (await phoneAdopt(agents, await readJson<{ id?: unknown; stamp?: unknown }>(req), (id) => adoptedRewriteOf(agents, ws, data, id))).result });

    case "POST /agents/phone/discard":
      return json(res, 200, { task: await phoneDiscard(agents, await readJson<{ id?: unknown }>(req)) });
    default:
      return UNHANDLED;
  }
}
