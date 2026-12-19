import { createMemo, Loading, Match, Show, Switch, useContext } from "solid-js";
import { AppContext, ShellContext } from "./context.ts";
import { CheckView, type CheckActions, type CheckAi } from "../panes/check.tsx";
import { RoutinesPanel, type RoutinesHandle } from "../agent-routines-view.tsx";
import { PlaytestPanel } from "../agent-playtest-view.tsx";
import { Icon } from "../ui/icon.tsx";
import { clock } from "../dom.ts";
import { unreachedItems, variantItems } from "../model/agent-suggest.ts";
import { HeavyAssets } from "../panes/heavy-assets.tsx";
import { Todos } from "../panes/todos.tsx";
import { ProfileView } from "../panes/profile.tsx";
import { Regress } from "../panes/regress.tsx";
import { StatsView } from "../panes/stats.tsx";
import { S } from "../strings.ts";
import { DEFAULT_TODO_WORDS } from "../model/todos.ts";
import { applyFixes, removeLines } from "../editor-actions.ts";
import { downloadUrl } from "./details.tsx";
import { editorActions, runProjectFix } from "./script-ops.ts";

/**
 * チェック画面コンポーネント。ヘッダー（タイトル、問題／定期実行／AI テストプレイの切り替え、再チェックボタン）、メイン領域、右側の AI ペインで構成する。
 * 右側の AI ペインは、チェック画面がアクティブかつ上部バーのボタンで開かれている間のみ表示する（AI 無効時は AI 関連 UI を一切表示しない）。
 *
 * メイン領域（div.check-surface）はチェック関連 slice（app/store.ts・check-store.ts）を購読し、再実行・中止・修正・ジャンプは Action の dispatch または tools 経由で行う。
 * 補助チェック欄（大容量素材・TODO・パフォーマンス計測・ビジュアルリグレッション・文字数）は初期化時に一度だけ生成して CheckView に渡し、別画面への切り替え時は DOM を破棄せず hidden で保持する。
 */
