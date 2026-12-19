import { existsSync, readFileSync } from "node:fs";
import { APPROVAL_OPTION_ID } from "@liminalia/editor/agent-types";
import { PLAYTEST_GOAL_STRATEGIES, PLAYTEST_GUIDE_MAX, PLAYTEST_KNOWLEDGE_MAX, PLAYTEST_MAX_RETRIES_LIMIT, PLAYTEST_MODES, PLAYTEST_PERSONA_TEXT, PLAYTEST_PERSONAS } from "@liminalia/editor/playtest-types";
import { RUN_TRIGGERS } from "@liminalia/editor/routine-types";
import { cleanReference } from "../../model/ai-references.ts";
import { cleanRoutines } from "../../model/ai-routines.ts";
import { PHONE_TASK_ACTIONS } from "../../phone-agents.ts";
import { AI_REFERENCES_MAX } from "../../protocol.ts";
import { adoptedAssets, adoptWithUndo, undoAdopt } from "../agent-adopt.ts";
import { adoptAssetChanges, adoptedRewriteOf, assetChangeCount, assetChangeFile, assetContext, automaticAssetAdoptItems, openDraftPlayImage, listAssetChanges, parseAssetAdopt, restoreOverwritten } from "../agent-assets.ts";
import { AGENT_ATTACHMENT_FILE_MAX_BYTES } from "../agent-attachments.ts";
import { draftMap } from "../agent-map.ts";
import { parsePlanRequest, planAgents, planFailure, planTask, startPlan } from "../agent-plan.ts";
import { prepareAgentPlay } from "../agent-play.ts";
import { selectedLines } from "../agent-selected-lines.ts";
import { legacyTarget, parseTaskTargets, recordTargets, targetsProject } from "../agent-targets.ts";
import { adoptPicks, phoneModelOption } from "../agents.ts";
import { browserProvider } from "../browser.ts";
import { compareKnowledge, savedKnowledge } from "../character/knowledge.ts";
import { characterMissing, parseCharacterAsk, parseCharacterReach, parseConsultRequest } from "../consult-request.ts";
import { applyLore, extractLore, loreEnabled, parseLoreEdits, parseLoreScope, readLore, setLoreIgnored } from "../lore-harvest.ts";
import { inPlan, PHONE_DENIED, phoneAdopt, phoneAnswer, phoneCancel, phoneDiff, phoneDiscard } from "../phone-agents.ts";
import { planContext } from "../plan/continuity.ts";
import { readBody } from "../request-body.ts";
import { openStillCamera } from "../shot.ts";
import { closeSignal } from "../stream.ts";
import { readStudioState } from "../studio-state.ts";
import { StudioError, type StudioWorkspace } from "../workspace.ts";
import { serverBase, readJson, send, json, jsonGzip, revealFolder, UNHANDLED, type RouteContext, type RouteResult } from "./shared.ts";

