import { createEffect, createMemo, createSignal, onCleanup, untrack, resolve } from "solid-js";
import { undoDepth } from "@codemirror/commands";
import { assetsView, type AssetsAi } from "../assets-view.tsx";
import type { AssetReview } from "../assets-review.tsx";
import { playDraft } from "../agents-play.tsx";
import type { SpritePick } from "../cast-view.ts";
import { characterView, type CastAi } from "../character-view.tsx";
import { startRehearsal } from "../agent-rehearsal-view.tsx";
import { rankRehearsalCast } from "../model/rehearsal-cast.ts";
import { marksIn } from "../look.tsx";
import { speakerOf as castSpeaker } from "../character-view/deps.ts";
import type { ScreensAi } from "../screen-parts.tsx";
import { analysisField, nearestState } from "../editor/context.ts";
import { errorText } from "../errors.ts";
import { gameView } from "../game-view.tsx";
import { mapView } from "../map-view.tsx";
import { planAddScene, planLink, planUnlink, targetText } from "../model/map-edit.ts";
import { pluginsView } from "../plugins-view.tsx";
import { projectView } from "../project-view.tsx";
import { reviewsView, type ReviewsAi } from "../reviews-view.tsx";
import { AiColumn, AiSide, AiSideTools } from "../ai-column.tsx";
import { assetNote, characterNote, type ThingAskItem } from "../model/thing-ask.ts";
import { metaText } from "../agents-list.tsx";
import { statusOf } from "../model/agent-threads.ts";
import { askSceneName } from "../scene-rename.tsx";
import { screensView } from "../screens-view.tsx";
import { ScriptWriter } from "../script-writer.ts";
import { S } from "../strings.ts";
import { timelineView, type TimelineView } from "../timeline-view.tsx";
import { trashView } from "../trash-view.tsx";
import type { AgentRoutinesSource } from "../agent-routines-view.tsx";
import type { PlaytestSource } from "../agent-playtest-view.tsx";
import { createPlaytestStore } from "../agent-playtest-state.ts";
import { createPlaytestMarks, type PlaytestMarksSource } from "../playtest-marks.tsx";
import { createAgents, type AgentTarget, type Agents } from "../agents-view.tsx";
import { createInlineReview } from "../agents-inline.tsx";
import { ACTIVE, BLIND_HUE, hue, type AgentsSource, type MentionItem, type ProjectSuggestion } from "../agents-shared.ts";
import { suggestionPrompt } from "../agents-suggest.tsx";
import { consultSettings } from "../../model/ai-settings.ts";
import { speakerOf } from "../../model/lim-lines.ts";
import { AI_REFERENCES_MAX } from "../../protocol.ts";
import { prefsOf } from "../model/ai-prefs.ts";
import { unreachedItems, variantItems } from "../model/agent-suggest.ts";
import { createRoutineStore } from "../agent-routines-state.ts";
import { createRoutineClock } from "../model/routine-clock.ts";
import { endingKindLabel, isSuggestion } from "@liminalia/lang";
import { DEFAULT_TODO_WORDS, todoItems, todoSearch, withDirectionMemoWords } from "../model/todos.ts";
import { aiSelection, aiShown, phoneAgentsShown } from "../model/agent-mode.ts";
import { phoneAgentsView, type PhoneAgentsView } from "../phone-agents.tsx";
import { sceneLines } from "../model/consult.ts";
import { changesByScene, sceneIdAt, targetScene, targetsScene } from "../model/agent-map.ts";
import type { MapDraft } from "../model/map-drafts.ts";
import { threadOf, type AgentDraftMap } from "@liminalia/editor/agent-types";
import { needsReview } from "../model/agent-threads.ts";
import { whoOf } from "../agents-shared.ts";
import type { MapAi, MapPlan, MapPlanScene, SceneAiMark } from "../map-view.tsx";
import { jobViews, planChildren } from "../model/agent-plan.ts";
import type { UndoOp } from "../edit-undo.ts";
import { aiEnv } from "./ai-env.ts";
import { sceneAtLine, sceneOf } from "../play-launch.ts";
import { variablesView } from "../variables-view.tsx";
import { createViewHost, type ViewHost } from "../views.tsx";
import { voiceView } from "../voice-view.tsx";
import type { StudioApp } from "./context.ts";
import { showStudioSettings } from "./studio-settings.ts";
import { defaultPlayerUrl } from "./stage-store.ts";
import { AI_SIDE_SURFACES, aiShowing } from "./state.ts";

import { downloadUrl } from "./details.tsx";
import { desktopApi, IN_BROWSER } from "./desktop.ts";
import { handleKey } from "./keys.ts";
import { openHistory, sceneItems } from "./menus.ts";
import { herePlace } from "./nav-actions.ts";
import { playFrom, testPlay } from "./run.ts";
import { assetUrl, createPlugins, pluginList, scriptApi, viewContext } from "./plugins.ts";
import * as Ops from "./script-ops.ts";
import type { CheckTab, PluginTools, ScreenTools } from "./tools.ts";

/** 組み立て済みの各画面と連携オブジェクト（`app/assemble.ts` が保持し、`tools` の getter から参照される）。 */
export interface WiredViews {
  /** 標準の組み込みタブ画面ホスト（キャラクター・素材・フローチャート・変数・ゲーム設定・プロジェクト・プラグイン・タイムライン・コメント・ボイス・ごみ箱の順）。 */
  views: ViewHost;
  plugins: PluginTools;
  screens: ScreenTools;
  timeline: TimelineView;
  /** AI エージェント機能（制限付きプロジェクト・ブラウザ単体版・LAN スマホ接続・ユーザーが AI を無効化している場合は `null`）。 */
  agents: Agents | null;
  /** LAN 接続スマホ（`?lan=1`）向けのエージェント確認ビュー（承認・差分確認・反映のみ）。それ以外は `null`。 */
  phoneAgents: PhoneAgentsView | null;
}

/**
 * 標準タブ画面とプロジェクトプラグイン画面を組み立てて結線する（D19）。各画面へ渡すコールバック群もここで生成する。
 * タブ画面ホスト（`createViewHost`）はルート Owner スコープ下で生成する（`tools.owned`）。初期化順は `ctx` → プラグイン → 「プラグイン」タブ → 組み込み画面ホスト。
 */
