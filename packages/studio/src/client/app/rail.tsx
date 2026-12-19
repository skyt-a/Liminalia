import { createMemo, For, Show, useContext } from "solid-js";
import type { IconName } from "../icons.tsx";
import { S } from "../strings.ts";
import { Icon } from "../ui/icon.tsx";
import { checkBadge, countedProblems } from "../model/problems.ts";
import { AppContext, ShellContext } from "./context.ts";
import { nextTheme } from "./topbar.tsx";

/**
 * 画面左端のスリム・アクティビティレール（幅 56px）。
 * シナリオ執筆・AI・フローチャート・チェック・プロジェクト設定など主要領域への切り替えを集約する。
 */
export function ActivityRail() {
  const shell = useContext(ShellContext);
  const { store, tools } = useContext(AppContext);
  const s = () => shell.state();
  const parts = shell.parts!;
  const act = shell.act;
  const on = (id: string) => s().surface === id;
  const ai = !!tools.screens.ai;
  const wide = () => s().surface === "desk" && s().aiWide;

  const badge = createMemo(() => {
    const b = checkBadge(
      countedProblems({
        check: store.check.result()?.diagnostics ?? [],
        runtime: [...(store.coverage.result()?.diagnostics ?? []), ...(store.overflow.found() ?? [])],
        testPlay: store.testPlay.list(),
      }),
    );
    return { text: String(b?.count ?? 0), hidden: b === null, warning: b?.level === "warning" };
  });

  const dataItems: readonly { id: string; icon: IconName }[] = [
    { id: "cast", icon: "users" },
    { id: "assets", icon: "image" },
    { id: "variables", icon: "code" },
    { id: "game", icon: "sliders" },
    { id: "plugins", icon: "plug" },
  ];
  const visibleData = () => dataItems.filter((item) => parts.views.has(item.id));
  const dataIds = new Set(dataItems.map((i) => i.id));
  const otherActive = () => parts.menuOnly.has(s().surface) || (parts.moreIds.includes(s().surface) && !dataIds.has(s().surface));

  const theme = () => s().theme;
  const themeTitle = () => S.themeTitle(S.theme[theme()], S.theme[nextTheme(theme())]);

  return (
    <aside class="rail" aria-label={S.top.screens}>
      <button
        type="button"
        class={["rail-btn rail-proj", { on: on("project") }]}
        aria-current={on("project") ? "page" : undefined}
        title={S.top.projectTitle}
        aria-label={S.top.projectTitle}
        onClick={() => act.setSurface("project")}
      >
        <span class={["proj-cover", { "is-icon": s().cover.icon }]} style={s().cover.image ? { "background-image": s().cover.image } : undefined} />
      </button>

      <div class="rail-group">
        <button
          type="button"
          class={["rail-btn", { on: on("desk") && !wide() }]}
          aria-current={on("desk") && !wide() ? "page" : undefined}
          title={S.surfaces.desk}
          aria-label={S.surfaces.desk}
          onClick={() => act.setAiWide(false)}
        >
          <Icon name="edit" />
        </button>

        <Show when={ai}>
          <button
            type="button"
            class={["rail-btn rail-ai", { on: wide() }]}
            aria-current={wide() ? "page" : undefined}
            title={S.aiCol.tabTitle}
            aria-label={S.top.aiTab}
            onClick={() => act.setAiWide(true)}
          >
            <Icon name="spark" />
            <span class="rail-badge is-accent" hidden={wide() || !(s().tabBadges.agents ?? "")}>
              {s().tabBadges.agents ?? ""}
            </span>
          </button>
        </Show>

        <Show when={parts.views.has("map")}>
          <button
            type="button"
            class={["rail-btn", { on: on("map") }]}
            aria-current={on("map") ? "page" : undefined}
            title={parts.views.title("map")}
            aria-label={parts.views.title("map")}
            onClick={() => act.setSurface("map")}
          >
            <Icon name="flow" />
          </button>
        </Show>

        <button
          type="button"
          class={["rail-btn", { on: on("check") }]}
          aria-current={on("check") ? "page" : undefined}
          title={S.surfaces.check}
          aria-label={S.surfaces.check}
          onClick={() => act.setSurface("check")}
        >
          <Icon name="shield" />
          <span class={["rail-badge", { "is-warning": badge().warning }]} hidden={badge().hidden}>
            {badge().text}
          </span>
          <Show when={tools.screens.playtests?.store.running()}>
            <i class="rail-live-dot" aria-label={S.agents.playtest.tabRunning} />
          </Show>
        </button>
      </div>

      <span class="rail-sep" aria-hidden="true" />

      <div class="rail-group">
        <For each={visibleData()}>
          {(item) => (
            <button
              type="button"
              class={["rail-btn", { on: on(item.id) }]}
              aria-current={on(item.id) ? "page" : undefined}
              title={parts.views.title(item.id)}
              aria-label={parts.views.title(item.id)}
              onClick={() => act.setSurface(item.id)}
            >
              <Icon name={item.icon} />
            </button>
          )}
        </For>

        <button
          type="button"
          class={["rail-btn", { on: otherActive() }]}
          aria-current={otherActive() ? "page" : undefined}
          title={S.top.screensMenuTitle}
          aria-label={S.top.screensMenu}
          aria-haspopup="menu"
          onClick={(e) => act.screensMenu(e.currentTarget)}
        >
          <Icon name="parts" />
          <span class="rail-badge" hidden={s().reviews.hidden}>
            {s().reviews.text}
          </span>
        </button>
      </div>

      <span class="spacer" />

      <div class="rail-group rail-bottom">
        <button type="button" class="rail-btn" title={S.top.searchTitle} aria-label={S.top.searchTitle} onClick={() => act.openQuick()}>
          <Icon name="search" />
        </button>
        <button type="button" class="rail-btn" title={themeTitle()} aria-label={themeTitle()} onClick={() => act.cycleTheme()}>
          <Icon name={theme() === "auto" ? "themeAuto" : theme() === "light" ? "sun" : "moon"} />
        </button>
      </div>
    </aside>
  );
}