export async function handleAgentRoutes(ctx: RouteContext): Promise<RouteResult> {
  const { req, res, url, route, remote, project, ws, data, playFrom, drafts, agents, routinesState, runIdempotent, announce, note } = ctx;
  switch (route) {
    case "GET /agents": {
      if (!agents.enabled) return json(res, 200, { enabled: false, reason: agents.reason, agents: [], tasks: [] });
      const view = url.searchParams.get("view");
      // エージェント起動用の環境変数（認証情報等を含み得る）はローカル PC のクライアントにも返さない
      const visible = (entries: ReturnType<typeof agents.knownCatalog>) => remote
        ? entries.filter((a) => a.protocol !== "cli" && a.source !== "registry" && !!a.found).map(({ id, name, protocol, source, found }) => ({ id, name, protocol, source, found: found ? name : null, command: "", args: [] }))
        : entries.map(({ env: _env, ...entry }) => entry);
      if (view === "catalog") return json(res, 200, { agents: visible(await agents.catalog()) });
      const entries = view === "session" ? agents.knownCatalog() : await agents.catalog(url.searchParams.get("refresh") === "1");
      return jsonGzip(req, res, JSON.stringify({ enabled: true, scenario: agents.scenario, entry: project.config.entry, agents: visible(entries), tasks: agents.manager().list(), ...(view === "session" && !agents.registryLoaded ? { catalogPending: true } : {}) }));
    }

    case "POST /agents/attachments": {
      if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
      const name = url.searchParams.get("name") ?? "";
      const mime = url.searchParams.get("mime") ?? "";
      const raw = await readBody(req, AGENT_ATTACHMENT_FILE_MAX_BYTES);
      return json(res, 200, agents.attachments.save(name, mime, raw));
    }

    case "POST /agents/tasks": {
      const body = await readJson<{ prompt?: unknown; agents?: unknown; target?: unknown; targets?: unknown; attachments?: unknown; blind?: unknown; thread?: unknown; character?: unknown; requestId?: unknown }>(req);
      if (typeof body.prompt !== "string" || body.prompt.trim() === "") return json(res, 400, { error: "prompt を送ってください" });
      if (!Array.isArray(body.agents) || body.agents.length === 0 || body.agents.length > 6) return json(res, 400, { error: "agents（1〜6 件）を送ってください" });
      const promptText = body.prompt;
      const requestedAgents = body.agents;
      const tasks = await runIdempotent(`tasks:${remote ? "r" : "l"}`, body.requestId, async () => {
        // エージェント ID 文字列または `{ id, options }` を解決し、エージェントが公開している有効なオプション値のみを採用する
        const picks = await agents.resolvePicks(requestedAgents, [], remote);
        const defs = picks.map((p) => {
          const options = remote ? { ...p.options, [APPROVAL_OPTION_ID]: "ask" } : p.options;
          return { ...p.def, ...(options ? { options, label: p.label ?? "" } : {}) };
        });
        const t = body.target as { file?: unknown; line?: unknown; to?: unknown; label?: unknown; attach?: unknown } | undefined;
        const target = t && typeof t.file === "string" ? { file: t.file, ...(Number.isInteger(t.line) ? { line: t.line as number } : {}), ...(Number.isInteger(t.line) && Number.isInteger(t.to) && (t.to as number) > (t.line as number) ? { to: t.to as number } : {}), ...(typeof t.label === "string" ? { label: t.label } : {}) } : undefined;
        // attach=true の場合は依頼時点の保存済みシナリオから選択行の本文を抽出して記録する（クライアント側は送信前に未保存分を保存済み）。
        // 複数対象または行以外の対象が含まれる場合は targets を検証・解決する（./agent-targets.ts）
        const targets = parseTaskTargets(body.targets, targetsProject(project, ws));
        const attachments = agents.attachments.resolve(body.attachments, { allowBinary: true });
        // targets 配列側に本文が格納される場合は TaskRecord.target.text への重複保存を行わない
        const text = target && t?.attach === true && targets.length === 0 ? selectedLines((file) => ws.fileText(file).text, target) : undefined;
        const first = legacyTarget(target ? (text ? { ...target, text } : target) : undefined, targets);
        const listed = recordTargets(targets);
        // 継続依頼のスレッド ID（許容パターン外の文字列は無視する）
        const thread = typeof body.thread === "string" && /^[\w-]{1,64}$/.test(body.thread) ? body.thread : undefined;
        let character: import("@liminalia/editor/agent-types").CharacterAsk | undefined;
        if (body.character !== undefined && body.character !== null) {
          const ask = parseCharacterAsk(body.character);
          const castFile = ws.castFile;
          const entry = (castFile.cast as Record<string, { speaker?: unknown } | undefined>)[ask.id];
          if (!entry) throw new StudioError(400, characterMissing(ask.id));
          const own = Object.values(castFile.cast).flatMap((e) => (e && typeof e === "object" && typeof (e as { speaker?: unknown }).speaker === "string" ? [(e as { speaker: string }).speaker] : []));
          const projectSpeakers = [...new Set([...castFile.speakers, ...own])];
          const speakers = [...new Set(ask.speakers)].filter((n) => projectSpeakers.includes(n)).slice(0, 8);
          const display = typeof entry.speaker === "string" && entry.speaker !== "" && entry.speaker !== ask.id ? entry.speaker : speakers.includes(ask.id) || !speakers[0] ? undefined : speakers[0];
          let until: { file: string; line: number } | undefined;
          if (ask.until) {
            const fileLines = ws.fileText(ask.until.file).text.split("\n").length;
            until = { file: ask.until.file, line: Math.max(1, Math.min(ask.until.line, fileLines)) };
          }
          character = { id: ask.id, speakers, name: display ?? ask.id, ...(until ? { until } : {}) };
        }
        return agents.manager().start({ prompt: promptText, agents: defs, remote, ...(first ? { target: first } : {}), ...(listed ? { targets: listed } : {}), ...(attachments.length > 0 ? { attachments } : {}), ...(body.blind === true ? { blind: true } : {}), ...(thread ? { thread } : {}), ...(character ? { character } : {}) });
      });
      return json(res, 200, { tasks });
    }

    case "POST /agents/consult": {
      // AI 相談（作業コピーを作らない読み取り専用リクエスト）。履歴は依頼と同じ一覧に入り、進捗は agent-task イベントで配信される
      if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
      const { agents: asked, targets: aimed, attachments: attached, rehearsalAgents: rawRehearsalAgents, requestId, ...input } = parseConsultRequest(await readJson<unknown>(req));
      if (input.rehearsal && readStudioState(project, { migrate: false }).ai?.enabled === false) {
        throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
      }
      const tasks = await runIdempotent(`consult:${remote ? "r" : "l"}`, requestId, async () => {
        // 相談対象リストを検証し、行範囲の本文は保存済みシナリオから取得する
        const targets = parseTaskTargets(aimed, targetsProject(project, ws));
        const attachments = agents.attachments.resolve(attached, { allowBinary: false });
        const picks = await agents.resolvePicks(asked, [APPROVAL_OPTION_ID], remote);
        let rehearsalAgents: Record<string, import("../consult/service.ts").ConsultPick> | undefined;
        if (rawRehearsalAgents) {
          const entries = Object.entries(rawRehearsalAgents);
          const resolved = await agents.resolvePicks(entries.map(([, pick]) => pick), [APPROVAL_OPTION_ID], remote);
          rehearsalAgents = Object.fromEntries(entries.map(([who], i) => [who, resolved[i]!]));
        }
        return agents.consult().start({ ...input, ...(rehearsalAgents ? { rehearsalAgents } : {}), ...(targets.length > 0 ? { targets } : {}), ...(attachments.length > 0 ? { attachments } : {}), picks });
      });
      return json(res, 200, { tasks });
    }

    case "POST /agents/character/reach": {
      // 「キャラクターに聞く」の指定行へエントリから到達可能か事前確認する（保存済みシナリオ基準）
      if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
      const { file, line } = parseCharacterReach(await readJson<unknown>(req));
      if (!ws.files().includes(file)) return json(res, 404, { error: `${file}.lim がありません` });
      return json(res, 200, { reached: await agents.consult().reaches({ file, line }) });
    }

    case "POST /agents/task": {
      const body = await readJson<{ id?: unknown; action?: unknown; approval?: unknown; option?: unknown; approvalLevel?: unknown; text?: unknown; paths?: unknown; how?: unknown; picks?: unknown; stamp?: unknown; remember?: unknown; rule?: unknown; targets?: unknown; attachments?: unknown; agent?: unknown }>(req);
      if (typeof body.id !== "string") return json(res, 400, { error: "id を送ってください" });
      if (remote && (typeof body.action !== "string" || !PHONE_TASK_ACTIONS[body.action]?.phone)) throw new StudioError(403, PHONE_DENIED);
      const m = agents.manager();
      const task = m.get(body.id);
      if (!task) return json(res, 404, { error: "その仕事はありません" });
      // リモート中継経由で共通エンドポイントが呼ばれた場合もスマホ専用エンドポイントと同一の制限を強制し、未許可アクションは拒否する
      if (remote) {
        if (body.action === "answer" && !body.remember) return json(res, 200, { task: phoneAnswer(agents, body) });
        if (body.action === "cancel") return json(res, 200, { task: await phoneCancel(agents, body) });
        if (body.action === "discard") return json(res, 200, { task: await phoneDiscard(agents, body) });
        if (body.action === "adopt") {
          if (body.paths !== undefined && (!Array.isArray(body.paths) || !body.paths.every((p) => typeof p === "string"))) throw new StudioError(403, PHONE_DENIED);
          const picks = adoptPicks(body.picks);
          const selection = { ...(Array.isArray(body.paths) ? { paths: body.paths } : {}), ...(picks ? { picks } : {}), stamp: body.stamp };
          const adopted = await phoneAdopt(agents, body, (id) => adoptedRewriteOf(agents, ws, data, id), selection);
          return json(res, 200, { task: adopted.result, undo: adopted.undo });
        }
        const follow = body.action === "follow-up" && task.remote && task.agent.options?.[APPROVAL_OPTION_ID] === "ask";
        if (inPlan(agents, task) || !(follow || body.action === "applied" || body.action === "remove")) throw new StudioError(403, PHONE_DENIED);
      }
      switch (body.action) {
        case "answer":
          if (typeof body.approval !== "string" || typeof body.option !== "string") return json(res, 400, { error: "approval と option を送ってください" });
          // `remember === "request"` の場合はこのタスク実行中に限り同種操作を自動許可するルールを登録する（作業コピー外やネットワーク操作は TaskManager 側で除外）
          m.answer(body.id, body.approval, body.option, body.remember === "request" ? "request" : undefined);
          break;
        case "rule-remove":
          // タスク単位の自動承認ルールを削除する（承認インボックス上のルールタグの × ボタン）
          if (typeof body.rule !== "string") return json(res, 400, { error: "rule を送ってください" });
          m.removeRule(body.id, body.rule);
          break;
        case "set-approval":
          if (body.approvalLevel !== "" && body.approvalLevel !== "ask" && body.approvalLevel !== "all") {
            return json(res, 400, { error: "approvalLevel（空文字、ask、all）を送ってください" });
          }
          if (task.stage === "consult") return json(res, 400, { error: "相談には承認の設定はありません" });
          return json(res, 200, { task: m.setApproval(body.id, body.approvalLevel) });
        case "cancel":
          await m.cancel(body.id);
          break;
        case "follow-up": {
          if (task.stage === "consult") return json(res, 400, { error: "相談には続けて頼めません（新しい相談として送ってください）" });
          if (task.plan) return json(res, 400, { error: "計画の依頼には続けて頼めません（子の仕事に続けて頼むか、新しい依頼として送ってください）" });
          if (typeof body.text !== "string" || body.text.trim() === "") return json(res, 400, { error: "text を送ってください" });
          // 追加依頼（フォローアップ）時の対象タグを検証する（未指定時は前回の対象を維持）
          const aimed = parseTaskTargets(body.targets, targetsProject(project, ws));
          const attachments = agents.attachments.resolve(body.attachments, { allowBinary: true });
          let def: Parameters<typeof m.followUp>[2];
          if (body.agent !== undefined && body.agent !== null) {
            const [pick] = await agents.resolvePicks([body.agent], [], remote);
            const prevApproval = task.agent.options?.[APPROVAL_OPTION_ID];
            const baseOpts = pick!.options ?? (pick!.def.id === task.agent.id ? task.agent.options : prevApproval !== undefined ? { [APPROVAL_OPTION_ID]: prevApproval } : undefined);
            const options = remote ? { ...baseOpts, [APPROVAL_OPTION_ID]: "ask" } : baseOpts;
            def = { ...pick!.def, ...(options ? { options, label: pick!.label ?? "" } : {}) };
          } else {
            def = (await agents.definition(task.agent.id)) ?? undefined;
          }
          if (remote && (!def || def.protocol === "cli" || task.agent.options?.[APPROVAL_OPTION_ID] !== "ask")) throw new StudioError(403, PHONE_DENIED);
          if (task.status === "running" || task.status === "waiting" || task.status === "preparing" || task.status === "checking") return json(res, 400, { error: "動いている途中です" });
          if (task.status === "adopted" || task.status === "discarded") return json(res, 400, { error: "反映したか捨てた仕事には頼めません" });
          if (!task.workcopy) return json(res, 400, { error: "作業コピーがありません" });
          // 再展開・セッション再接続はバックグラウンドで進め、ユーザー発言と preparing 状態だけ即座にレスポンスへ含める（再展開失敗時は反映の控えを消さない）。
          void m.followUp(body.id, body.text, def, aimed, attachments).catch((e: unknown) => note(`AI の仕事: ${e instanceof Error ? e.message : String(e)}`));
          break;
        }
        case "adopt": {
          await agents.ready();
          if (body.stamp !== task.updated) throw new StudioError(409, "案が更新されました。差分を読み直してから反映してください");
          if (body.paths !== undefined && (!Array.isArray(body.paths) || !body.paths.every((p) => typeof p === "string"))) throw new StudioError(400, "paths をファイル名の並びで送ってください");
          const picks = adoptPicks(body.picks);
          const paths = Array.isArray(body.paths) ? body.paths : picks ? Object.keys(picks) : undefined;
          // 素材・本文とも、照合前にプロジェクトへの書き込みを始めない。
          const apply = m.prepareAdopt(body.id, paths, picks);
          const assetCtx = !paths && !picks && task.workcopy ? assetContext(agents, ws, data, body.id) : null;
          const automaticAssets = assetCtx ? automaticAssetAdoptItems(assetCtx) : [];
          if (automaticAssets.length) m.checkAssets(body.id, automaticAssets.map((item) => item.path));
          // 反映直前のファイル内容をスナップショット保存する（返却される undo ID で `POST /agents/adopt/undo` からロールバック可能。./agent-adopt.ts）
          const done = adoptWithUndo(
            agents,
            body.id,
            {
              record: true,
              assets: (r) => (assetCtx && r.assets ? adoptedAssets(assetCtx.root, assetCtx.assets, r.assets) : []),
            },
            () => {
              const adoptedTask = apply();
              const adoptedAssetResult = assetCtx && automaticAssets.length
                ? adoptAssetChanges(assetCtx, { id: body.id as string, items: automaticAssets, scenario: false }, undefined, true)
                : null;
              return { task: adoptedTask, assets: adoptedAssetResult };
            },
          );
          return json(res, 200, { task: done.result.task, undo: done.undo, ...(done.result.assets ? { assets: done.result.assets } : {}) });
        }
        case "applied": {
          // 相談の提案をエディタへ適用した記録フラグ（`how`: `"insert"` | `"replace"`）を更新する（Undo 時は `how` 未指定でフラグ解除）
          const rehearsal = !!task.consult?.rehearsal && !!task.consult.result?.dialogue?.length;
          if (task.stage !== "consult" || !task.consult || (!task.consult.result?.lim && !rehearsal)) {
            return json(res, 400, { error: "案を入れたしるしは、案のある相談の記録にだけ付けられます" });
          }
          if (body.how === undefined || body.how === null) delete task.consult.applied;
          else if (body.how === "insert" || body.how === "replace") task.consult.applied = body.how;
          else return json(res, 400, { error: "how（insert か replace）を送ってください" });
          m.touch(task);
          break;
        }
        case "discard":
          // 作業コピー破棄後は反映のロールバックができなくなるため、対応する Undo スナップショットも削除する
          agents.adoptUndo.forget(body.id);
          return json(res, 200, { task: await m.discard(body.id) });
        case "remove":
          agents.adoptUndo.forget(body.id);
          await m.remove(body.id);
          return json(res, 200, { ok: true });
        case "recheck": {
          await agents.ready();
          const id = body.id;
          const checked = await agents.adoptUndo.recheck(id, () => m.recheck(id));
          return json(res, 200, { task: checked });
        }
        default:
          return json(res, 400, { error: "action を送ってください" });
      }
      return json(res, 200, { task: m.get(body.id) });
    }

    case "GET /agents/draft": {
      // 作業コピー内の提案シナリオ取得（テストプレイ用プレイヤーのオリジンからも参照可、作業コピーの `scenario/*.lim` のみ）
      const id = url.searchParams.get("id");
      const f = url.searchParams.get("file");
      if (!id || !f) return json(res, 400, { error: "id と file を送ってください" });
      const text = agents.draftScenario(id, f);
      if (text === null) return json(res, 404, { error: `${f}.lim がありません` });
      res.setHeader("Cache-Control", "no-store");
      return send(res, 200, text, "text/plain; charset=utf-8");
    }

    case "GET /agents/draft-image": {
      const image = await openDraftPlayImage(assetContext(agents, ws, data, url.searchParams.get("id")), url.searchParams.get("path") ?? "");
      res.setHeader("Cache-Control", "no-store");
      if ("location" in image) {
        res.writeHead(307, { Location: image.location });
        return res.end();
      }
      if (res.destroyed) {
        await image.handle.close();
        return;
      }
      res.setHeader("Content-Type", image.type);
      res.setHeader("Content-Security-Policy", "sandbox");
      res.setHeader("X-Content-Type-Options", "nosniff");
      const stream = image.handle.createReadStream();
      res.on("close", () => stream.destroy());
      stream.on("error", err => res.destroy(err));
      return stream.pipe(res);
    }

    case "GET /agents/map":
      // 作業コピーと依頼開始時点のフローチャート差分を返す（追加シーンカード描画用、読み取り専用でパスはタスク記録から解決）
      return jsonGzip(req, res, JSON.stringify(draftMap(agents, ws, url.searchParams.get("id"))));

    case "POST /agents/play": {
      // 作業コピーの「ここからテストプレイ」（対象行または数行前の区切りから開始する一時セーブを構築して PlayFromStore に登録）
      const body = await readJson<{ id?: unknown; file?: unknown; line?: unknown }>(req);
      if (typeof body.id === "string" && agents.enabled) await agents.manager().ensureFull(body.id, true);
      return json(res, 200, await prepareAgentPlay(agents, ws, playFrom, body, closeSignal(res), drafts));
    }

    case "GET /agents/options": {
      const id = url.searchParams.get("id");
      if (!id || !agents.enabled) return json(res, 200, { options: [], login: "unknown" });
      if (remote && !agents.knownCatalog().some((entry) => entry.id === id && entry.found && entry.source !== "registry" && entry.protocol !== "cli")) {
        throw new StudioError(403, PHONE_DENIED);
      }
      // エージェントの設定オプションとログイン状態（`ok`・`required`・`unknown`）をプローブする
      const probe = await agents.probe(id, url.searchParams.get("refresh") === "1");
      return json(res, 200, remote ? { ...probe, options: probe.options.filter(phoneModelOption) } : probe);
    }

    case "GET /agents/preface": {
      // AI に渡されるシステム前置きの全文を取得する（相談用または依頼用、設定画面のプレビュー表示用）
      const kind = url.searchParams.get("kind");
      if (kind !== "consult" && kind !== "task") return json(res, 400, { error: "kind（consult か task）を送ってください" });
      if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
      return json(res, 200, { text: agents.preface(kind) });
    }

    case "GET /agents/diff": {
      const id = url.searchParams.get("id");
      const p = url.searchParams.get("path");
      if (!id || !p) return json(res, 400, { error: "id と path を送ってください" });
      // 別名・別フォルダで反映済みの素材がある場合は提案側テキストにも同じパス書き換えを適用して差分を返す（ハンク番号を取り込み処理と一致させるため）
      await agents.ready();
      return json(res, 200, remote ? phoneDiff(agents, id, p) : agents.pair(id, p));
    }

    case "GET /agents/lore-harvest":
    case "POST /agents/lore-harvest/run":
    case "POST /agents/lore-harvest/ignore":
    case "POST /agents/lore-harvest/apply": {
      if (!agents.enabled || !loreEnabled(ws)) {
        throw new StudioError(403, "設定抽出はこのプロジェクトでは使えません");
      }
      if (req.method === "GET") return json(res, 200, readLore(ws));
      const body = await readJson<{ scope?: unknown; agent?: unknown; id?: unknown; ignored?: unknown; edits?: unknown } | null>(req);
      if (route === "POST /agents/lore-harvest/ignore") {
        if (typeof body?.id !== "string" || typeof body.ignored !== "boolean") throw new StudioError(400, "設定候補を確認してください");
        return json(res, 200, setLoreIgnored(ws, body.id, body.ignored));
      }
      if (route === "POST /agents/lore-harvest/apply") {
        const applied = applyLore(ws, parseLoreEdits(body?.edits), () => {
          announce({ type: "studio-state-changed" });
          announce({ type: "config-changed" });
        });
        return json(res, 200, applied);
      }
      if (typeof body?.agent !== "string") throw new StudioError(400, "設定抽出に使うエージェントを選択してください");
      const scope = parseLoreScope(body.scope);
      const controller = new AbortController();
      const close = () => controller.abort();
      res.once("close", close);
      try {
        const result = await extractLore(ws, scope, body.agent, (id, options) => agents.openConsult(id, options), controller.signal);
        if (!res.destroyed) return json(res, 200, result);
      } finally {
        res.off("close", close);
      }
      return;
    }

    case "GET /agents/storage":
    case "POST /agents/storage": {
      if (remote || !agents.enabled) throw new StudioError(403, PHONE_DENIED);
      if (req.method === "POST" && (await readJson<{ clean?: unknown }>(req))?.clean !== true) throw new StudioError(400, "clean を送ってください");
      return json(res, 200, await agents.manager().storage(req.method === "POST" ? "clean" : "inspect"));
    }

    case "GET /agents/notice":
    case "POST /agents/notice": {
      if (remote || !agents.enabled) throw new StudioError(403, PHONE_DENIED);
      if (req.method === "POST") {
        const body = await readJson<{ acknowledged?: boolean }>(req);
        if (body.acknowledged !== true) throw new StudioError(400, "AI の利用案内を確認してください");
        agents.access.acknowledge();
      }
      return json(res, 200, { acknowledged: agents.access.informed() });
    }

    case "POST /agents/routines/approval": {
      if (remote || !agents.enabled) throw new StudioError(403, PHONE_DENIED);
      const body = await readJson<{ routine?: unknown; allow?: boolean; instructions?: unknown }>(req);
      const requested = cleanRoutines([body.routine])?.[0];
      if (!requested || typeof body.allow !== "boolean" || (body.instructions !== undefined && typeof body.instructions !== "string")) {
        throw new StudioError(400, "定期実行を指定してください");
      }
      if (body.allow) {
        const state = readStudioState(project, { migrate: false });
        const routine = state.aiRoutines?.find((r) => r.id === requested.id);
        const currentInstructions = (state.aiInstructions ?? "").trim();
        const requestedInstructions = typeof body.instructions === "string" ? body.instructions.trim() : "";
        if (!routine || JSON.stringify(routine) !== JSON.stringify(requested) || requestedInstructions !== currentInstructions) {
          throw new StudioError(409, "予定が変わりました。もう一度確認してください");
        }
        if (!routine.agent || !routine.enabled || !routine.run.includes("aiReview") || state.ai?.enabled === false || !agents.access.informed()) {
          throw new StudioError(403, "AI の利用案内と定期実行の設定を確認してください");
        }
        agents.access.allow(routine, state.aiInstructions ?? "");
      } else agents.access.revoke(requested.id);
      return json(res, 200, routinesState());
    }

    case "GET /agents/routines": {
      // 定期実行の状態取得（履歴・無視した指摘・実行中ジョブ）。`/api/agents` 配下のためゲーム側オリジンおよびスマホ中継からは遮断される
      if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
      return json(res, 200, routinesState());
    }

    case "POST /agents/routines/run": {
      // 保存済みの定期実行ジョブを即時実行する（非同期開始。スケジュールタイマーはクライアント側が持ち、サーバー側で重複実行を防止）
      if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
      const body = await readJson<{ id?: unknown; trigger?: unknown }>(req);
      const trigger = RUN_TRIGGERS.find((t) => t === body.trigger);
      if (typeof body.id !== "string" || !trigger) return json(res, 400, { error: "id と trigger（manual、schedule、save、open）を送ってください" });
      return json(res, 200, agents.routines().start(body.id, trigger));
    }

    case "POST /agents/routines/ignore": {
      if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
      const body = await readJson<{ finding?: unknown; ignore?: unknown }>(req);
      if (typeof body.finding !== "string") return json(res, 400, { error: "finding を送ってください" });
      const routines = agents.routines();
      routines.ignore(body.finding, body.ignore !== false);
      return json(res, 200, routinesState());
    }

    case "GET /agents/character-knowledge":
    case "POST /agents/character-knowledge": {
      const state = readStudioState(project, { migrate: false });
      if (!agents.enabled || state.ai?.enabled === false) throw new StudioError(403, "人物の知識の比較はこのプロジェクトでは使えません");
      const input = req.method === "GET"
        ? { file: url.searchParams.get("file"), line: Number(url.searchParams.get("line")), agent: undefined }
        : await readJson<{ file?: unknown; line?: unknown; agent?: unknown }>(req);
      if (typeof input.file !== "string" || !ws.files().includes(input.file) || typeof input.line !== "number" || !Number.isInteger(input.line) || input.line < 1) {
        throw new StudioError(400, "ファイルと行番号を送ってください");
      }
      const at = { file: input.file, line: input.line };
      const notes = state.castNotes ?? {};
      if (req.method === "GET") return json(res, 200, savedKnowledge(ws, at, notes));
      if (typeof input.agent !== "string") throw new StudioError(400, "agent を送ってください");
      const controller = new AbortController();
      const close = () => controller.abort();
      res.once("close", close);
      try {
        const result = await compareKnowledge(ws, agents, input.agent, at, notes, AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]));
        if (!res.destroyed) return json(res, 200, result);
      } finally {
        res.off("close", close);
      }
      return;
    }

    case "GET /agents/playtests": {
      // AI テストプレイ一覧（新しい順の履歴・無視した反応・実行中状態）と作品のエントリポイントを返す
      if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
      return json(res, 200, { ...agents.playtests().state(), entry: ws.readConfig().entry || project.config.entry });
    }

    case "GET /agents/playtests/run": {
      // 単一テストプレイの詳細および現在のシナリオとの行差分を返す（`since` 指定時は増分のみ）
      if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
      const id = url.searchParams.get("id");
      if (!id) return json(res, 400, { error: "id を送ってください" });
      const sp = url.searchParams.get("pages");
      if (sp !== null) {
        const n = (k: string) => {
          const v = Number(url.searchParams.get(k) ?? "0");
          return Number.isInteger(v) && v >= 0 ? v : 0;
        };
        const revRaw = url.searchParams.get("rev");
        const rev = revRaw !== null && Number.isInteger(Number(revRaw)) ? Number(revRaw) : undefined;
        const view = await agents.playtests().viewDelta(id, {
          pages: n("pages"),
          reactions: n("reactions"),
          choices: n("choices"),
          turns: n("turns"),
          handoffs: n("handoffs"),
          retries: n("retries"),
          ...(url.searchParams.has("memoEdits") ? { memoEdits: n("memoEdits") } : {}),
          ...(rev !== undefined ? { rev } : {}),
        });
        if (remote && "priorKnowledge" in view) delete view.priorKnowledge;
        return json(res, 200, view);
      }
      const view = await agents.playtests().view(id);
      if (remote) delete view.priorKnowledge;
      return json(res, 200, view);
    }

    case "GET /agents/playtests/scene": {
      // テストプレイ中の特定ページ時点のステージスナップショット 1 件を返す（プレイ状況プレビュー用）
      if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
      const id = url.searchParams.get("id");
      const index = Number(url.searchParams.get("i"));
      if (!id || !Number.isInteger(index) || index < 0) return json(res, 400, { error: "id と i を送ってください" });
      return json(res, 200, agents.playtests().scene(id, index));
    }

    case "POST /agents/playtests/start": {
      // AI テストプレイを開始する（非同期開始、同時実行は 1 件のみ。AI は読み取り専用でプロジェクトファイルを変更しない）
      if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
      const body = await readJson<{ start?: unknown; persona?: unknown; personaKind?: unknown; agent?: unknown; screen?: unknown; screenExclude?: unknown; guide?: unknown; goal?: unknown; mode?: unknown; goalStrategy?: unknown; maxRetries?: unknown; priorKnowledge?: unknown; priorScene?: unknown }>(req);
      if (remote && (body.priorKnowledge || body.priorScene)) throw new StudioError(403, "前提知識を使ったテストプレイはPCで実行してください");
      const start = parsePlaytestStart(body.start, ws);
      const persona = typeof body.persona === "string" ? body.persona.trim().slice(0, 1000) : "";
      const preset = PLAYTEST_PERSONAS.find((k) => k === body.personaKind);
      const personaKind = persona === "" ? "casual" : preset && PLAYTEST_PERSONA_TEXT[preset] === persona ? preset : "custom";
      // 攻略メモ・目標エンディング・実行モード等のオプションを解決する
      const mode = PLAYTEST_MODES.find((m) => m === body.mode);
      const goalStrategy = PLAYTEST_GOAL_STRATEGIES.find((s) => s === body.goalStrategy);
      const rawMaxRetries = typeof body.maxRetries === "number" && Number.isFinite(body.maxRetries) ? Math.max(0, Math.min(PLAYTEST_MAX_RETRIES_LIMIT, Math.floor(body.maxRetries))) : undefined;
      const guide = typeof body.guide === "string" ? body.guide.trim().slice(0, PLAYTEST_GUIDE_MAX) : "";
      const goal = mode === "blind" ? "" : typeof body.goal === "string" ? body.goal.trim().slice(0, 400) : "";
      const priorScene = parsePlaytestStart(body.priorScene, ws);
      const priorNotes = typeof body.priorKnowledge === "string" ? body.priorKnowledge.trim().slice(0, PLAYTEST_KNOWLEDGE_MAX) : "";
      const priorKnowledge = [priorNotes, priorScene ? playtestPriorScene(ws, priorScene) : ""].filter(Boolean).join("\n\n");
      if (priorKnowledge.length > PLAYTEST_KNOWLEDGE_MAX) throw new StudioError(400, "前提知識が長すぎます。短いメモかシーンを選んでください");
      if (body.agent === undefined) return json(res, 400, { error: "agent を送ってください" });
      const [pick] = await agents.resolvePicks([body.agent], [APPROVAL_OPTION_ID], remote);
      const agent = { id: pick!.def.id, name: pick!.def.name, ...(pick!.options ? { options: pick!.options } : {}), ...(pick!.label ? { label: pick!.label } : {}) };
      const screenExclude = Array.isArray(body.screenExclude) ? body.screenExclude.filter((x): x is string => typeof x === "string") : undefined;
      const base = serverBase(req);
      return json(res, 200, await agents.playtests().start({ ...(start ? { start } : {}), persona: persona || PLAYTEST_PERSONA_TEXT.casual, personaKind, agent, ...(mode ? { mode } : {}), ...(mode === "goal" && goalStrategy ? { goalStrategy } : {}), ...(mode !== "goal" && rawMaxRetries !== undefined ? { maxRetries: rawMaxRetries } : {}), ...(guide ? { guide } : {}), ...(goal ? { goal } : {}), ...(priorKnowledge ? { priorKnowledge } : {}), ...(body.screen === true ? { screen: true, ...(screenExclude?.length ? { screenExclude } : {}), camera: () => openStillCamera(project, browserProvider(), base) } : {}) }));
    }

    case "POST /agents/playtests/resume": {
      // 失敗・中断されたテストプレイを最後の引き継ぎ地点から再開する（非同期開始、同時実行 1 件のみ、シナリオ変更でリプレイ不能なら 409）
      if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
      const body = await readJson<{ id?: unknown }>(req);
      if (typeof body.id !== "string") return json(res, 400, { error: "id を送ってください" });
      if (remote && agents.playtests().state().runs.some((run) => run.id === body.id && run.hasPriorKnowledge)) {
        throw new StudioError(403, "前提知識を使ったテストプレイはPCで実行してください");
      }
      const base = serverBase(req);
      return json(res, 200, await agents.playtests().resume(body.id, { camera: () => openStillCamera(project, browserProvider(), base) }));
    }

    case "POST /agents/playtests/pause": {
      if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
      const body = await readJson<{ id?: unknown }>(req);
      const playtests = agents.playtests();
      playtests.pause(typeof body.id === "string" ? body.id : undefined);
      return json(res, 200, playtests.state());
    }

    case "POST /agents/playtests/unpause": {
      if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
      const body = await readJson<{ id?: unknown }>(req);
      const playtests = agents.playtests();
      playtests.unpause(typeof body.id === "string" ? body.id : undefined);
      return json(res, 200, playtests.state());
    }

    case "POST /agents/playtests/cancel": {
      if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
      const body = await readJson<{ id?: unknown }>(req);
      const playtests = agents.playtests();
      playtests.cancel(typeof body.id === "string" ? body.id : undefined);
      return json(res, 200, playtests.state());
    }

    case "POST /agents/playtests/ignore": {
      if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
      const body = await readJson<{ reaction?: unknown; ignore?: unknown }>(req);
      if (typeof body.reaction !== "string") return json(res, 400, { error: "reaction を送ってください" });
      const playtests = agents.playtests();
      playtests.ignore(body.reaction, body.ignore !== false);
      return json(res, 200, playtests.state());
    }

    case "POST /agents/playtests/remove": {
      if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
      const body = await readJson<{ id?: unknown }>(req);
      if (typeof body.id !== "string") return json(res, 400, { error: "id を送ってください" });
      const playtests = agents.playtests();
      playtests.remove(body.id);
      return json(res, 200, playtests.state());
    }

    case "POST /agents/playtests/evaluate": {
      if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
      const body = await readJson<{ id?: unknown }>(req);
      if (typeof body.id !== "string") return json(res, 400, { error: "id を送ってください" });
      return json(res, 200, await agents.playtests().evaluate(body.id));
    }

    case "POST /agents/playtests/chat": {
      if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
      const body = await readJson<{ id?: unknown; text?: unknown }>(req);
      if (typeof body.id !== "string" || typeof body.text !== "string") return json(res, 400, { error: "id と text を送ってください" });
      return json(res, 200, await agents.playtests().chat(body.id, body.text));
    }

    case "POST /agents/playtests/chat/reset": {
      if (!agents.enabled) throw new StudioError(403, "この作品では AI に任せる機能を使えません（制限付きで開いています）");
      const body = await readJson<{ id?: unknown }>(req);
      if (typeof body.id !== "string") return json(res, 400, { error: "id を送ってください" });
      agents.playtests().resetChat(body.id);
      return json(res, 200, { ok: true });
    }

    case "GET /agents/assets": {
      // 作業コピーで追加・変更された素材一覧を取得する（ゲーム側オリジンおよびスマホ中継からは遮断）
      const id = url.searchParams.get("id");
      const c = assetContext(agents, ws, data, id);
      const cache = !c.busy && ws.assetListCacheEnabled ? drafts.read(c.workcopy, agents.manager().get(id!)!.updated) : undefined;
      return json(res, 200, url.searchParams.get("count") === "1" ? { count: assetChangeCount(c, cache) } : { ...listAssetChanges(c, true, cache), stamp: agents.manager().get(id!)!.updated });
    }

    case "GET /agents/assets/file": {
      // 作業コピー内の変更素材プレビュー配信（画像・音声の通常ファイルのみ。直接開かれてもスクリプトが動かないよう CSP sandbox を付与）
      const id = url.searchParams.get("id") ?? "";
      const path = url.searchParams.get("path") ?? "";
      const f = assetChangeFile(assetContext(agents, ws, data, id), path);
      const bytes = readFileSync(f.file);
      agents.manager().checkAssetBytes(id, path, bytes);
      res.statusCode = 200;
      res.setHeader("Content-Type", f.type);
      res.setHeader("Content-Security-Policy", "sandbox");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, no-store");
      return res.end(bytes);
    }

    case "POST /agents/assets/adopt": {
      const body = parseAssetAdopt(await readJson<unknown>(req));
      await agents.ready();
      const c = assetContext(agents, ws, data, body.id);
      const m = agents.manager();
      if (body.stamp !== m.get(body.id)!.updated) throw new StudioError(409, "案が更新されました。差分を読み直してから反映してください");
      const apply = body.scenario ? m.prepareAdopt(body.id) : undefined;
      m.checkAssets(body.id, body.items.map((item) => item.path));
      if (apply) {
        // 保存先の変更でシナリオ本文も変わる場合、素材の反映後に改めて台本を確認する。
        const existing = new Set(listAssetChanges(c, false).items.filter((i) => i.existing !== null).map((i) => i.path));
        if (body.items.some((i) => (i.dest !== undefined && i.dest !== i.path.slice(0, i.path.lastIndexOf("/"))) || (existing.has(i.path) && (!i.conflict || i.conflict === "rename")))) {
          throw new StudioError(409, "素材を別名で反映してから、台本の差分を確認してください");
        }
      }
      // 反映した素材（および同時反映したシナリオ）の反映前スナップショットを記録する（undo はスナップショット ID）
      const done = adoptWithUndo(agents, body.id, { record: body.scenario === true, assets: (r) => adoptedAssets(c.root, c.assets, r) }, () => {
        const scenario = apply?.().adopted;
        const result = adoptAssetChanges(c, body, undefined, !!apply);
        if (scenario) result.scenario = scenario;
        return result;
      });
      if (done.result.renamed.length) m.assetMovesChanged(body.id);
      else if (!apply && done.result.written.length) m.touch(m.get(body.id)!);
      return json(res, 200, { ...done.result, undo: done.undo });
    }

    case "POST /agents/adopt/undo": {
      // 直前の反映をロールバックする（`.liminalia/adopt-undo` のスナップショットを使用、リクエストからはタスク ID と Undo ID のみ受け取る）
      const body = await readJson<{ id?: unknown; undo?: unknown }>(req);
      await agents.ready();
      return json(res, 200, undoAdopt(agents, ws, data, body.id, body.undo, remote));
    }

    case "POST /agents/assets/restore": {
      // 上書き反映した素材をゴミ箱の元素材から復元する（反映後の素材はゴミ箱へ移動）
      const body = await readJson<{ id?: unknown; path?: unknown }>(req);
      const c = assetContext(agents, ws, data, body.id);
      if (typeof body.path !== "string") return json(res, 400, { error: "path を送ってください" });
      return json(res, 200, restoreOverwritten(c, body.path));
    }

    case "POST /agents/reveal": {
      // 作業コピーのディレクトリを OS ファイラで開く（自動反映対象外のコード変更などをユーザーが直接確認して取り込めるようにするため）。
      // 開くパスはサーバー側のタスク記録から解決し、リクエストからはタスク ID のみを受け取る
      const body = await readJson<{ id?: unknown }>(req);
      if (typeof body.id !== "string") return json(res, 400, { error: "id を送ってください" });
      const task = agents.manager().get(body.id);
      if (!task) return json(res, 404, { error: "その仕事はありません" });
      if (!task.workcopy || !existsSync(task.workcopy.path)) return json(res, 404, { error: "作業コピーがありません" });
      await agents.manager().ensureFull(task.id, true);
      revealFolder(task.workcopy.path);
      return json(res, 200, { ok: true });
    }

    case "POST /agents/plan":
      // 大規模な依頼を親エージェントがサブタスク一覧へ分割する（読み取り専用。ユーザーが確認して開始するまでサブタスクは起動しない）
      return json(res, 200, { task: await planFailure(async () => startPlan(agents, ws, parsePlanRequest(await readJson<unknown>(req)))) });

    case "POST /agents/plan/update": {
      // 計画内容を編集する（開始前は全項目編集可、開始後は未着手のサブタスクおよび並列実行数のみ変更可）
      const body = await readJson<{ id?: unknown; jobs?: unknown; parallel?: unknown }>(req);
      const { m, task } = planTask(agents, body.id);
      return json(res, 200, { task: planFailure(() => m.planEdit(task.id, { jobs: body.jobs, parallel: body.parallel })) });
    }

    case "POST /agents/plan/start": {
      // 計画の実行を開始する（確認後の初回開始および停止後の再開。担当ファイルの重複や存在しないシーン指定はここで拒否）
      const { m, task } = planTask(agents, (await readJson<{ id?: unknown }>(req)).id);
      const defs = await planAgents(agents, task);
      return json(res, 200, { task: planFailure(() => m.planStart(task.id, defs, task.plan!.context ?? planContext(ws, task.plan!.jobs))) });
    }

    case "POST /agents/plan/stop": {
      // 計画全体を停止する（実行中のサブタスクを中断し、待機中のサブタスクは起動しない）
      const { m, task } = planTask(agents, (await readJson<{ id?: unknown }>(req)).id);
      return json(res, 200, { task: await planFailure(() => m.planStop(task.id)) });
    }

    case "POST /agents/plan/retry": {
      // 失敗またはキャンセルされた特定のサブタスクのみを新しい作業コピーで再実行する
      const body = await readJson<{ id?: unknown; job?: unknown }>(req);
      if (typeof body.job !== "number" || !Number.isInteger(body.job)) return json(res, 400, { error: "id と job を送ってください" });
      const { m, task } = planTask(agents, body.id);
      const defs = await planAgents(agents, task);
      return json(res, 200, { task: await planFailure(() => m.planRetry(task.id, body.job as number, defs)) });
    }

    case "GET /agents/pauses":
      if (remote) throw new StudioError(403, PHONE_DENIED);
      return json(res, 200, { pauses: agents.pausedAgents() });

    case "POST /agents/resume": {
      if (remote || !agents.enabled) throw new StudioError(403, PHONE_DENIED);
      const { id, revision } = await readJson<{ id?: unknown; revision?: unknown }>(req);
      if (typeof id !== "string" || !id || typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision)) return json(res, 400, { error: "id を送ってください" });
      const resumed = agents.resumeAgent(id, revision);
      return json(res, resumed ? 200 : 409, { resumed });
    }

    case "POST /agents/local": {
      return json(res, 200, { agent: agents.addLocal(await readJson<unknown>(req)) });
    }

    case "POST /agents/local/remove": {
      const body = await readJson<{ id?: unknown }>(req);
      if (typeof body.id !== "string" || body.id === "") return json(res, 400, { error: "id を送ってください" });
      return json(res, 200, { removed: agents.removeLocal(body.id) });
    }

    case "GET /agents/reference-info": {
      // 設定画面「資料と指示」用の参照資料メタデータ一覧（種別とサイズ、パス正規化後に取得）
      const paths = (url.searchParams.get("paths") ?? "").split("\n").flatMap((p) => cleanReference(p) ?? []);
      return json(res, 200, { info: agents.referenceInfo(paths.slice(0, AI_REFERENCES_MAX)) });
    }
    default:
      return UNHANDLED;
  }
}