export function wireViews(app: StudioApp): WiredViews {
  const { store, tools, dispatch } = app;
  const project = () => store.project.peek()!;
  const editor = () => tools.script.editor!;
  const file = () => store.file.peekName();
  const surface = () => store.shell.peek().surface;
  const open = (f: string, line?: number) => void tools.script.open(f, line);
  const notify = (text: string) => tools.notify(text);

  /** エディタのカーソル行で表示されている最前面の立ち絵を返す。表示中の立ち絵がなければ `null`。 */
  const spriteAtCursor = (): SpritePick | null => {
    const near = nearestState(editor().state, editor().cursorLine());
    const sprites = near ? Object.entries(near.state.stage.sprites) : [];
    const [who, sp] = sprites[sprites.length - 1] ?? [];
    return who && sp ? { who, appearance: sp.appearance, variant: sp.variant, position: sp.at === "auto" ? "center" : sp.at } : null;
  };

  /**
   * `liminalia.json` の変更履歴（`.liminalia/history/@config/`）を比較し、選択した世代へ復元する（ゲーム設定・プロジェクト・変数画面の「変更履歴」）。
   * 復元操作自体もその画面の ⌘Z で元に戻せる。
   */
  const showConfigHistory = (id: string): void => {
    let current = "";
    void store.overlays.history.show({
      file: "@config",
      title: "liminalia.json",
      list: async () => {
        // 履歴一覧を開くだけなので、未保存変更のフラッシュに失敗しても一覧表示は続行する（復元実行時に再度フラッシュする）
        await views.flush().catch(() => undefined);
        // 現在値の読み取りに失敗した場合は比較元テキストを空にして履歴一覧を表示する
        current = (await tools.api.partFile("@config").catch(() => ({ text: "" }))).text;
        return tools.api.partHistory("@config");
      },
      item: (itemId) => tools.api.partHistoryItem("@config", itemId),
      current: () => current,
      locked: () => null,
      restore: async (text) => {
        // 設定画面の未保存変更をフラッシュできなければ復元を中止する（エラー理由は履歴モーダル側が表示）。復元後に遅延保存で上書きされるのを防ぐ
        await views.flush();
        const base = await tools.api.partFile("@config");
        let restart = false;
        await tools.api.undoGroup(id, undefined, async () => {
          const r = await tools.api.writePartFile("@config", text, base.hash);
          if (!r.ok) throw S.history.restoreFailed;
          restart = r.restart;
        });
        await dispatch({ type: "view/reload", id });
        await dispatch({ type: "project/reload" });
        void dispatch({ type: "check/run" });
        if (restart) tools.notify(S.project.settingsRestart, { label: S.project.restart, run: () => void dispatch({ type: "studio/reload" }) });
      },
    });
  };

  /** 直近に記録された Undo 操作（AI 相談の提案を適用した直後に取り出し、通知トーストの「元に戻す」ボタンへ渡す）。 */
  let lastUndo: UndoOp | null = null;
  const takeUndo = (): UndoOp | null => {
    const op = lastUndo;
    lastUndo = null;
    return op;
  };
  // 各タブ画面からシナリオ行を書き換えるライター（ボイス割り当て・BGM ループ位置・AI 相談の提案適用で共用）
  const writer = new ScriptWriter({
    api: tools.api,
    script: scriptApi(app),
    splitEditor: (file) => {
      const other = tools.split?.file === file ? tools.split.activeEditor : null;
      return other && {
        readOnly: other.state.readOnly,
        text: () => other.text(),
        replace: (text) => {
          other.replaceAll(text);
          return undoDepth(other.state);
        },
      };
    },
    flush: async () => {
      await tools.script.flushScript();
      await tools.split?.flush();
    },
    changed: async () => {
      await dispatch({ type: "project/reload" });
      void dispatch({ type: "check/run" });
    },
    undoDepth: () => undoDepth(editor().state),
    // 書き換えを実行した画面（ボイス・BGM ループ等）の ⌘Z 履歴として記録する
    recorded: (steps) => {
      lastUndo = tools.undo.for(surface()).record(steps);
    },
  });
  const chars = characterView({
    api: tools.api,
    assetUrl,
    current: () => spriteAtCursor(),
    key: (e) => handleKey(app, e),
    notify,
    changed: () => void dispatch({ type: "project/reload" }),
    ...(tools.env.casterUrl ? { casterUrl: tools.env.casterUrl } : {}),
    look: tools.look,
    // AI 連携インターフェースは後段で初期化する（画面が実際に描画される時点では初期化完了している）
    ai: () => castAi(),
    updateStudioState: (change) => tools.state.update(change),
    open: (f, line) => open(f, line),
    history: (source) => void store.overlays.history.show(source),
    // プラグインアクションは後段で初期化する（画面が実際に描画される時点では初期化完了している）
    pluginActions: (asset) => plugins.assetActions(asset),
  });
  const assets = assetsView({
    api: tools.api,
    paths: () => project().assets,
    assetUrl,
    open: (f, line) => open(f, line),
    openCast: (who) => screens.selectCast(who),
    notify: (text, action) => tools.notify(text, action),
    screen: () => project().screen,
    bgm: { writer, commands: () => project().commands, speakers: () => project().speakers, importManaged: () => project().importManaged },
    samples: !tools.env.touch,
    showFile: (path, url, name) => {
      const desktop = desktopApi();
      if (typeof desktop?.showFile === "function") return { label: S.shot.openFolder, run: () => void desktop.showFile(path).catch((e: unknown) => notify(errorText(e))) };
      return IN_BROWSER ? { label: S.shot.download, run: () => downloadUrl(url, name) } : null;
    },
    // AI 連携インターフェースは後段で初期化する（画面が実際に描画される時点では初期化完了している）
    ai: () => assetsAi(),
    pluginActions: (asset) => plugins.assetActions(asset),
  });
  const voices = voiceView({
    api: tools.api,
    writer,
    assetUrl,
    assets: () => project().assets,
    commands: () => project().commands,
    importManaged: () => project().importManaged,
    open: (f, line) => open(f, line),
    notify,
  });
  /** チェック画面からフローチャートのエンディング一覧を開くよう要求されたかのフラグ（フローチャート表示時に1回だけ消費する）。 */
  let endingsWanted = false;
  const map = mapView(
    {
      // 開くたびに最新データを再取得する（フローチャート自身が描画するため外部からの再描画指示は不要）。初回取得失敗時は resolve が例外を投げる
      load: () => dispatch({ type: "map/reload", by: "map" }).then(() => resolve(() => store.map.data())),
      current: () => resolve(() => store.map.data()),
      endings: () => store.map.endings(),
      cursor: () => {
        const f = file();
        return f ? { file: f, line: editor().cursorLine() } : null;
      },
      route: () => {
        const f = file();
        const sweep = f ? store.file.here.sweeps.get(f)?.sweep : undefined;
        if (!sweep || sweep.how !== "entry") return [];
        const near = nearestState(editor().state, editor().cursorLine());
        return [...sweep.route, ...(near?.state.choices ?? [])];
      },
      unreached: () => untrack(() => store.coverage.unreached()),
      comments: () => sceneComments(),
      // AI 連携インターフェースは後段で初期化する（画面が実際に描画される時点では初期化完了している）
      ai: () => mapAi(),
      wantsEndings: () => {
        const wanted = endingsWanted;
        endingsWanted = false;
        return wanted;
      },
      play: (f, line) => playFrom(app, f, line),
      incoming: (f, label, x, y) => void Ops.showIncoming(app, f, label, x, y),
      sceneItems: (f, label, x, y) => sceneItems(app, f, label, x, y),
      locked: (f) => tools.script.locked(f),
      cast: () => tools.api.mapCast(),
      marks: () => store.toc.peekMarks(),
      editMarks: (f, label) => void dispatch({ type: "marks/scene-edit", file: f, label }),
      playtestReactions: () => {
        const out = new Map<string, { positive: number; warning: number; detail: string }>();
        const pt = tools.screens.playtests?.store;
        const mapData = store.map.data();
        if (!pt || !mapData) return out;
        const runId = pt.marks() ?? pt.runs()[0]?.id ?? null;
        if (!runId) return out;
        const view = pt.view(runId);
        if (!view || view.reactions.length === 0) return out;
        const byFile = new Map<string, typeof mapData.nodes>();
        for (const node of mapData.nodes) {
          const list = byFile.get(node.file) ?? [];
          list.push(node);
          byFile.set(node.file, list);
        }
        for (const list of byFile.values()) list.sort((a, b) => a.line - b.line);
        const ignored = pt.ignored();
        const counts = new Map<string, { positive: number; warning: number; kinds: Map<string, number> }>();
        for (const r of view.reactions) {
          if (ignored.has(r.id)) continue;
          const nodes = byFile.get(r.file);
          if (!nodes || nodes.length === 0) continue;
          let target = nodes[0]!;
          for (const node of nodes) {
            if (node.line <= r.line) target = node;
            else break;
          }
          const entry = counts.get(target.id) ?? { positive: 0, warning: 0, kinds: new Map<string, number>() };
          if (r.kind === "moved" || r.kind === "funny" || r.kind === "surprised") entry.positive++;
          else if (r.kind === "confused" || r.kind === "odd" || r.kind === "bored") entry.warning++;
          else continue;
          entry.kinds.set(r.kind, (entry.kinds.get(r.kind) ?? 0) + 1);
          counts.set(target.id, entry);
        }
        const kindLabel = S.agents.playtest.reactions;
        for (const [id, entry] of counts) {
          const detail = [...entry.kinds.entries()].map(([k, n]) => `${kindLabel[k] ?? k} ${n}`).join(" / ");
          out.set(id, { positive: entry.positive, warning: entry.warning, detail });
        }
        return out;
      },
      readScene: async (node, nextLine) => {
        const fileRes = await tools.api.file(node.file);
        const allLines = fileRes.text.split(/\r?\n/);
        const start = Math.max(1, node.line);
        const end = Math.min(allLines.length, nextLine ? nextLine - 1 : node.end);
        const bgs = new Set<string>();
        const bgms = new Set<string>();
        const speakers = new Set<string>();
        const lines: { line: number; kind: "dialogue" | "narration" | "choice" | "command"; speaker?: string; text: string }[] = [];
        for (let ln = start; ln <= end; ln++) {
          const raw = (allLines[ln - 1] ?? "").trim();
          if (!raw || raw.startsWith("//") || raw.startsWith("#")) continue;
          if (raw.startsWith("@bg ")) {
            const name = raw.slice(4).trim().split(/\s+/)[0];
            if (name) bgs.add(name);
            continue;
          }
          if (raw.startsWith("@bgm ")) {
            const name = raw.slice(5).trim().split(/\s+/)[0];
            if (name) bgms.add(name);
            continue;
          }
          if (raw.startsWith("@choice") || raw.startsWith("- ")) {
            if (lines.length < 30) lines.push({ line: ln, kind: "choice", text: raw.replace(/^-\s*/, "") });
            continue;
          }
          if (raw.startsWith("@")) continue;
          const m = /^([^「『\s][^「『]{0,20})([「『].*)$/.exec(raw);
          if (m) {
            speakers.add(m[1]!.trim());
            if (lines.length < 30) lines.push({ line: ln, kind: "dialogue", speaker: m[1]!.trim(), text: m[2]! });
          } else if (lines.length < 30) {
            lines.push({ line: ln, kind: "narration", text: raw });
          }
        }
        const pt = tools.screens.playtests?.store;
        const runId = pt ? (pt.marks() ?? pt.runs()[0]?.id ?? null) : null;
        const view = runId && pt ? pt.view(runId) : null;
        const ignored = pt?.ignored() ?? new Set<string>();
        const kindLabel = S.agents.playtest.reactions;
        const reactions: { id: string; kind: string; tone: "pos" | "neu" | "warn"; page: number; line: number; text: string }[] = [];
        if (view) {
          for (const r of view.reactions) {
            if (ignored.has(r.id) || r.file !== node.file || r.line < start || r.line > end) continue;
            const tone: "pos" | "neu" | "warn" =
              r.kind === "moved" || r.kind === "funny" || r.kind === "surprised"
                ? "pos"
                : r.kind === "confused" || r.kind === "odd" || r.kind === "bored"
                  ? "warn"
                  : "neu";
            reactions.push({ id: r.id, kind: kindLabel[r.kind] ?? r.kind, tone, page: r.page, line: r.line, text: r.text });
          }
        }
        return { bgs: [...bgs], bgms: [...bgms], speakers: [...speakers], lines, reactions };
      },
      link: (from, to) =>
        Ops.mapEdit(app, writer, from.file, (text, script) => {
          const plan = planLink(text, script, from, to, (name) => project().commands.some((c) => c.name === name && c.ends === true));
          if (plan.kind === "refused") return { notice: S.map.linkRefused[plan.reason]! };
          return { edits: plan.edits, notice: S.map.linked[plan.kind]!(targetText(from.file, to)) };
        }),
      unlink: (edge, from) =>
        Ops.mapEdit(app, writer, from.file, (text, script) => {
          const edits = planUnlink(text, script, edge, from);
          return edits ? { edits, notice: S.map.unlinked } : { notice: S.map.writeFailed(from.file) };
        }),
      addScene: async (f, x, y, at) => {
        const taken = project().files.find((info) => info.file === f)?.labels.map((l) => l.name) ?? [];
        const name = await askSceneName(x, y, "", taken, S.scenes.add);
        if (!name) return;
        // ノード追加位置を studio.json に保存してからフローチャートを再描画する
        await tools.state
          .update((state) => {
            state.mapPositions = { ...state.mapPositions, [`${f}#${name}`]: at };
          })
          .catch((e: unknown) => notify(S.map.positionsFailed(errorText(e))));
        await tools.script.flushScript();
        const m = await tools.api.map();
        const tail = m.nodes.filter((n) => n.file === f).at(-1);
        await Ops.mapEdit(app, writer, f, (text) => ({ edits: planAddScene(text, name, tail?.ends === "end"), notice: S.map.sceneAdded(name) }));
      },
      positions: async () => (await tools.api.studioState()).mapPositions ?? {},
      // 保存失敗時は通知のみ出す（フローチャート画面上ではドラッグ後の配置を維持して操作を継続させる）
      savePositions: async (change) => {
        await tools.state
          .update((state) => {
            const all = { ...state.mapPositions };
            change(all);
            if (Object.keys(all).length > 0) state.mapPositions = all;
            else delete state.mapPositions;
          })
          .catch((e: unknown) => {
            notify(S.map.positionsFailed(errorText(e)));
            throw e;
          });
      },
    },
    (f, line) => open(f, line),
  );
  const variables = variablesView({ api: tools.api, open: (f, line) => open(f, line), notify, history: () => showConfigHistory("variables") });
  const game = gameView({
    api: tools.api,
    notify: (text, action) => tools.notify(text, action),
    sampleBackground: () => project().assets.backgrounds?.[0] ?? null,
    history: () => showConfigHistory("game"),
    openScreens: () => tools.layout.setSurface("screens"),
    // レイアウト編集で変更した立ち絵座標（cast.json）もゲーム設定画面の ⌘Z 履歴に記録する
    recordUndo: (steps) => void tools.undo.for("game").record(steps),
    castChanged: () => void dispatch({ type: "project/reload" }),
    writer,
    commands: () => project().commands,
  });
  // AI 連携インターフェースは後段で初期化する（画面が実際に描画される時点では初期化完了している）
  const screensTab = screensView({ api: tools.api, notify, sampleBackground: () => project().assets.backgrounds?.[0] ?? null, openGame: () => tools.layout.setSurface("game"), ai: () => screensAi() });
  // AI は本体組み込み機能（docs/design/ai-mode.md）であり、プラグイン有無には依存しない。
  // 制限付きプロジェクトやブラウザ単体版では利用不可とし、ユーザーが「AI を使う」をオフにしている場合も生成しない。
  // AI 画面のマウント有無はここで確定するため、設定変更時は画面全体をリロードする（layout-actions.ts の setAiEnabled）
  const env = aiEnv(app);
  const aiOn = aiShown(env, tools.state.aiEnabled);
  const projectTab = projectView({
    api: tools.api,
    notify,
    history: () => showConfigHistory("project"),
    editConfig: () => void dispatch({ type: "check/edit-config" }),
    open: (f, line) => open(f, line),
    assets: () => project().assets,
    assetUrl,
    reload: () => dispatch({ type: "studio/reload" }),
    iconChanged: () => void dispatch({ type: "shell/cover", changed: true }),
    checkChanged: () => void dispatch({ type: "project/reload" }).then(() => dispatch({ type: "check/run" })),
    targets: () => project().files.flatMap((f) => [f.file, ...f.labels.map((l) => `${f.file}#${l.name}`)]),
    home: () => {
      const p = project();
      const shellState = store.shell.peek();
      const bgFirst = p.assets.backgrounds?.[0];
      const coverRaw = shellState.cover.image;
      const coverMatch = coverRaw ? /url\(["']?([^"')]+)["']?\)/.exec(coverRaw)?.[1] ?? null : null;
      const coverUrl = coverMatch ?? (bgFirst ? assetUrl("backgrounds", bgFirst) : null);
      const sceneCount = p.files.reduce((sum, f) => sum + 1 + f.labels.length, 0);
      const covFiles = store.coverage.result()?.files;
      let coveragePercent: number | null = null;
      if (covFiles && covFiles.length > 0) {
        let total = 0;
        let hit = 0;
        for (const cf of covFiles) {
          total += cf.lines;
          hit += cf.reached;
        }
        coveragePercent = total > 0 ? Math.round((hit / total) * 100) : 100;
      }
      const probCount =
        (store.check.result()?.diagnostics ?? []).filter((d) => d.severity === "error" || d.severity === "warning").length +
        (store.coverage.result()?.diagnostics ?? []).filter((d) => d.severity === "error" || d.severity === "warning").length;
      const castList = Object.entries(p.cast ?? {}).map(([id, c]) => ({
        id,
        name: c.speaker ?? id,
        color: c.color,
      }));
      const ptStore = tools.screens.playtests?.store;
      const runs = ptStore?.runs() ?? [];
      let evalRun: { id: string; evaluation: NonNullable<ReturnType<NonNullable<typeof ptStore>["view"]>>["evaluation"] } | null = null;
      for (const r of runs) {
        const v = ptStore?.view(r.id);
        if (v?.evaluation) {
          evalRun = { id: r.id, evaluation: v.evaluation };
          break;
        }
      }
      return {
        title: p.title || shellState.title,
        coverUrl,
        fileCount: p.files.length,
        sceneCount,
        problems: probCount,
        coveragePercent,
        look: tools.look,
        cast: castList,
        latestEval: evalRun?.evaluation ? { runId: evalRun.id, evaluation: evalRun.evaluation } : null,
        aiEnabled: aiOn,
        openDesk: () => {
          tools.layout.setAiWide(false);
          tools.layout.setSurface("desk");
        },
        testPlay: () => {
          const firstFile = p.files[0]?.file;
          if (firstFile) playFrom(app, firstFile, 1);
        },
        openPlaytest: () => {
          tools.layout.setSurface("check");
          if (tools.screens.playtests) {
            setCheckTab("playtest");
            if (evalRun) tools.screens.playtests.store.select(evalRun.id);
          }
        },
        openCharacters: (who?: string) => {
          if (who) tools.screens.selectCast(who);
          else tools.layout.setSurface("cast");
        },
        openMap: () => tools.layout.setSurface("map"),
      };
    },
  });
  const ctx = viewContext(app);
  // プロジェクトプラグインのカスタム画面は上部バーではなく「プラグイン」タブの左サイドバーに並べる
  // スキーマ宣言されたプロジェクトデータの自動フォーム（「データ」）をプラグイン画面より先頭に並べる
  const list = pluginList(app, tools.env.plugins);
  const plugins = createPlugins(app, ctx, list, (id) => pluginsTab.select(id));
  const pluginsTab = pluginsView({
    api: tools.api,
    officialPlugins: !tools.env.mobile,
    notify: (text, action) => tools.notify(text, action),
    reload: () => dispatch({ type: "studio/reload" }),
    plugins: list,
    host: plugins.views,
    // プラグイン導入ガイド: 対象画面への遷移や、シナリオの選択行直後へのスニペット挿入を提供する
    guide: {
      hasView: (id) => tools.views.has(id),
      viewTitle: (id) => (tools.views.has(id) ? tools.views.title(id) : id),
      openView: (id) => tools.layout.setSurface(id),
      characters: () => Object.keys(project().cast ?? {}),
      // 行を挿入したら即保存する（導入ガイドの「シナリオに追加済み」判定は保存済みファイルに対して行うため）
      insertLines: async (lines) => {
        if (!file() || editor().state.readOnly) return null;
        tools.layout.setSurface("desk");
        const line = tools.parts.insertAfterSelection(lines);
        // 保存失敗時は flushScript が通知を出す（エディタ上の挿入行は残し、導入ガイド上の表示は「未追加」のままにする）
        if (line !== null) await tools.script.flushScript().catch(() => undefined);
        return line;
      },
    },
  });
  const timeline = timelineView({
    file: () => file(),
    state: () => (file() ? editor().state : null),
    readOnly: () => editor().state.readOnly,
    speakers: () => project().speakers,
    replaceLines: (text, cursor) => {
      store.stage.driven = null;
      tools.undo.recordEdit("timeline", () => editor().replaceLines(text, cursor));
    },
    replaceInLine: (line, from, to, insert) => {
      store.stage.driven = null;
      tools.undo.recordEdit("timeline", () => editor().replaceInLine(line, from, to, insert));
    },
    setCursor: (line) => editor().gotoLine(line, false, true),
    goto: (line) => {
      const f = file();
      if (f) open(f, line);
    },
    flush: () => tools.script.flushScript(),
    cast: () => project().cast,
    muted: () => store.stage.controls.muted,
    key: (e) => handleKey(app, e),
    notify,
    ...(tools.env.playerUrl ? { playerUrl: tools.env.playerUrl } : {}),
  });
  // タイムラインとコメントは上部バーに常設せず、「その他の画面」メニューから開く（⌘+数字ショートカットも割り当てない）
  const reviews = reviewsView({
    list: () => store.reviews.peekList(),
    act: (action) => tools.reviews.act(action),
    author: () => store.reviews.peekList()?.author ?? "",
    text: (f) => tools.reviews.text(f),
    files: () => project().files,
    open: (f, line) => open(f, line),
    importFeedback: async (files) => {
      const r = await tools.api.importFeedback(files);
      store.reviews.setList(r.list);
      void dispatch({ type: "reviews/apply", reanchor: false });
      return r;
    },
    notify,
    setAuthor: (name) => dispatch({ type: "reviews/author", name }),
    shotUrl: (path) => tools.api.reviewShotUrl(path),
    // AI 連携インターフェースは後段で初期化する（画面が実際に描画される時点では初期化完了している）
    ai: () => reviewsAi(),
  });
  const trash = trashView({
    api: tools.api,
    notify,
    restored: () => {
      void dispatch({ type: "notice/clear-undo" });
      return dispatch({ type: "project/reload" });
    },
  });
  /** 指定ファイル・行範囲と所属シーンから AI 依頼ターゲットオブジェクトを組み立てる。 */
  const agentTarget = (f: string, from: number, to = from): AgentTarget => {
    const { state } = editor();
    const { doc } = state;
    const analysis = state.field(analysisField, false);
    const scene = analysis ? sceneAtLine(f, analysis.table, from) : sceneOf(f, doc.toString(), project().speakers, from);
    // 入力欄のターゲットチップに表示する抜粋（空行を除いた先頭最大3行、長すぎる場合は切り詰める）
    const lines: string[] = [];
    for (let l = from; l <= Math.min(to, doc.lines) && lines.length < 3; l++) {
      const s = doc.line(l).text.trim();
      if (s) lines.push(s);
    }
    const excerpt = lines.join(" / ").slice(0, 80);
    return { file: f, line: from, ...(to > from ? { to } : {}), ...(scene.includes("#") ? { label: scene.split("#")[1]! } : {}), ...(excerpt ? { excerpt } : {}) };
  };
  /** エディタの現在のカーソル行（範囲選択中はその選択行範囲）から AI 依頼ターゲットを返す。 */
  const cursorTarget = (): AgentTarget | null => {
    const f = file();
    if (!f) return null;
    const { state } = editor();
    const sel = state.selection.main;
    const from = state.doc.lineAt(sel.from).number;
    // 選択終端が行頭にある場合はその行を含めない（行単位選択時の末尾改行分を除外）
    const end = state.doc.lineAt(sel.to);
    const to = !sel.empty && sel.to === end.from && end.number > from ? end.number - 1 : end.number;
    return agentTarget(f, from, to);
  };
  /** 素材・キャラクター・画面パーツとCSS の各画面で現在選択中のアイテム（画面 ID → 選択アイテム）。 */
  const [things, setThings] = tools.owned(() => createSignal<Readonly<Record<string, ThingAskItem | null>>>({}));
  const setThing = (surface: string, item: ThingAskItem | null) => {
    if ((untrack(things)[surface] ?? null) !== item) setThings({ ...untrack(things), [surface]: item });
  };
  /** 右ペインの AI タブが開いているか（カーソル移動のたびに更新されるシェル状態から `rightTab === "ai"` の変化だけをメモ化して購読する）。 */
  const aiTabOpen = tools.owned(() => createMemo(() => store.shell.state().rightTab === "ai"));
  /** 「AI」タブのバッジ文字列（承認待ち件数＋未確認の完了依頼数。なければ `""`）。 */
  const aiBadge = tools.owned(() => createMemo(() => store.shell.state().tabBadges.agents ?? ""));
  /** 現在アクティブな画面 ID（シェル状態から `surface` の変化だけをメモ化して購読する）。 */
  const surfaceNow = tools.owned(() => createMemo(() => store.shell.state().surface));
  /** 相談モードで最後に選択したエージェント ID の保存値キャッシュ（同一値の重複書き込みを防ぐ）。 */
  let rememberedConsult = "";
  // AI 無効時はセッション自体を生成しない（バックグラウンド進捗イベントから通知やバッジが出ないようにするため）
  const agentsSrc: AgentsSource | null = !aiOn ? null : {
    api: tools.api,
    notify: (text, action) => tools.notify(text, action),
    openPlay: (query) => testPlay(app, query),
    // AI 会話パネルを表示する（通知の「開く」など）。右ペインの AI・「AI」タブ・サブ画面右の AI サイドパネルがすでに表示中ならそのまま維持し、
    // AI サイドパネル対応画面（コメント・チェック・フローチャート）ではその場でサイドパネルを開き、それ以外の画面では「AI」タブへ切り替える
    show: () => {
      const s = store.shell.peek();
      if (aiShowing(s)) return;
      if (AI_SIDE_SURFACES.has(s.surface)) tools.layout.toggleAi(true);
      else tools.layout.setAiWide(true);
    },
    // AI 関連設定は Studio 設定モーダル内に配置されている（セクション省略時は「エージェント」を開く）
    openSettings: (section) => void showStudioSettings(app, section ?? "agents"),
    // 他画面の右 AI サイドパネルから提案差分をシナリオ上で確認する。シナリオ画面へ遷移する（右 AI が開いていれば右ペインの AI タブもそのまま表示される）
    showScript: () => {
      if (store.shell.peek().surface !== "desk") tools.layout.setSurface("desk");
    },
    // 分割計画の担当範囲をフローチャート上で確認する（会話カードの「フローチャートで表示」）。フローチャート画面へ移り右側に AI を並べる
    openMap: () => {
      tools.layout.setSurface("map");
      tools.layout.toggleAi(true);
    },
    // 提案内の素材変更を素材画面で確認する（会話カードの「素材 N 件を確認」）
    openAssets: () => {
      tools.layout.toggleAi(false);
      tools.layout.setSurface("assets");
    },
    openCast: () => tools.layout.setSurface("cast"),
    // 画面パーツとCSS 画面のプレビューを選択中の提案 CSS で表示する（会話の確認カードの「CSS で表示」）。画面未初期化の場合は初期化完了後に適用する
    showCss: () => {
      tools.layout.setSurface("screens");
      if (showDraft) showDraft();
      else showDraftAsked = true;
    },
    // 現在アクティブな画面で選択されている素材・キャラクター・画面パーツ（入力欄の「現在の選択」ターゲット）
    thing: () => {
      const s = surfaceNow();
      return aiSelection(s) === "thing" ? (things()[s] ?? null) : null;
    },
    face: (who) => tools.look.face(who, "face-20"),
    color: (who) => tools.look.color(who),
    // 「キャラクターに聞く」の相手解決（キャラクター ID または台詞の話者名から検索。表示名と話者名の引き方はキャラクター画面と共通）
    character: (who) => {
      const p = project();
      const key = "id" in who ? (p.cast[who.id] ? who.id : null) : tools.look.castOf(who.speaker);
      const entry = key ? p.cast[key] : undefined;
      if (!key || !entry) return null;
      const display = castSpeaker(p.speakers, key, entry);
      const speakers = p.speakers.filter((s) => s === display || tools.look.castOf(s) === key);
      if (display && !speakers.includes(display)) speakers.unshift(display);
      return { id: key, name: display ?? key, speakers };
    },
    characters: () => {
      const p = project();
      return Object.entries(p.cast).map(([key, entry]) => {
        const display = castSpeaker(p.speakers, key, entry);
        const speakers = p.speakers.filter((s) => s === display || tools.look.castOf(s) === key);
        if (display && !speakers.includes(display)) speakers.unshift(display);
        return { id: key, name: display ?? key, speakers };
      });
    },
    sceneCharacters: (file, from, to) => {
      const p = project();
      const ids: string[] = [];
      const seen = new Set<string>();
      const add = (id: string | null | undefined) => {
        if (id && p.cast[id] && !seen.has(id)) {
          seen.add(id);
          ids.push(id);
        }
      };
      // 選択範囲内の行の話者を探す（現在開いているファイルなら編集中の本文から取得）
      const doc = store.file.name() === file ? store.file.script()?.doc : null;
      if (doc) {
        const lo = Math.max(1, from);
        const hi = Math.min(doc.lines, to);
        for (let ln = lo; ln <= hi; ln++) {
          const sp = speakerOf(doc.line(ln).text, p.speakers);
          if (sp) add(tools.look.castOf(sp));
        }
      }
      // その行の時点で立ち絵が表示されているキャラクターを探す
      const sprites = marksIn(tools.here.cachedTrack(file) ?? null, from, to).first?.sprites;
      if (sprites) {
        for (const id of Object.keys(sprites)) add(id);
      }
      // 同一シーン内の直前行で発話していたキャラクターを探す（最大30行遡る）
      if (doc) {
        const start = Math.min(doc.lines, from - 1);
        const limit = Math.max(1, start - 30);
        for (let ln = start; ln >= limit; ln--) {
          const text = doc.line(ln).text.trim();
          if (text.startsWith("*") || /^@(?:bg|scene-change)\b/.test(text)) break;
          const sp = speakerOf(text, p.speakers);
          if (sp) add(tools.look.castOf(sp));
        }
      }
      return ids;
    },
    // シナリオのカーソル位置情報（「キャラクターに聞く」のコンテキスト範囲用。他画面を表示中も最後の位置を保持）。選択範囲とカーソルをリアクティブ依存にする
    caret: () => {
      store.file.script();
      const f = store.file.name();
      const line = store.file.cursor();
      if (!f || line === null) return null;
      try {
        const ct = untrack(cursorTarget);
        const from = ct?.line ?? line;
        const to = ct?.to ?? from;
        return { file: f, cursor: line, from, to };
      } catch {
        // エディタ未マウント時は選択範囲もカーソル行と同一にする
        return { file: f, cursor: line, from: line, to: line };
      }
    },
    showHere: () => showAiHere(),
    badge: (text) => {
      store.shell.write((s) => {
        s.tabBadges = { ...s.tabBadges, agents: text };
      });
    },
    // 現在の選択対象（カーソル行・選択行・選択シーン）。選択変化に入力欄のターゲット表示が追従するようドキュメントと選択状態を依存にする
    cursor: () => {
      // 画面ごとの選択対象種別は model/agent-mode.ts の aiSelection に従う（シナリオ画面以外ではカーソル行を対象にしない）
      const from = aiSelection(surfaceNow());
      // フローチャート画面では選択中のシーンを対象にする（未選択なら対象なし）
      if (from === "scene") return mapScene();
      if (from !== "cursor") return null;
      store.file.script();
      if (!store.file.name()) return null;
      try {
        return untrack(cursorTarget);
      } catch {
        // エディタ未マウント時は対象なし
        return null;
      }
    },
    open: (f, line, only) => {
      tools.layout.setSurface("desk");
      if (!only) return open(f, line);
      void tools.script.open(f, line);
    },
    openFile: () => store.file.name(),
    scriptLanguage: () => project().language ?? "",
    assets: () => project().assets,
    assetUrl,
    ...(tools.env.mobile ? {} : { revealAsset: (kind: string, path: string) => void tools.api.revealAssetFile(kind, path).catch((e: unknown) => notify(errorText(e))) }),
    flush: () => tools.script.flushScript(),
    applyConsult: async ({ file, ...edit }, how, undone) => {
      try {
        takeUndo();
        // 提案の適用は現在アクティブな画面の ⌘Z 履歴に記録し、取り消し時も同じ画面の履歴から巻き戻す
        const where = surface();
        const r = await writer.apply(new Map([[file, [edit]]]));
        if (r.written.length === 0) {
          const reason = r.failed[0]?.reason;
          notify(reason === "readonly" ? S.agents.consulting.readonly : reason === "changed" ? S.agents.consulting.changed : S.agents.consulting.applyFailed);
          return false;
        }
        // 取り消しは通知トーストまたは提案行の「元に戻す」ボタンから実行する（別画面表示中はシナリオを開いていないため ⌘Z には頼らない）
        const op = takeUndo();
        const undo = op ? () => tools.undo.undoEntry(where, op) : undefined;
        // 巻き戻しに成功したら提案の適用済みマークも解除し、再適用できるようにする
        tools.notify(how === "replace" ? S.agents.consulting.appliedReplace : S.agents.consulting.appliedInsert, undo ? { label: S.assets.undo, run: () => void undo().then((ok) => ok && undone?.()) } : undefined);
        return undo ? { undo } : {};
      } catch (e) {
        notify(S.agents.failed(errorText(e)));
        return false;
      }
    },
    sceneRange: (file, label) => {
      const info = project().files.find((f) => f.file === file);
      return info ? sceneLines(info.labels, info.lines, label) : null;
    },
    lineCount: (f) => project().files.find((info) => info.file === f)?.lines ?? null,
    scenes: () =>
      project().files.flatMap((info) =>
        [...info.labels]
          .sort((a, b) => a.line - b.line)
          .map((l) => ({ file: info.file, label: l.name, ...(sceneLines(info.labels, info.lines, l.name) ?? { from: l.line, to: l.line }) })),
      ),
    mentions: async () => {
      const p = project();
      const items: MentionItem[] = [];
      // キャラクターと素材は「@ 対象を追加」から選択されたらピン留め対象に追加する（タグ表示とプロンプト添付テキストのみ。使用箇所検索は行わない）
      for (const [id, c] of Object.entries(p.cast)) {
        const name = c.speaker ?? id;
        const thing: ThingAskItem = { kind: "character", key: `character:${id}`, label: name, face: id, note: characterNote({ id, display: c.speaker ?? null, memo: "", says: [], lines: [] }), ref: { kind: "character", id, ...(name !== id ? { name } : {}) } };
        items.push({ group: "character", label: name, insert: name, note: S.agents.pane.mention.character, thing });
      }
      for (const [kind, files] of Object.entries(p.assets)) {
        for (const f of files) {
          const picture = ["backgrounds", "characters", "images"].includes(kind);
          const label = f.split("/").pop()!;
          const thing: ThingAskItem = { kind: "asset", key: `asset:${kind}/${f}`, label, ...(picture ? { thumb: assetUrl(kind, f), image: `${kind}/${f}` } : {}), note: assetNote({ path: `${kind}/${f}`, kind: S.assets.kinds[kind] ?? kind, info: "", uses: null, others: [] }), ref: { kind: "asset", path: `${kind}/${f}` } };
          items.push({ group: "asset", label, insert: `${kind}/${f}`, note: S.assets.kinds[kind] ?? kind, ...(picture ? { thumb: assetUrl(kind, f) } : {}), thing });
        }
      }
      for (const info of p.files) for (const l of info.labels) items.push({ group: "scene", label: `#${l.name}`, insert: `#${l.name}`, note: `${info.file}.lim`, scene: { file: info.file, label: l.name } });
      try {
        for (const v of await tools.api.variables()) items.push({ group: "variable", label: v.path, insert: v.path, note: S.agents.pane.mention.variable });
      } catch {
        // 変数定義の読み取りに失敗しても他の候補は返す
      }
      return items;
    },
    suggestions: async () => {
      const api = tools.api;
      const [importReport, check, comments, todos, coverage, stats] = await Promise.all([
        // インポートレポート（存在しない場合や未対応残件が 0 件なら提案に出さない）
        api.importReport().catch(() => null),
        // 取得失敗時は該当する提案のみスキップし、他の提案は表示する
        api.check().catch(() => null),
        // 取得失敗時は該当する提案をスキップする
        api.reviews().catch(() => null),
        api
          .studioState()
          .then((st) => api.search(todoSearch(withDirectionMemoWords(st.todoWords ?? [...DEFAULT_TODO_WORDS]))))
          // 取得失敗時は該当する提案をスキップする
          .catch(() => null),
        // 前回実行した全ルートテストの結果（未実行なら提案に出さない）
        api.lastCoverage().catch(() => null),
        // 表記ゆれ候補（取得失敗時は提案に出さない）
        api.stats().catch(() => null),
      ]);
      const out: ProjectSuggestion[] = [];
      if (importReport && importReport.count > 0) {
        out.push({ kind: "import", count: importReport.count, items: importReport.items.slice(0, 8), file: importReport.file });
      }
      const problems = (check?.diagnostics ?? []).filter((d) => (d.severity === "error" || d.severity === "warning") && !isSuggestion(d));
      if (problems.length > 0) out.push({ kind: "problems", count: problems.length, items: problems.slice(0, 8).map((d) => `${d.file}.lim:${d.line} ${d.message}`) });
      // 全ルートテストの未到達行（エンジンバージョンや設定変更で古い結果になっている場合は除外）
      const unreached = coverage && !coverage.outdated ? unreachedItems(coverage.files, 8) : { count: 0, items: [] };
      if (unreached.count > 0) out.push({ kind: "unreached", count: unreached.count, items: unreached.items });
      const open = (comments?.threads ?? []).filter((t) => !t.resolved);
      if (open.length > 0) out.push({ kind: "comments", count: open.length, items: open.slice(0, 8).map((t) => `${t.file}.lim:${t.line} ${t.comments.at(-1)?.body.split("\n")[0]?.slice(0, 80) ?? ""}`.trim()) });
      const items = todos ? todoItems(todos) : [];
      if (items.length > 0) out.push({ kind: "todos", count: items.length, items: items.slice(0, 8).map((i) => `${i.file}.lim:${i.line} ${i.word} ${i.text}`.trim()) });
      const variants = stats?.variants ?? [];
      if (variants.length > 0) out.push({ kind: "variants", count: variants.length, items: variantItems(variants, 8) });
      return out;
    },
    scriptLines: async (f) => {
      try {
        // 現在開いているファイルは編集中の本文を返す（ディスク保存前でも提案適用直後の行を表示するため）
        const text = f === file() ? editor().state.doc.toString() : (await tools.api.file(f)).text;
        return text.split("\n");
      } catch {
        // 読み取り失敗時は行プレビューを非表示にする
        return null;
      }
    },
    speakers: () => project().speakers,
    speakerColors: () => Object.fromEntries(Object.entries(project().cast).flatMap(([id, c]) => (c.color ? [[c.speaker ?? id, c.color]] : []))),
    references: async () => {
      try {
        return consultSettings(await tools.api.studioState()).references;
      } catch {
        // 読み取り失敗時は参照資料なしとして扱う
        return [];
      }
    },
    addReference: async (path) => {
      await tools.state.update((state) => {
        const list = state.aiReferences ?? [];
        if (list.includes(path) || list.length >= AI_REFERENCES_MAX) return;
        state.aiReferences = [...list, path];
      });
    },
    lastConsult: async () => (await tools.api.studioState()).aiConsult ?? null,
    rememberConsult: (pick) => {
      const key = JSON.stringify(pick);
      if (key === rememberedConsult) return;
      rememberedConsult = key;
      void tools.state
        .update((state) => {
          state.aiConsult = pick;
        })
        .catch(() => {
          // 保存失敗時も相談自体は妨げない（次回実行時に再度保存を試みる）
          rememberedConsult = "";
        });
    },
    recipes: async () => {
      try {
        return (await tools.api.studioState()).aiRecipes ?? [];
      } catch {
        // 読み取り失敗時は保存済みプロンプトなしとして扱う
        return [];
      }
    },
    saveRecipes: async (change) => {
      await tools.state.update((state) => {
        const next = change(state.aiRecipes ?? []);
        if (next.length > 0) state.aiRecipes = next;
        else delete state.aiRecipes;
      });
    },
    prefs: async () => {
      try {
        return prefsOf(await tools.api.studioState());
      } catch {
        // 読み取り失敗時は初期設定として開始する
        return { agents: {}, notifyOff: {}, references: [] };
      }
    },
    reviews: () => store.reviews.list()?.threads ?? [],
    resolveReviews: async (ids) => {
      // スレッド一覧が未取得の場合（起動直後や、閉じていた間に LAN スマホ側から反映された場合）は開発サーバーから取得する
      const list = store.reviews.peekList() ?? (await tools.api.reviews());
      for (const id of ids) {
        // すでに他所で解決済み・削除済みのコメントはスキップする
        if (!list.threads.some((t) => t.id === id && !t.resolved)) continue;
        // 更新に失敗した場合は解決完了扱いにせず例外を投げる（呼び出し側が次回状態同期時に再試行できるようにする）
        if (!(await tools.reviews.act({ kind: "resolve", id, resolved: true }))) throw new Error(S.reviews.failed(id));
      }
    },
    // 提案の反映を取り消した際、その反映で自動解決されたコメントを未解決に戻す（削除済みやすでに未解決のコメントは触らない）
    reopenReviews: async (ids) => {
      const list = store.reviews.peekList() ?? (await tools.api.reviews());
      for (const id of ids) {
        if (!list.threads.some((t) => t.id === id && t.resolved)) continue;
        if (!(await tools.reviews.act({ kind: "resolve", id, resolved: false }))) throw new Error(S.reviews.failed(id));
      }
    },
    // 反映通知の「変更履歴」ボタン（対象シナリオを開いてから変更履歴モーダルを表示する）
    openHistory: (file) => {
      void (async () => {
        if (file && store.file.peekName() !== file) await tools.script.open(file);
        if (store.shell.peek().surface !== "desk") tools.layout.setSurface("desk");
        await openHistory(app);
      })();
    },
    reviewShotUrl: (path) => tools.api.reviewShotUrl(path),
    commentAsks: async () => (await tools.api.studioState()).aiCommentAsks ?? {},
    saveCommentAsks: async (change) => {
      await tools.state.update((state) => {
        const next = change(state.aiCommentAsks ?? {});
        if (Object.keys(next).length > 0) state.aiCommentAsks = next;
        else delete state.aiCommentAsks;
      });
    },
    thingAsks: async () => (await tools.api.studioState()).aiThingAsks ?? {},
    saveThingAsks: async (change) => {
      await tools.state.update((state) => {
        const next = change(state.aiThingAsks ?? {});
        if (Object.keys(next).length > 0) state.aiThingAsks = next;
        else delete state.aiThingAsks;
      });
    },
    threadMeta: async () => (await tools.api.studioState()).aiThreadMeta ?? {},
    saveThreadMeta: async (change) => {
      await tools.state.update((state) => {
        const next = change(state.aiThreadMeta ?? {});
        if (Object.keys(next).length > 0) state.aiThreadMeta = next;
        else delete state.aiThreadMeta;
      });
    },
  };
  // 会話セッション状態（agents-session.tsx）は内部で memo と effect を持つため、ルート Owner スコープ下で生成する
  const agents: Agents | null = agentsSrc ? tools.owned(() => createAgents(agentsSrc)) : null;
  // シナリオ内のインライン差分（提案の変更を現在開いているシナリオ行に重ねて表示）。ドキュメント更新時のみ行を再計算する（カーソル移動や選択変更では再計算しない）
  const review = agents
    ? tools.owned(() => {
        const doc = createMemo(() => store.file.script()?.doc ?? null);
        const lines = createMemo(() => (doc() ? (untrack(() => store.file.script())?.field(analysisField, false)?.lines ?? null) : null));
        const made = createInlineReview({
          ses: agents.session,
          file: () => store.file.name(),
          touch: tools.env.touch,
          lines,
          cursor: () => store.file.cursor(),
          goto: (line) => editor().gotoLine(Math.min(line, editor().state.doc.lines), false),
          replace: (next, cursor) => editor().replaceLines(next.join("\n"), cursor),
          openHistory: () => void openHistory(app),
          preview: (read) => tools.here.blockDraft(read),
          showAi: () => showAiHere(),
          target: (from, to) => (file() ? agentTarget(file()!, from, to) : null),
        });
        // CodeMirror 側にも同じ差分デコレーションを反映する。ドキュメント更新のたびに再配置する（ファイルを開き直すと EditorState が再生成されるため）。
        // CodeMirror の更新トランザクション途中に発火する場合があるため、デコレーション適用は更新完了後に遅延させる
        let shownAt = 0;
        /** CodeMirror 上に差分デコレーションを配置済みか（未配置の間はキー入力ごとのクリアディスパッチを省略する）。 */
        let placed = false;
        createEffect(
          () => ({ marks: made.marks(), doc: doc(), reveal: made.reveal() }),
          (now) => {
            if (now.marks === null && !placed) return;
            queueMicrotask(() => {
              const ed = tools.script.editor;
              if (!ed || ed.state.doc !== now.doc) return;
              placed = now.marks !== null;
              const reveal = now.reveal && now.reveal.n !== shownAt ? now.reveal : null;
              if (reveal) shownAt = reveal.n;
              ed.setDraftMarks(now.marks, reveal?.key);
            });
          },
        );
        return made;
      })
    : null;
  // AI 入力欄にピン留めされた参照行（実線タグ）は、エディタ上で別の範囲を選択し直してもハイライトを維持する
  if (agents) {
    tools.owned(() => {
      const spans = createMemo(() => {
        const f = store.file.name();
        if (!f) return [];
        return agents.session.draft.pins().flatMap((p) => (p.kind === "place" && p.target.file === f && p.target.line !== undefined ? [{ from: p.target.line, to: p.target.to ?? p.target.line }] : []));
      });
      let placed = false;
      createEffect(
        () => ({ spans: spans(), doc: store.file.script()?.doc ?? null }),
        (now) => {
          if (now.spans.length === 0 && !placed) return;
          queueMicrotask(() => {
            const ed = tools.script.editor;
            if (!ed || ed.state.doc !== now.doc) return;
            placed = now.spans.length > 0;
            ed.setPinnedLines(now.spans);
          });
        },
      );
    });
  }
  /** 指定されたシナリオ位置（`at` 省略時はカーソル位置）を AI 依頼ターゲット形式に変換する。 */
  const consultTarget = (at?: { file?: string; from?: number; to?: number; label?: string }): AgentTarget | null => {
    const f = at?.file ?? file();
    // 位置指定がない場合は現在の画面に応じた選択対象を使う（シナリオ画面ならカーソル行、フローチャートなら選択シーン、それ以外は対象なし）
    if (!at || !f) {
      const from = aiSelection(store.shell.peek().surface);
      return from === "cursor" ? cursorTarget() : from === "scene" ? untrack(mapScene) : null;
    }
    if (at.label !== undefined && at.from === undefined) return { file: f, ...(at.label ? { label: at.label } : {}) };
    // 現在開いていないファイルの行（未到達行や表記ゆれ指摘など）は、エディタ本文を読まずプロジェクトのラベル情報から所属シーンを引く
    if (f !== file()) {
      const from = at.from ?? 1;
      const label = [...(project().files.find((info) => info.file === f)?.labels ?? [])].filter((l) => l.line <= from).sort((a, b) => a.line - b.line).at(-1)?.name;
      return { file: f, line: from, ...(at.to && at.to > from ? { to: at.to } : {}), ...(label ? { label } : {}) };
    }
    return agentTarget(f, at.from ?? 1, at.to);
  };
  // LAN 接続でも通常の AI タブを使用するため、旧来の閲覧専用ビューは無効化する
  const phoneAgents = !phoneAgentsShown(env, tools.state.aiEnabled)
    ? null
    : phoneAgentsView({
        api: tools.api,
        notify: (text, action) => tools.notify(text, action),
        show: () => tools.layout.setSurface("phone-agents"),
        // モバイル下部バー「その他」のバッジ更新（承認待ち件数＋未確認の完了依頼数）
        badge: (text) => {
          store.shell.write((s) => {
            s.tabBadges = { ...s.tabBadges, "phone-agents": text };
          });
        },
        // 指定行が属するシーン名を返す（その行以前にある最も近いラベル）
        sceneName: (file, line) => project().files.find((f) => f.file === file)?.labels.filter((l) => l.line <= line).sort((a, b) => a.line - b.line).at(-1)?.name,
        speakers: () => project().speakers,
        speakerColors: () => Object.fromEntries(Object.entries(project().cast).flatMap(([id, c]) => (c.color ? [[c.speaker ?? id, c.color]] : []))),
      });
  // 定期実行（AI 有効時のみ。スケジューラは Studio を開いている間だけ動作し、開発サーバー側は実行処理と重複実行の排他制御のみを担う）
  const routines = !aiOn || !agents || env.lan ? null : tools.owned(() => {
    const store = createRoutineStore({ api: tools.api, update: (change) => tools.state.update(change), notify });
    const clock = createRoutineClock({
      routines: store.routines,
      last: store.lastAt,
      run: (id, trigger) => store.run(id, trigger),
      hidden: () => typeof document !== "undefined" && document.visibilityState === "hidden",
    });
    // 保存済みスケジュールと最終実行時刻を読み終えてからタイマーを開始する（読み込み前に tick すると実行済みジョブを再実行してしまうため）
    void store.load().then(() => clock.tick());
    const timer = setInterval(() => clock.tick(), 30_000);
    const onVisibility = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") clock.tick();
    };
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
    const unwritten = tools.api.onWritten(() => clock.saved());
    // 実行完了時の通知（指摘あり・問題なし・失敗の各ケースで定期実行ごとの通知設定に従う）
    const unfinished = store.onFinished((run) => {
      const routine = store.routines().find((r) => r.id === run.routine);
      if (!routine) return;
      const n = run.findings.filter((f) => !store.ignored().has(f.id)).length;
      const open = { label: S.agents.routines.notice.open, run: () => showCheck("routines") };
      if (run.status === "failed") tools.notify(S.agents.routines.notice.failed(run.name), open);
      else if (n > 0 && routine.notify.found) tools.notify(S.agents.routines.notice.found(run.name, n), open);
      else if (n === 0 && routine.notify.clean) tools.notify(run.status === "partial"
        ? `${run.name}  ${S.agents.routines.history.partial}` : S.agents.routines.notice.clean(run.name), open);
    });
    onCleanup(() => {
      clearInterval(timer);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
      unwritten();
      unfinished();
    });
    return { store, clock };
  });
  // AI テストプレイ（AI 有効時のみ。実行とログ記録は開発サーバーが担い、完了時に通知を出す）
  const playtests = !aiOn || !agents ? null : tools.owned(() => {
    const store = createPlaytestStore({ api: tools.api, notify });
    // 起動時点で実行中のジョブ（別ウィンドウから開始されたものなど）も完了まで追跡する
    void store.load();
    // シナリオ保存時に記録を再読み込みする（編集された行の反応ステータス更新と行番号追従のため）
    const unwritten = tools.api.onWritten(() => store.reread());
    const unfinished = store.onFinished((run) => {
      // ユーザー自身がキャンセルした実行は完了通知を出さない
      if (run.status === "cancelled") return;
      const open = {
        label: S.agents.playtest.notice.open,
        run: () => {
          store.select(run.id);
          showCheck("playtest");
        },
      };
      if (run.status === "failed") tools.notify(S.agents.playtest.notice.failed, open);
      else if (run.status === "loop") tools.notify(S.agents.playtest.notice.loop, open);
      else tools.notify(S.agents.playtest.notice.done(run.findings), open);
    });
    onCleanup(() => {
      unwritten();
      unfinished();
    });
    return store;
  });
  /** チェック画面の現在のサブタブ（問題 / 定期実行 / AI テストプレイ。後者2つは AI 有効時のみ利用可能）。 */
  const [checkTab, setCheckTab] = tools.owned(() => createSignal<CheckTab>("problems"));
  /** チェック画面を指定サブタブで開く（定期実行・テストプレイ完了通知や ⌘K から使用）。 */
  const showCheck = (tab: CheckTab) => {
    setCheckTab((tab === "routines" && !routines) || (tab === "playtest" && !playtests) ? "problems" : tab);
    tools.layout.setSurface("check");
  };
  /** チェック画面内の「定期実行」サブタブへ渡すデータソース（AI 無効時は `null`）。 */
  const routinesSource: AgentRoutinesSource | null = !routines || !agents
    ? null
    : {
        store: routines.store,
        agents: async () => (await tools.api.agents()).agents,
        agentOptions: (id) => tools.api.agentOptions(id),
        notify,
        // 指摘項目から「AI で修正」「AI に相談」を開く。チェック画面右側の AI パネルを表示し、該当指摘を対象にした入力欄へフォーカスする
        ask: (items, kind) => screens.askProblems(items, kind),
        open: (f, line) => {
          tools.layout.setSurface("desk");
          open(f, line);
        },
        saveAt: () => routines.clock.saveAt(),
        speakers: () => project().speakers,
      };
  /** シナリオ画面の右ペイン「詳細」タブを表示する（別タブ選択中なら詳細へ切り替え、ペインが閉じていれば開く）。 */
  const showDetail = () => {
    const s = store.shell.peek();
    if (s.rightTab !== "detail") tools.layout.setRightTab("detail");
    if (s.closed.includes("right")) tools.layout.togglePanel("right");
  };
  /** チェック画面内の「AI テストプレイ」サブタブへ渡すデータソース（AI 無効時は `null`）。 */
  const playtestSource: PlaytestSource | null = !playtests || !agents
    ? null
    : {
        store: playtests,
        priorKnowledge: !tools.env.mobile && new URLSearchParams(location.search).get("lan") !== "1",
        agents: async () => (await tools.api.agents()).agents,
        notify,
        // 指摘項目から「AI で修正」「AI に相談」を開く。チェック画面右側の AI パネルを表示し、該当指摘を対象にした入力欄へフォーカスする
        ask: (items, kind) => screens.askProblems(items, kind),
        open: (f, line, detail) => {
          tools.layout.setSurface("desk");
          if (!detail || !playtestMarks) return open(f, line);
          // 指摘箇所を開く際は、ファイルオープン完了後に右ペイン「詳細」タブで該当行の反応を表示する（オープン失敗時は open 側が通知する）
          tools.script.open(f, line).then(
            () => playtestMarks.reveal(line),
            () => undefined,
          );
        },
        files: () => project().files.map((f) => f.file),
        labels: (f) => project().files.find((info) => info.file === f)?.labels ?? [],
        speakerColor: (name) => Object.entries(project().cast).find(([id, c]) => (c.speaker ?? id) === name)?.[1].color ?? null,
        marks: () => playtests.marks(),
        setMarks: (id) => playtests.setMarks(id),
        openSettings: () => void showStudioSettings(app, "agents"),
        // プレイ軌跡のリプレイ表示（既読順リスト上部。プレビューペインと同じプレイヤー URL でステージを描画する）
        watch: {
          playerUrl: () => tools.env.playerUrl ?? defaultPlayerUrl(),
          screen: () => project().screen,
          scene: (id, index) => tools.api.playtestScene(id, index),
        },
        // エンディングが定義されているノード一覧を取得する（タイトルがあれば併記）
        endings: async () =>
          (await tools.api.map()).nodes.flatMap((n) => {
            if (!n.ending) return [];
            // タイトルまたはエンディング種別名（BAD END など）を添えて識別しやすくする
            const name = n.ending.title || endingKindLabel(n.ending.kind);
            return [{ id: n.id, label: name ? `${n.id}（${name}）` : n.id }];
          }),
      };
  /** シナリオエディタ内の AI テストプレイ反応マーカーのデータソース（AI 無効時は `null`）。 */
  const playtestMarks: PlaytestMarksSource | null = !playtests
    ? null
    : tools.owned(() =>
        createPlaytestMarks({
          store: playtests,
          editor: () => tools.script.editor ?? null,
          file: () => store.file.name(),
          cursor: () => store.file.cursor(),
          marksRev: () => store.file.marksRev(),
          lineChanged: () => tools.marks.lineChanged(),
          select: (line) => tools.script.editor?.gotoLine(line, false),
          showDetail,
          showRecord: () => showCheck("playtest"),
          // 反応マーカーから「AI で修正」「AI に相談」を開く。シナリオ画面右ペインの AI タブを表示し、該当反応を対象にした入力欄へフォーカスする
          ask: (items, kind) => screens.askProblems(items, kind),
        }),
      );
  // ---- フローチャート画面の AI 連携 ----
  /** 指定ファイル内のラベル一覧（各シーンの開始行）を返す。 */
  const labelsOf = (f: string) => project().files.find((info) => info.file === f)?.labels ?? [];
  /** 提案ごとのシーン別変更行数キャッシュ（キーは「提案 ID・ファイル・更新タイムスタンプ」、読み込み完了分のみ保持）。 */
  const [draftCounts, setDraftCounts] = tools.owned(() => createSignal<ReadonlyMap<string, ReadonlyMap<string, number>>>(new Map()));
  /** シーンごとの AI 提案マーカー（実行中タスクと確認待ち変更件数）。フローチャートのノードカードと上部バーが参照する。 */
  const sceneAiMarks = !agents
    ? null
    : tools.owned(() => {
        const ses = agents.session;
        /** 確認待ちの提案一覧と各提案が変更したシナリオファイル群（差分を取得してシーン単位に変更数を集計する）。 */
        const reviewing = createMemo(() =>
          ses
            .threads()
            .flatMap((th) => th.turns.at(-1)!.list)
            .filter((t) => needsReview(t) && !!t.workcopy && !t.plan)
            .flatMap((t) => ses.scenarioChanges(t).map((f) => ({ key: `${t.id}\u0001${f}\u0001${t.updated}`, id: t.id, file: f }))),
        );
        const pending = new Set<string>();
        // 未取得の差分を取得して集計する（確認待ちでなくなった提案のキャッシュは破棄する）
        createEffect(reviewing, (list) => {
          const have = untrack(draftCounts);
          const scenario = untrack(() => ses.state()?.scenario ?? "scenario");
          if ([...have.keys()].some((k) => !list.some((x) => x.key === k))) setDraftCounts(new Map([...have].filter(([k]) => list.some((x) => x.key === k))));
          for (const x of list) {
            if (have.has(x.key) || pending.has(x.key)) continue;
            pending.add(x.key);
            void tools.api
              .agentDiff(x.id, `${scenario}/${x.file}.lim`)
              .then((p) => {
                const base = (p.taken ?? p.base ?? "").split("\n");
                setDraftCounts(new Map([...untrack(draftCounts), [x.key, changesByScene(x.file, base, (p.theirs ?? "").split("\n"), labelsOf(x.file))]]));
              })
              // 差分取得に失敗した提案は件数表示をスキップする
              .catch(() => undefined)
              .finally(() => pending.delete(x.key));
          }
        });
        return createMemo(() => {
          const out = new Map<string, SceneAiMark>();
          const put = (id: string, change: (m: SceneAiMark) => void) => {
            const m = out.get(id) ?? {};
            change(m);
            out.set(id, m);
          };
          for (const counts of draftCounts().values()) for (const [id, n] of counts) put(id, (m) => (m.changes = (m.changes ?? 0) + n));
          for (const th of ses.threads()) {
            const list = th.turns.at(-1)!.list;
            list.forEach((t, i) => {
              if (!ACTIVE.has(t.status) || t.plan) return;
              const id = targetScene(t.target, t.target ? labelsOf(t.target.file) : []);
              if (!id || out.get(id)?.working) return;
              const who = whoOf(t, ses.hiddenTurn(th.turns.at(-1)!), i);
              put(id, (m) => (m.working = { text: S.agents.pane.caseState(list.length > 1 ? who.letter : who.name, S.agents.status[t.status] ?? S.agents.status.running!), hue: who.hue }));
            });
          }
          return out;
        });
      });
  /** 現在開いている依頼が分割計画の場合、シーンごとの担当サブタスクと進行状態を返す（フローチャートのノードカードと凡例に表示）。 */
  const mapPlan = !agents
    ? null
    : tools.owned(() =>
        createMemo((): MapPlan | null => {
          const ses = agents.session;
          const parent = ses.planOf();
          const th = ses.thread();
          if (!parent || !th) return null;
          const views = jobViews(parent, planChildren(th, parent), agentsSrc!.scenes());
          // タスク分割中（サブタスク未確定）の間は担当表示を出さない
          if (views.length === 0) return null;
          const p = S.agents.plan;
          const scenes = new Map<string, MapPlanScene>();
          for (const v of views) {
            const running = v.state === "running" || v.state === "approval";
            const id = v.child?.agent.id ?? v.job.agent?.id ?? parent.agent.id;
            const note = v.delta ? p.delta(v.delta.added, v.delta.removed) : v.waitingFor.length > 0 && v.state === "waiting" ? p.after(v.waitingFor.map((n) => p.jobNo(n + 1)).join(p.sep)) : undefined;
            const mark: MapPlanScene = { text: p.jobState(v.index + 1, p.state[v.state] ?? v.state), hue: v.child ? hue(id) : null, running, look: v.state === "ready" ? "ac" : "plain", ...(note ? { note } : {}) };
            const file = v.job.scope.file;
            // サブタスクの担当シーン一覧（ファイル全体が担当範囲なら、そのファイル内の全シーンを対象とする）
            const ids = v.job.scope.scenes?.length ? v.job.scope.scenes.map((label) => `${file}#${label}`) : [file, ...labelsOf(file).map((l) => `${file}#${l.name}`)];
            for (const sid of ids) if (!scenes.has(sid)) scenes.set(sid, mark);
          }
          return { legend: views.map((v) => ({ no: v.index + 1, hue: v.child ? hue(v.child.agent.id) : null })), scenes };
        }),
      );
  /** シーンごとの未解決レビューコメント件数マップ（キーはシーンノード ID）。 */
  const sceneComments = tools.owned(() =>
    createMemo(() => {
      const out = new Map<string, number>();
      for (const t of store.reviews.list()?.threads ?? []) {
        if (t.resolved) continue;
        const id = sceneIdAt(t.file, labelsOf(t.file), t.line);
        out.set(id, (out.get(id) ?? 0) + 1);
      }
      return out;
    }),
  );
  /** フローチャート上で選択中のシーン（AI 入力欄の対象および右 AI パネルの「このシーンの依頼」絞り込みに使用。未選択時は `null`）。 */
  const [mapScene, setMapScene] = tools.owned(() => createSignal<AgentTarget | null>(null));
  /**
   * 確認待ち提案によるフローチャート構造の差分（作業コピーのマップ比較。フローチャート上に「案 A が追加」カードと破線エッジを描画する）。
   * フローチャート初回描画時に初期化し、シナリオを変更した確認待ち提案（ファイルの追加・削除を含む）について最新6件まで開発サーバーから取得する。
   */
  const mapDraftsOf = (ses: NonNullable<typeof agents>["session"]): (() => MapDraft[]) =>
    tools.owned(() => {
      const [maps, setMaps] = createSignal<ReadonlyMap<string, AgentDraftMap>>(new Map());
      const wanted = createMemo(() => {
        const dir = `${ses.state()?.scenario ?? "scenario"}/`;
        return ses
          .threads()
          .flatMap((th) => {
            const turn = th.turns.at(-1)!;
            return turn.list.map((t, i) => ({ t, who: whoOf(t, ses.hiddenTurn(turn), i) }));
          })
          // 分割計画の親タスク（マージ結果）は除外し、各サブタスクの提案単位で表示する
          .filter(({ t }) => needsReview(t) && !!t.workcopy && !t.plan && t.changes.some((c) => c.path.startsWith(dir) && c.path.endsWith(".lim")))
          .slice(0, 6)
          .map(({ t, who }) => ({ key: `${t.id}\u0001${t.updated}`, id: t.id, letter: who.letter, hue: who.hue }));
      });
      const pending = new Set<string>();
      createEffect(wanted, (list) => {
        const have = untrack(maps);
        if ([...have.keys()].some((k) => !list.some((x) => x.key === k))) setMaps(new Map([...have].filter(([k]) => list.some((x) => x.key === k))));
        for (const x of list) {
          if (have.has(x.key) || pending.has(x.key)) continue;
          pending.add(x.key);
          void tools.api
            .agentDraftMap(x.id)
            .then((m) => setMaps(new Map([...untrack(maps), [x.key, m]])))
            // 取得失敗時はその提案の追加ノードカードを表示しない
            .catch(() => undefined)
            .finally(() => pending.delete(x.key));
        }
      });
      return createMemo(() =>
        wanted().flatMap((x): MapDraft[] => {
          const m = maps().get(x.key);
          // フローチャート構造に変化がない提案（本文修正のみ）は除外する
          return m && m.added.length + m.removed.length + m.edges.length + m.cut.length > 0 ? [{ task: x.id, letter: x.letter, hue: x.hue, map: m }] : [];
        }),
      );
    });
  let mapAiMade: MapAi | null | undefined;
  const mapAi = (): MapAi | null => {
    if (mapAiMade !== undefined) return mapAiMade;
    const ses = agents?.session;
    const drafts = ses ? mapDraftsOf(ses) : null;
    mapAiMade = !ses
      ? null
      : {
          drafts: () => drafts!(),
          // 追加ノードカードの「依頼を開く」: 該当提案の依頼を AI 会話パネルで開く
          openDraft: (task) => {
            showAiHere();
            ses.open(task);
          },
          // 追加ノードカードの「シナリオで表示」: 該当提案を選択して対象シナリオを開き、インライン差分を表示する
          showDraft: (task, file) => {
            const t = untrack(() => ses.state()?.tasks.find((x) => x.id === task));
            if (!t) return;
            ses.openThread(threadOf(t));
            ses.showInline(t, file);
          },
          // 選択中シーンを対象にした相談入力欄へフォーカスする（対象はシーン選択の変更に追従する）
          consult: () => {
            const target = untrack(mapScene);
            if (!agents || !target) return;
            showAiHere();
            agents.consult(target);
          },
          select: (scene) => {
            // ファイル先頭の無名シーン（ラベルなし）は、最初のラベル行の直前までを対象範囲とする
            const first = scene && !scene.label ? [...labelsOf(scene.file)].sort((a, b) => a.line - b.line)[0] : undefined;
            const total = scene ? (project().files.find((f) => f.file === scene.file)?.lines ?? 1) : 1;
            setMapScene(!scene ? null : scene.label ? { file: scene.file, label: scene.label } : { file: scene.file, line: 1, to: Math.max(1, (first?.line ?? total + 1) - 1) });
            ses.setScene(scene ? { title: S.map.sceneRequests, match: (target) => targetsScene(target, scene, labelsOf(scene.file)) } : null);
          },
          marks: () => sceneAiMarks!(),
          plan: () => mapPlan!(),
          sideOpen: () => store.shell.state().rightTab === "ai",
          side: () => aiSide("map"),
        };
    return mapAiMade;
  };
  /** 素材画面向け AI 連携インターフェース（AI 無効時は `null`。初回アクセス時に遅延生成）。 */
  let assetsAiMade: AssetsAi | null | undefined;
  const assetsAi = (): AssetsAi | null => {
    if (assetsAiMade !== undefined) return assetsAiMade;
    const ses = agents?.session;
    if (!ses) return (assetsAiMade = null);
    /** 素材変更をレビュー中の提案状態。 */
    const review = tools.owned(() =>
      createMemo((): AssetReview | null => {
        const r = ses.assetReview();
        if (!r) return null;
        const task = r.task;
        return {
          id: task.id,
          title: r.title,
          letter: r.letter,
          hue: r.hue,
          scenario: r.scenario,
          state: ses.assetState,
          url: (path, stamp) => tools.api.agentAssetUrl(task.id, path, stamp),
          close: () => ses.closeAssetReview(),
          showScenario: () => ses.showInline(task),
          openAsk: () => {
            agentsSrc!.show();
            if (r.thread) ses.openThread(r.thread);
            ses.setSelCase(task.id);
          },
          // 提案の作業コピーを使って、該当素材を参照しているシナリオ行から別ウィンドウでテストプレイする
          play: task.workcopy
            ? (file, line) => void playDraft({ api: tools.api, notify: (text) => tools.notify(text), openPlay: (query) => testPlay(app, query) }, task, { file, ...(line !== undefined ? { line } : {}) })
            : null,
        };
      }),
    );
    assetsAiMade = {
      review,
      open: aiTabOpen,
      setOpen: (on) => tools.layout.toggleAi(on),
      column: () => AiColumn({ ses, where: "assets" }),
      tools: () => AiSideTools({ ses, expand: () => tools.layout.setAiWide(true) }),
      badge: aiBadge,
      select: (item) => setThing("assets", item),
      // 選択した素材を対象にセットして右側の AI 相談入力欄を開く
      consult: (item) => {
        showAiHere();
        ses.askThing(item);
      },
      // 差し替え用の添付ファイルと依頼下書きをセットして AI パネルを開く
      replaceAsset: (input) => {
        showAiHere();
        ses.prepareTask(input);
      },
    };
    return assetsAiMade;
  };
  /** キャラクター画面向け AI 連携インターフェース（AI 無効時は `null`。初回アクセス時に遅延生成）。 */
  let castAiMade: CastAi | null | undefined;
  const castAi = (): CastAi | null => {
    if (castAiMade !== undefined) return castAiMade;
    const ses = agents?.session;
    castAiMade = !ses
      ? null
      : {
          sideOpen: aiTabOpen,
          side: () => aiSide("cast"),
          select: (item) => setThing("cast", item),
          // 指定キャラクターとの対話入力を送信前の状態で開く（右 AI パネルを表示。コンテキストは台詞とメモに限定）
          ask: (id) => {
            const who = agentsSrc?.character?.({ id }) ?? null;
            if (!who) return false;
            showAiHere();
            ses.character.start(who);
            return true;
          },
          // 立ち絵画像を添付し、命名・配置・位置合わせ・cast.json 設定を行う依頼下書きをセットして右 AI パネルを開く
          importVariants: (input) => {
            showAiHere();
            ses.prepareTask(input);
          },
        };
    return castAiMade;
  };
  /** 画面パーツとCSS 画面が登録する「プレビューに提案 CSS を適用する」コールバック（画面未生成時は `null`）と、生成前の適用要求フラグ。 */
  let showDraft: (() => void) | null = null;
  let showDraftAsked = false;
  /** 画面パーツとCSS 画面向け AI 連携インターフェース（AI 無効時は `null`。初回アクセス時に遅延生成）。 */
  let screensAiMade: ScreensAi | null | undefined;
  const screensAi = (): ScreensAi | null => {
    if (screensAiMade !== undefined) return screensAiMade;
    const ses = agents?.session;
    screensAiMade = !ses
      ? null
      : {
          open: aiTabOpen,
          setOpen: (on) => tools.layout.toggleAi(on),
          column: () => AiColumn({ ses, where: "screens" }),
          tools: () => AiSideTools({ ses, expand: () => tools.layout.setAiWide(true) }),
          badge: aiBadge,
          select: (item) => setThing("screens", item),
          // 現在開いている依頼の選択中提案が CSS または liminalia.json を変更しており確認待ちであれば、プレビューに適用可能とする
          draft: tools.owned(() =>
            createMemo(() => {
              const t = ses.current();
              if (!t || !needsReview(t)) return null;
              const files = t.changes.filter((c) => c.kind !== "deleted" && (c.path.endsWith(".css") || c.path === "liminalia.json")).map((c) => c.path);
              if (files.length === 0) return null;
              const turn = ses.currentTurn();
              const who = whoOf(t, turn ? ses.hiddenTurn(turn) : false, ses.indexIn(t));
              return { id: t.id, stamp: t.updated, letter: who.letter, hue: who.hue, files };
            }),
          ),
          draftFile: (id, path) => tools.api.agentDiff(id, path),
          onShowDraft: (run) => {
            showDraft = run;
            if (!showDraftAsked) return;
            showDraftAsked = false;
            // 画面コンポーネント生成中（Owner スコープ内）は store に書き込めないため、マウント完了後に実行する
            setTimeout(run);
          },
        };
    return screensAiMade;
  };
  /** コメント画面向け AI 連携インターフェース（AI 無効時は `null`。初回アクセス時に遅延生成）。 */
  let reviewsAiMade: ReviewsAi | null | undefined;
  const reviewsAi = (): ReviewsAi | null => {
    if (reviewsAiMade !== undefined) return reviewsAiMade;
    const ses = agents?.session;
    reviewsAiMade = !ses
      ? null
      : {
          fix: (ids) => screens.fixReviews(ids),
          askOf: (id) => {
            const th = ses.askOfReview(id);
            if (!th) return null;
            const turn = th.turns.at(-1)!;
            const runner = turn.list.find((t) => ACTIVE.has(t.status)) ?? turn.list[0]!;
            return { thread: th.id, text: metaText(statusOf(th)), hue: ses.hiddenTurn(turn) ? BLIND_HUE : hue(runner.agent.id) };
          },
          openAsk: (thread) => {
            showAiHere();
            ses.openThread(thread);
          },
          sideOpen: () => store.shell.state().rightTab === "ai",
          side: () => aiSide("reviews"),
        };
    return reviewsAiMade;
  };
  /** サブ画面右側に配置する AI サイドパネル（右ペインの AI と同じ会話を共有。AI 無効時は `null`）。 */
  const aiSide = (where: string) => (agents ? AiSide({ ses: agents.session, where, expand: () => tools.layout.setAiWide(true), close: () => tools.layout.toggleAi(false) }) : null);
  /** 現在の画面で AI 会話パネルを表示する。すでに「AI」タブにいる場合はレイアウトを変えず、モバイル版では AI タブへ切り替える。 */
  const showAiHere = () => {
    if (tools.mobile) {
      tools.mobile.show("ai");
      return;
    }
    const s = store.shell.peek();
    if (s.surface === "desk" && s.aiWide) return;
    tools.layout.toggleAi(true);
  };
  const screens: ScreenTools = {
    selectCast: (who, appearance) => {
      tools.layout.setSurface("cast");
      chars.select(who, appearance);
    },
    showHeavyAssets: () => {
      tools.layout.setSurface("assets");
      assets.showHeavy();
    },
    openEndings: () => {
      endingsWanted = true;
      tools.layout.setSurface("map");
    },
    reviews,
    consultAgents: (at, ask) => {
      if (!agents) return;
      const target = consultTarget(at);
      if (tools.mobile) tools.mobile.show("ai");
      else tools.layout.setAiWide(true);
      agents.consult(target, ask);
    },
    // プレビューで選択した要素から「エージェントで開く」を実行。該当行をピン留め対象に追加し、要素情報とコンテキストを依頼に添付する
    pickedAgents: (picked, ask) => {
      if (!agents) return;
      if (tools.mobile) tools.mobile.show("ai");
      else tools.layout.setAiWide(true);
      agents.session.pickedTarget(picked, ask);
    },
    // 「この場所を AI に相談」（⌥⌘A・ヘッダーボタン・右クリック・⌘K）。右ペインの AI を開き、指定位置を対象にした新規依頼入力欄へフォーカスする
    consultHere: (at, ask) => {
      if (!agents) return;
      const target = at === null ? null : consultTarget(at);
      showAiHere();
      agents.consult(target, ask);
      // 明示的に対象なし（null）が渡された場合は、現在の選択対象もクリアする
      if (at === null) agents.session.draft.setTarget(null);
    },
    // クイック相談アクション（⌘K）。現在の選択範囲を対象に右ペインの AI から即時送信する
    operateHere: (action) => {
      if (!agents) return;
      const ses = agents.session;
      showAiHere();
      const d = ses.draft;
      // 選択中エージェント数は取得済み一覧と照合して数えるため、AI パネル未初期化の場合は読み込み完了を待ってから判定する
      void ses.ready().then(() => {
        if (d.count() === 0) return notify(S.agents.pane.needAgent);
        // 対象は現在の選択のみ（ピン留めしない）。未送信のまま残っていたピン留め対象（素材・コメント・問題など）はクリアする
        d.clearPins();
        ses.newRequest();
        d.operate(action);
      });
    },
    // ⌘K から入力された自然言語の依頼・相談をそのまま送信する
    submitHere: (at, ask) => {
      if (!agents) return;
      const ses = agents.session;
      const target = at === null ? null : consultTarget(at);
      showAiHere();
      const d = ses.draft;
      void ses.ready().then(() => {
        if (d.count() === 0) return notify(S.agents.pane.needAgent);
        agents.consult(target, ask);
        if (at === null) d.setTarget(null);
        d.submit();
      });
    },
    // コメントから「AI で修正」を開く。現在の画面で AI パネルを表示し、該当コメントを対象にした依頼入力欄へフォーカスする（送信はユーザーが行う）
    fixReviews: (ids) => {
      if (!agents) return;
      showAiHere();
      agents.session.askComments(ids);
    },
    // テストプレイウィンドウからの「AI で修正」通知。入力欄が未使用ならコメントからの「AI で修正」と同様にセットする。
    // すでに対象コメント一覧が開いている場合（連続で「AI で修正」を押したときなど）は未チェック状態で末尾に追加する（送信内容は変えない）。
    // 別の下書き（相談テキストなど）を入力中の場合は入力欄を書き換えず、通知トーストのボタン押下時にセットする
    offerReviews: (ids) => {
      if (!agents) return;
      if (agents.session.composerIdle()) {
        showAiHere();
        agents.session.askComments(ids);
      } else if (!agents.session.listComments(ids)) tools.notify(S.reviews.testPlay.offered, { label: S.reviews.fix, run: () => screens.fixReviews(ids) });
    },
    // チェックの問題・定期実行の指摘から AI パネルを開き、該当項目を対象にした入力欄へフォーカスする（送信はユーザーが行う）
    askProblems: (items, kind, prompt) => {
      if (!agents) return;
      showAiHere();
      agents.session.askProblems(items, kind, prompt);
    },
    fixImport: async (fallback) => {
      if (!agents) return;
      showAiHere();
      const [, report] = await Promise.all([
        agents.session.ready(),
        tools.api.importReport().catch(() => {
          // レポート取得に失敗した場合は引数で渡されたフォールバック残件（なければ空）から下書きを組み立てる
          return null;
        }),
      ]);
      const file = report?.file ?? fallback?.file ?? "import-report.md";
      const useReport = report && (report.count > 0 || !fallback);
      const count = useReport ? report.count : (fallback?.count ?? 0);
      const items = useReport ? report.items.slice(0, 8) : [...(fallback?.items ?? [])].slice(0, 8);
      agents.session.draft.clearPins();
      agents.session.draft.setTarget(null);
      agents.session.prepareTask({ prompt: suggestionPrompt({ kind: "import", count, items, file }) });
    },
    importAssetsWithAi: (input) => {
      if (!agents) return;
      showAiHere();
      agents.session.prepareTask(input);
    },
    aiSide,
    checkTab: () => {
      const tab = checkTab();
      return (tab === "routines" && !routinesSource) || (tab === "playtest" && !playtestSource) ? "problems" : tab;
    },
    setCheckTab: (tab) => void setCheckTab(tab),
    showCheck,
    routines: routinesSource,
    playtests: playtestSource,
    playtestMarks,
    // 「キャラクターに聞く」の相手解決（台詞の話者名からキャラクターを引く。キャラクター画面と同じ解決ロジック）
    characterAt: (text) => {
      const speaker = speakerOf(text, project().speakers);
      return speaker ? (agentsSrc?.character?.({ speaker }) ?? null) : null;
    },
    characters: () => agentsSrc?.characters?.() ?? [],
    askCharacter: (asked, who) => {
      const target = who ?? screens.characterAt(asked.text);
      if (target) review?.askCharacter(asked, target);
    },
    ...(agents ? { rehearse: (file: string, from: number, to?: number) => {
      const end = to ?? from;
      const p = project();
      const rawCast = Object.entries(p.cast).flatMap(([id, entry]) => {
        const speaker = castSpeaker(p.speakers, id, entry);
        return speaker ? [{ id, speaker }] : [];
      });
      const marks = marksIn(tools.here.cachedTrack(file), from, end).first;
      const onStage = Object.keys(marks?.sprites ?? {});
      const table = store.file.name() === file ? (store.file.script()?.field(analysisField, false)?.table ?? null) : null;
      const cast = rankRehearsalCast({ cast: rawCast, onStage, file, from, to: end, table, files: p.files, castOf: (sp) => tools.look.castOf(sp) });
      void startRehearsal({ ses: agents.session, file, from, to: end, cast, onStage }).catch((e: unknown) => notify(errorText(e)));
    } } : {}),
    ai: agents?.session ?? null,
    review,
  };
  const extraPluginViews = list.flatMap((p) => (p.views ?? []).filter((v) => v.placement === "screens").map((view) => ({ ...view, plugin: p.name })));
  // LAN 接続スマホにはスマホ用エージェント確認ビューを追加する（PC 版の AI は独立画面を増やさず、設定は Studio 設定内、定期実行はチェック画面内に配置）
  const agentViews = phoneAgents ? [phoneAgents.view] : [];
  const all = [chars.view, assets.view, map, variables, game, screensTab, projectTab, pluginsTab, ...agentViews, timeline.view, reviews.view, voices, trash];
  const views = tools.owned(
    () =>
      createViewHost(
        [...all, ...extraPluginViews],
        ctx,
        (id) => tools.layout.setSurface(id),
        notify,
        (id) => {
          if (surface() === id) void dispatch({ type: "nav/remember", place: herePlace(store, tools) });
        },
        // タブのラベルと、上部バーから溢れて折りたたまれているかの判定（シェル状態から取得。上部バーの fit が更新する）
        (id) => {
          const s = store.shell.state();
          const i = s.moreIds.indexOf(id);
          return { ...(s.tabTips[id] ? { tip: s.tabTips[id] } : {}), ...(s.tabBadges[id] ? { badge: s.tabBadges[id] } : {}), hidden: i >= 0 && i >= s.moreShown };
        },
      ),
  );
  return { views, plugins, screens, timeline, agents, phoneAgents };
}