export function CheckScreen() {
  const app = useContext(AppContext);
  const shell = useContext(ShellContext);
  const store = app.store;
  const dispatch = app.dispatch;
  const tools = app.tools;
  const open = (file: string, line: number) => void tools.script.open(file, line);
  const actions: CheckActions = {
    check: () => void dispatch({ type: "check/run" }),
    coverage: () => void dispatch({ type: "coverage/run" }),
    stopCoverage: () => void dispatch({ type: "coverage/stop" }),
    overflow: () => void dispatch({ type: "overflow/run" }),
    openOverflow: (d) => void dispatch({ type: "check/open-overflow", diagnostic: d }),
    goto: (file, line) => (file === "liminalia.json" ? void dispatch({ type: "check/edit-config", line }) : open(file, line)),
    openConfigDiagnostic: (d) => void dispatch({ type: "check/edit-config", line: d.line, diagnostic: d }),
    openCast: (who, appearance) => tools.screens.selectCast(who, appearance),
    openEndings: () => tools.screens.openEndings(),
    removeLines: (lines) => void removeLines(editorActions(app), lines),
    applyFixes: (fixes) => void applyFixes(editorActions(app), fixes),
    projectFix: (fix, d) => void runProjectFix(app, fix, d),
    ignoreLine: (d) => void dispatch({ type: "check/ignore-line", diagnostic: d }),
    ignoreCode: (code) => void dispatch({ type: "check/ignore-code", code }),
    // 全ルートテスト実行後にシナリオが変更されたかを判定するため、現在のファイルハッシュを返す（編集中ファイルは保存管理側から取得）。
    // 保存管理側のハッシュはリアクティブではないため、保存や外部変更のたびに更新される check.result() を購読して再評価させる
    // （プロジェクトの非同期 memo を直接読むと、再取得中に進捗表示など他の計算まで保留されるため避ける）
    fileHash: (file) => {
      store.check.result();
      const script = tools.script;
      return file === script.file && script.sync ? script.sync.base.hash : store.project.peek()!.files.find((f) => f.file === file)?.hash;
    },
  };
  /** 文字数テーブルや TODO 一覧から指定ファイルの該当行へジャンプする。 */
  const goto = (file: string, line: number) => open(file, line);
  const stats = store.stats;
  const todos = store.todos;
  const heavy = store.heavyAssets;
  const extra = (
    <div class="check-extra">
      <Loading fallback={null}>
        <section class="check-info" hidden={heavy.data() === null || heavy.data() === 0}>
          <HeavyAssets count={heavy.data} open={() => tools.screens.showHeavyAssets()} />
        </section>
      </Loading>
      <div class={["stats-block", { "is-loading": stats.loading() }]}>
        <Loading fallback={null}>
          <StatsView
            report={() => stats.data()?.report ?? null}
            error={() => stats.data()?.error ?? null}
            progress={stats.progress}
            hasProgress={true}
            goto={(file, line) => goto(file, line)}
            save={(name, text) => {
              const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
              downloadUrl(url, name);
              setTimeout(() => URL.revokeObjectURL(url), 10_000);
            }}
            unify={(fix, body) => {
              // 表記ゆれを一括置換パネルで多数派の表記へ統一できるよう編集画面の目次ペインを開く
              tools.layout.setSurface("desk");
              if (store.shell.peek().closed.includes("toc")) tools.layout.togglePanel("toc");
              tools.toc.openReplace(fix.query, fix.text, { regex: fix.regex, body });
            }}
            saveGoal={(goal) => void dispatch({ type: "stats/saveGoal", goal })}
            ignore={(group) => void dispatch({ type: "stats/ignore", group })}
            unignore={(id, label) => void dispatch({ type: "stats/unignore", id, label })}
          />
        </Loading>
      </div>
      <details class="check-tool-details" open={(todos.data()?.items?.length ?? 0) > 0}>
        <summary>{S.todos.title}</summary>
        <section class="check-card todo-card" aria-labelledby="todo-title">
          <Loading fallback={null}>
            <Todos
              items={() => todos.data()?.items ?? null}
              error={() => todos.data()?.error ?? null}
              words={() => todos.data()?.words ?? DEFAULT_TODO_WORDS}
              goto={(file, line) => goto(file, line)}
              saveWords={(text) => void dispatch({ type: "todos/saveWords", text })}
            />
          </Loading>
        </section>
      </details>
      <details class="check-tool-details">
        <summary>{S.profile.title}</summary>
        <section class="check-card profile" aria-labelledby="profile-title">
          <Loading fallback={null}>
            <ProfileView state={store.profile.state} files={store.profile.files} run={(request) => void dispatch({ type: "profile/run", request })} cancel={() => void dispatch({ type: "profile/cancel" })} />
          </Loading>
        </section>
      </details>
      <details class="check-tool-details">
        <summary>{S.regress.title}</summary>
        <section class="check-card regress" aria-labelledby="regress-title">
          <Regress
            state={store.regress.state}
            run={(update) => void dispatch({ type: "regress/run", update })}
            cancel={() => void dispatch({ type: "regress/cancel" })}
            diffUrl={(name) => tools.api.regressUrl("diff", name)}
            openScene={(id) => {
              const hash = id.indexOf("#");
              const file = hash < 0 ? id : id.slice(0, hash);
              const label = hash < 0 ? null : id.slice(hash + 1);
              const line = label === null ? 1 : (store.project.peek()!.files.find((f) => f.file === file)?.labels.find((l) => l.name === label)?.line ?? 1);
              open(file, line);
            }}
          />
        </section>
      </details>
    </div>
  );
  const coverage = store.coverage;
  const overflow = store.overflow;
  const screens = tools.screens;
  /** 検出された問題・未到達行・表記ゆれについて AI に相談するブリッジ（AI 無効時は null）。その場で AI ペインを開いて入力欄へフォーカスする。 */
  const ai: CheckAi | null = screens.ai
    ? {
        ask: (items, kind) => screens.askProblems(items, kind),
        // 未到達行の相談では最初の未到達範囲を選択対象とし、総件数と先頭数件をプロンプトに添える
        askUnreached: (first) => {
          const found = unreachedItems(coverage.result()?.files ?? [], Number.POSITIVE_INFINITY);
          const shown = found.items.slice(0, 8);
          screens.consultHere({ file: first.file, from: first.from, to: first.to }, { prompt: [c.ask.unreachedPrompt(found.count), ...shown.map((i) => `- ${i}`), ...(found.items.length > shown.length ? [`- ${S.agents.pane.suggest.more(found.items.length - shown.length)}`] : [])].join("\n") });
        },
        // 表記ゆれの相談では候補一覧をプロンプトに添え、最初のグループの少数派表記の先頭行を対象範囲に設定する
        // （対象シナリオ行が特定できない場合は範囲指定なしで開き、入力欄側で対象を追加できるようにする）
        askVariants: () => {
          const groups = stats.data()?.report?.variants ?? [];
          const t = S.agents.pane.suggest;
          const at = groups[0]?.forms.at(-1)?.occurrences.find((o) => o.line > 0 && store.project.peek()!.files.some((f) => f.file === o.file));
          screens.consultHere(at ? { file: at.file, from: at.line } : null, { prompt: [t.variants.prompt(groups.length), ...variantItems(groups, 8).map((i) => `- ${i}`), ...(groups.length > 8 ? [`- ${t.more(groups.length - 8)}`] : [])].join("\n") });
        },
      }
    : null;
  const here = createMemo(() => shell.state().surface === "check");
  /** 右側の AI ペインを表示中か（チェック画面が前面にあり、上部バーの AI トグルが有効な場合）。 */
  const aiSide = createMemo(() => !!screens.ai && here() && shell.state().rightTab === "ai");
  const c = S.check;
  /** 現在選択中のサブタブ（問題一覧、定期実行、AI テストプレイ）。定期実行と AI テストプレイは AI 有効時のみ表示する。 */
  const tab = () => screens.checkTab();
  const routines = screens.routines;
  const playtests = screens.playtests;
  let routinesHandle: RoutinesHandle | null = null;
  return (
    <div class={["check-surface", { "has-ai": aiSide() }]} hidden={!here()} ref={(el) => (shell.refs.check = el)}>
      <div class="check-main">
        <div class="check-head">
          <h2 class="page-title">{S.surfaces.check}</h2>
          <Show when={routines || playtests}>
            {(
              <div class="segmented check-tabs" role="group" aria-label={S.surfaces.check}>
                <button type="button" class="seg" aria-pressed={tab() === "problems" ? "true" : "false"} data-tab="problems" onClick={() => screens.setCheckTab("problems")}>
                  {c.tabs.problems}
                </button>
                <Show when={routines}>
                  <button type="button" class="seg" aria-pressed={tab() === "routines" ? "true" : "false"} data-tab="routines" onClick={() => screens.setCheckTab("routines")}>
                    {c.tabs.routines}
                    <Show when={routines!.store.routines().length > 0}>
                      <span class="check-tab-count">{routines!.store.routines().length}</span>
                    </Show>
                  </button>
                </Show>
                <Show when={playtests}>
                  <button type="button" class="seg" aria-pressed={tab() === "playtest" ? "true" : "false"} data-tab="playtest" onClick={() => screens.setCheckTab("playtest")}>
                    {c.tabs.playtest}
                  </button>
                </Show>
              </div>
            )}
          </Show>
          <span class="spacer" />
          <Switch>
            <Match when={tab() === "routines"}>
              <span class="agents-chip wr routines-only-open">{S.agents.routines.onlyOpen}</span>
              <button type="button" class="routines-add" onClick={() => routinesHandle?.add()}>
                <Icon name="plus" />
                {S.agents.routines.add}
              </button>
            </Match>
            <Match when={tab() === "playtest"}>
              <button type="button" class="playtest-add" onClick={() => playtests?.store.select("new")}>
                <Icon name="plus" />
                {S.agents.playtest.add}
              </button>
            </Match>
            <Match when={true}>
              <button type="button" class="check-rerun" disabled={store.check.running()} title={store.check.result() ? c.at(clock(store.check.result()!.at)) : c.never} onClick={() => actions.check()}>
                {store.check.running() ? c.running : c.recheck}
              </button>
            </Match>
          </Switch>
        </div>
        {/* 定期実行タブ（AI 有効時のみ、表示中だけマウントする） */}
        <Show when={routines && tab() === "routines"}>
          <RoutinesPanel src={routines!} visible={here} handle={(h) => (routinesHandle = h)} />
        </Show>
        {/* AI テストプレイタブ（AI 有効時のみ、表示中だけマウントする） */}
        <Show when={playtests && tab() === "playtest"}>
          <PlaytestPanel src={playtests!} visible={here} />
        </Show>
        <div class="check-scroll" hidden={tab() !== "problems"}>
      <CheckView
        check={store.check.result}
        checking={store.check.running}
        coverage={coverage.result}
        covering={coverage.running}
        progress={coverage.progress}
        failure={coverage.failure}
        testPlay={store.testPlay.list}
        overflowFound={overflow.found}
        overflowRunning={overflow.running}
        overflowLanguages={overflow.languages}
        actions={actions}
        extra={extra}
        ai={ai}
        variants={() => stats.data()?.report?.variants.length ?? null}
        handle={(h) => tools.check.setView(h)}
      />
        </div>
      </div>
      {/* 画面右側の AI ペイン（この画面が前面かつ上部バーのトグルが開いている間のみ表示） */}
      <Show when={aiSide()}>{screens.aiSide("check")}</Show>
    </div>
  );
}