/** AI テストプレイの開始位置（`ファイル` または `ファイル#ラベル`、未指定時はエントリポイント）を検証する。実在するファイル・ラベルのみ許可する。 */
function parsePlaytestStart(raw: unknown, ws: StudioWorkspace): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const bad = () => new StudioError(400, "start は、ファイルか、ファイル#ラベルで送ってください");
  if (typeof raw !== "string") throw bad();
  const hash = raw.indexOf("#");
  const file = hash < 0 ? raw : raw.slice(0, hash);
  const label = hash < 0 ? null : raw.slice(hash + 1);
  if (!ws.files().includes(file)) throw bad();
  if (label !== null && !ws.script(file).script.body.some((st) => st.kind === "label" && st.name === label)) throw bad();
  return raw;
}

function playtestPriorScene(ws: StudioWorkspace, target: string): string {
  const [file = "", label] = target.split("#", 2);
  const { text, script } = ws.script(file);
  if (!label) return `[${target}]\n${text.trim()}`;
  const labels = script.body.filter((statement) => statement.kind === "label");
  const index = labels.findIndex((statement) => statement.name === label);
  const from = labels[index]!.line - 1;
  const next = labels[index + 1];
  return `[${target}]\n${text.split(/\r?\n/).slice(from, next ? next.line - 1 : undefined).join("\n").trim()}`;
}
