import { createEffect, createSignal, For, Show, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { isThirdPartyHarness, type AgentOption, type LoginState } from "@liminalia/editor/agent-types";
import { AI_AGENT_VARIANTS_MAX, type AgentCatalogView, type PausedAgent, type StudioState } from "../protocol.ts";
import { AddAgent } from "./agent-add.tsx";
import { choiceName, optionName } from "./agents-agent-pick.tsx";
import { Toggle } from "./agent-settings-parts.tsx";
import type { SettingsCtx } from "./agent-settings-shared.ts";
import { hue } from "./agents-shared.ts";
import { askConfirm } from "./confirm-dialog.tsx";
import { errorText } from "./errors.ts";
import { canConsult, CAP_ORDER, capsOf } from "./model/agent-caps.ts";
import { S } from "./strings.ts";
import { ClaudeConnectionGuide } from "./claude-connection-guide.tsx";
import { Icon } from "./ui/icon.tsx";

/**
 * AI 設定の「エージェント」セクション。
 * 検出済みエージェント一覧（接続方式、インストール有無、ログイン要否、対応機能、デフォルト選択の有無、モデル・思考の深さ等の初期オプション、承認レベル）の表示・編集と、
 * ローカル CLI コマンドの追加、ACP Registry からのエージェント検索・追加を行う。
 * デフォルト選択や初期オプションはローカル設定（studio.json の aiAgents）に保存され、記憶済みの直近選択がない場合に使用される。
 */

type Entry = AgentCatalogView[number];

/** エージェントの初期設定を更新する（設定項目が空になったエントリは削除し、全エージェントが空になれば aiAgents キー自体を削除する）。 */
function setPref(state: StudioState, id: string, change: (pref: { pick?: true; options?: Record<string, string>; variants?: Record<string, string>[] }) => void): void {
  const all = { ...(state.aiAgents ?? {}) };
  const pref = { ...(all[id] ?? {}), ...(all[id]?.options ? { options: { ...all[id]!.options } } : {}), ...(all[id]?.variants ? { variants: all[id]!.variants!.map((v) => ({ ...v })) } : {}) };
  change(pref);
  if (pref.options && Object.keys(pref.options).length === 0) delete pref.options;
  if (pref.variants) pref.variants = pref.variants.map((v) => Object.fromEntries(Object.entries(v).filter(([, x]) => x !== "")));
  if (pref.variants && pref.variants.length === 0) delete pref.variants;
  if (!pref.pick && !pref.options && !pref.variants) delete all[id];
  else all[id] = pref;
  if (Object.keys(all).length === 0) delete state.aiAgents;
  else state.aiAgents = all;
}

export function AgentsSection(props: { ctx: SettingsCtx }) {
  const agents = () => props.ctx.catalog()?.agents ?? [];
  const prefs = () => props.ctx.state().aiAgents ?? {};
  const [opts, setOpts] = createSignal<Record<string, AgentOption[]>>({});
  const [login, setLogin] = createSignal<Record<string, LoginState>>({});
  const [adding, setAdding] = createSignal(false);
  const [finding, setFinding] = createSignal(false);
  const [search, setSearch] = createSignal("");
  const [checking, setChecking] = createSignal(false);

  const [pauses, setPauses] = createSignal<PausedAgent[]>([]);
  const [resuming, setResuming] = createSignal(false);
  const labels = S.agents.set.agentsPage;
  let loadVersion = 0;
  const loadPauses = async () => {
    const version = ++loadVersion;
    try {
      const list = await props.ctx.src.api.pausedAgents();
      if (version === loadVersion) setPauses(list);
    } catch (e) {
      if (version === loadVersion) props.ctx.src.notify(S.agents.failed(errorText(e)));
    }
  };
  // エージェントプロセスの起動を待たず、ローカルにキャッシュ済みの利用制限・停止理由を即時表示する
  createEffect(() => props.ctx.catalog()?.agents, (list) => {
    if (list) void untrack(loadPauses);
  });
  const resume = async (a: PausedAgent) => {
    if (resuming()) return;
    const wait = a.until > Date.now() ? labels.resumeWait(new Date(a.until).toLocaleString()) : "";
    if (!(await askConfirm(labels.resumeConfirm(a.name) + wait, { ok: labels.resume }))) return;
    setResuming(true);
    try {
      const ok = await props.ctx.src.api.resumeAgent(a.id, a.revision);
      props.ctx.src.notify(ok ? labels.resumeAccepted(a.name) : labels.resumeChanged);
    } catch (e) {
      props.ctx.src.notify(S.agents.failed(errorText(e)));
    } finally {
      await loadPauses();
      setResuming(false);
    }
  };

  /** インストール済みエージェントのオプション一覧とログイン状態を 1 件ずつ順番にプローブ取得する（UI をブロックせず多重起動も防ぐ）。 */
  const probe = async (ids: readonly string[], refresh: boolean) => {
    const api = props.ctx.src.api;
    for (const id of ids) {
      try {
        const res = await api.agentProbe(id, refresh);
        setOpts((m) => ({ ...m, [id]: res.options }));
        setLogin((m) => ({ ...m, [id]: res.login }));
      } catch {
        // ステータス取得 API が応答しない場合はオプションなし・ログイン状態不明（unknown）として扱う
        setOpts((m) => ({ ...m, [id]: [] }));
        setLogin((m) => ({ ...m, [id]: "unknown" }));
      }
    }
    await loadPauses();
  };
  createEffect(
    () =>
      agents()
        .filter((a) => a.found)
        .map((a) => a.id)
        .join("|"),
    (key) => {
      if (key) void untrack(() => probe(key.split("|"), false));
    },
  );

  /** 指定エージェントのオプションとログイン状態の両方が取得完了しているか（未完了の間は「確認中」スケルトンを表示）。 */
  const ready = (id: string) => opts()[id] !== undefined && login()[id] !== undefined;
  const found = () => agents().filter((a) => a.found);
  const missing = () => agents().filter((a) => !a.found && a.source !== "registry");
  const registryPicked = () => agents().filter((a) => !a.found && a.source === "registry" && prefs()[a.id]?.pick);
  const registryRest = () => {
    const q = search().trim().toLowerCase();
    return agents().filter((a) => !a.found && a.source === "registry" && !prefs()[a.id]?.pick && (!q || a.name.toLowerCase().includes(q)));
  };

  const check = async () => {
    setChecking(true);
    await props.ctx.loadCatalog(true);
    setOpts({});
    setLogin({});
    await probe(found().map((a) => a.id), true);
    setChecking(false);
  };
  const recheck = async (id: string) => {
    setLogin((m) => {
      const { [id]: _, ...rest } = m;
      return rest;
    });
    await probe([id], true);
  };
  const pick = (id: string, on: boolean) =>
    props.ctx.update((s) =>
      setPref(s, id, (p) => {
        if (on) p.pick = true;
        else delete p.pick;
      }),
    );
  const setOption = (id: string, option: string, value: string) =>
    props.ctx.update((s) =>
      setPref(s, id, (p) => {
        const options = { ...(p.options ?? {}) };
        if (value === "") delete options[option];
        else options[option] = value;
        p.options = options;
      }),
    );
  /** 同一エージェントの追加バリエーション設定行を増やす（末尾の設定値を複製して初期値にする）。 */
  const addVariant = (id: string) =>
    props.ctx.update((s) =>
      setPref(s, id, (p) => {
        const last = p.variants?.at(-1) ?? p.options ?? {};
        p.variants = [...(p.variants ?? []), { ...last }];
      }),
    );
  /** 追加バリエーションの個別オプション値を更新する（空文字はデフォルト値に戻す）。 */
  const setVariantOption = (id: string, n: number, option: string, value: string) =>
    props.ctx.update((s) =>
      setPref(s, id, (p) => {
        const variants = (p.variants ?? []).map((v) => ({ ...v }));
        const target = variants[n];
        if (!target) return;
        if (value === "") delete target[option];
        else target[option] = value;
        p.variants = variants;
      }),
    );
  const removeVariant = (id: string, n: number) =>
    props.ctx.update((s) =>
      setPref(s, id, (p) => {
        p.variants = (p.variants ?? []).filter((_, i) => i !== n);
      }),
    );
  const remove = async (a: Entry) => {
    if (!(await askConfirm(S.agents.set.agentsPage.removeConfirm(a.name), { ok: S.agents.set.agentsPage.remove }))) return;
    try {
      await props.ctx.src.api.removeAgent(a.id);
      props.ctx.update((s) => setPref(s, a.id, (p) => (delete p.pick, delete p.options, delete p.variants)));
      await props.ctx.loadCatalog();
    } catch (e) {
      props.ctx.src.notify(S.agents.failed(errorText(e)));
    }
  };
  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).then(
      () => props.ctx.src.notify(S.agents.set.agentsPage.copied),
      () => undefined, // クリップボードへのコピーに失敗した場合は画面上のテキストを直接選択してもらう
    );
  };

  const ConnectionGuide = (p: { a: Entry; expanded?: boolean }) => (
    <Show when={p.a.protocol === "claude" || p.a.id === "acp:claude-agent-acp"} fallback={
      <Show when={isThirdPartyHarness(p.a) && p.a.found}><p class="agents-note">{labels.billingNote}</p></Show>
    }>
      <ClaudeConnectionGuide acp={p.a.protocol === "acp"} expanded={!!p.expanded && p.a.id === "claude"} />
    </Show>
  );

  /** エージェントカードの 1 行目ヘッダー（ステータスドット、名前、プロトコルバッジ、状態バッジ）。 */
  const Head = (p: { a: Entry; status: "found" | "missing" | "registry" | "login" | "local" | "checking"; children?: JSX.Element; end?: JSX.Element }) => (
    <div class="agents-row agents-agc-head">
      <i class="agents-dot lg" aria-hidden="true" />
      <b class={["agents-b", { "agents-mut": p.status === "missing" }]}>{p.a.name}</b>
      <span class="agents-chip square">{p.a.source === "registry" ? S.agents.registry : (S.agents.protocols[p.a.protocol] ?? p.a.protocol)}</span>
      <Show when={p.a.source === "local"}>
        <span class="agents-chip">{S.agents.set.agentsPage.localCommand}</span>
      </Show>
      <Show when={p.status === "checking"}>
        <span class="agents-chip busy" role="status">
          <i class="agents-busy-dot" aria-hidden="true" />
          {S.agents.set.agentsPage.checking}
        </span>
      </Show>
      <Show when={p.status === "found" && p.a.source !== "local"}>
        <span class="agents-chip ok">
          <Icon name="check" />
          {S.agents.set.agentsPage.found}
        </span>
      </Show>
      <Show when={p.status === "login"}>
        <span class="agents-chip wr">
          <Icon name="warning" />
          {S.agents.set.agentsPage.loginNeeded}
        </span>
      </Show>
      <Show when={p.status === "missing"}>
        <span class="agents-chip">{S.agents.set.agentsPage.notFound}</span>
      </Show>
      <Show when={!canConsult(p.a.protocol)}>
        <span class="agents-chip">{S.agents.set.agentsPage.taskOnly}</span>
      </Show>
      {p.children}
      <span class="spacer" />
      <Show when={p.status === "found" || p.status === "login" || p.status === "checking"}>
        <span class="agents-lbl">{S.agents.set.agentsPage.pickDefault}</span>
        <Toggle on={!!prefs()[p.a.id]?.pick} label={`${p.a.name} ${S.agents.set.agentsPage.pickDefault}`} change={(on) => pick(p.a.id, on)} />
      </Show>
      <Show when={p.a.source === "local"}>
        <button type="button" class="ghost agents-sm agents-agent-remove" onClick={() => void remove(p.a)}>
          {S.agents.set.agentsPage.remove}
        </button>
      </Show>
      {p.end}
    </div>
  );

  /** エージェントが申告した対応機能バッジ一覧（相談非対応のローカル CLI はヘッダーの「依頼のみ」バッジのみで示す）。 */
  const Caps = (p: { a: Entry }) => (
    <Show when={canConsult(p.a.protocol)}>
      <div class="agents-row wrap agents-caps">
        <For each={CAP_ORDER.filter((k) => capsOf(p.a.protocol)[k])}>{(k) => <span class="agents-pill">{S.agents.caps[k]}</span>}</For>
        <span class="agents-pill ac">{S.agents.set.agentsPage.canConsult}</span>
      </div>
    </Show>
  );

  /** エージェントオプション（モデル、思考の深さ、承認レベルなど）のドロップダウン選択欄（基本設定行と追加バリエーション行で共用）。 */
  const Select = (p: { a: Entry; o: AgentOption; label: string; value: string; change(value: string): void }) => (
    <select class="agents-sel" aria-label={p.label} value={p.value} onChange={(e) => p.change(e.currentTarget.value)}>
      <option value="">{p.o.id === "approvals" ? S.agents.approvalLevels[""] : S.agents.optionDefault(p.o.choices.find((c) => c.value === p.o.current)?.name ?? "")}</option>
      <For each={p.o.choices.filter((c) => c.value !== "" && c.value !== p.o.current)}>{(c) => <option value={c.value}>{choiceName(p.o, c)}</option>}</For>
    </select>
  );
  const Options = (p: { a: Entry }) => (
    <Show when={opts()[p.a.id]} fallback={<span class="agents-note">{S.agents.set.agentsPage.optionsLoading}</span>}>
      {(list) => (
        <>
          <div class="agents-row wrap agents-opts">
            <For each={list()}>
              {(o) => (
                <label class="agents-fld">
                  <span class="agents-lbl">{optionName(o)}</span>
                  <Select a={p.a} o={o} label={`${p.a.name} ${optionName(o)}`} value={prefs()[p.a.id]?.options?.[o.id] ?? ""} change={(v) => setOption(p.a.id, o.id, v)} />
                </label>
              )}
            </For>
            <Show when={list().length > 0 && (prefs()[p.a.id]?.variants?.length ?? 0) < AI_AGENT_VARIANTS_MAX}>
              <span class="spacer" />
              <button type="button" class="ghost agents-sm agents-variant-add" onClick={() => addVariant(p.a.id)}>
                {S.agents.addVariant}
              </button>
            </Show>
          </div>
          {/* 追加バリエーション設定: 同一エージェントの異なるモデル・パラメータ構成を並列実行して比較できる */}
          <For each={prefs()[p.a.id]?.variants ?? []}>
            {(variant, n) => (
              <div class="agents-row wrap agents-opts agents-variant" data-variant={n()}>
                <For each={list()}>
                  {(o) => (
                    <label class="agents-fld">
                      <Select a={p.a} o={o} label={`${p.a.name} ${optionName(o)} ${n() + 2}`} value={variant[o.id] ?? ""} change={(v) => setVariantOption(p.a.id, n(), o.id, v)} />
                    </label>
                  )}
                </For>
                <button type="button" class="ghost agents-x" aria-label={S.agents.removeVariant} title={S.agents.removeVariant} onClick={() => removeVariant(p.a.id, n())}>
                  <Icon name="close" />
                </button>
              </div>
            )}
          </For>
        </>
      )}
    </Show>
  );

  return (
    <>
      <div class="agents-pgt">
        <h1 class="agents-set-title">{S.agents.set.sections.agents}</h1>
        <span class="spacer" />
        <button type="button" class="agents-sm agents-check" disabled={checking()} onClick={() => void check()}>
          {S.agents.set.agentsPage.check}
        </button>
        <button type="button" class="agents-sm agents-add-local" aria-expanded={adding() ? "true" : "false"} onClick={() => setAdding(!adding())}>
          {S.agents.set.agentsPage.addLocal}
        </button>
      </div>
      <Show when={adding()}>
        <AddAgent
          api={props.ctx.src.api}
          notify={(text) => props.ctx.src.notify(text)}
          done={() => {
            setAdding(false);
            void props.ctx.loadCatalog(true);
          }}
        />
      </Show>
      <div class="agents-list-col">
        <For each={pauses()} keyed={(a) => a.id}>
          {(a) => (
            <div class="agents-agc compact" data-paused-agent={a().id}>
              <div class="agents-row wrap">
                <b>{a().name}</b>
                <span class="agents-chip wr"><Icon name="warning" />{a().kind === "account" ? labels.accountPaused : labels.subscriptionPaused}</span>
                <span class="spacer" />
                <button type="button" class="agents-sm" disabled={resuming()} onClick={() => void resume(a())}>
                  {labels.resume}
                </button>
              </div>
            </div>
          )}
        </For>
        <Show
          when={found().length > 0 || missing().length > 0 || registryPicked().length > 0}
          fallback={
            <p class="agents-empty" role="status">
              {props.ctx.catalog() ? S.agents.set.agentsPage.noneFound : S.agents.set.agentsPage.listLoading}
            </p>
          }
        >
          <For each={found()} keyed={(a) => a.id}>
            {(a) => (
              <article class="agents-agc" style={{ "--agent-hue": String(hue(a().id)) }} data-agent={a().id}>
                <Head a={a()} status={!ready(a().id) ? "checking" : login()[a().id] === "required" ? "login" : "found"} />
                <ConnectionGuide a={a()} expanded />
                {/* オプションとログイン状態の取得完了まではスケルトン枠を表示し、後から要素が挿入されてカード高さがガタつくのを防ぐ */}
                <Show when={!ready(a().id)}>
                  <div class="agents-skel" aria-hidden="true">
                    <div class="agents-row wrap">
                      <For each={[56, 44, 44, 80, 104, 88]}>{(w) => <i class="agents-skel-pill" style={{ width: `${w}px` }} />}</For>
                    </div>
                    <div class="agents-row wrap agents-opts">
                      <For each={[124, 124, 124]}>
                        {(w) => (
                          <span class="agents-fld">
                            <i class="agents-skel-lbl" />
                            <i class="agents-skel-sel" style={{ width: `${w}px` }} />
                          </span>
                        )}
                      </For>
                    </div>
                  </div>
                </Show>
                <Show when={ready(a().id) && login()[a().id] === "required"}>
                  <div class="agents-row">
                    <span class="agents-small agents-mut">{S.agents.set.agentsPage.runInTerminal}</span>
                    <span class="agents-code mono spacer">{a().command}</span>
                    <button type="button" class="agents-sm" onClick={() => copy(a().command)}>
                      {S.agents.set.agentsPage.copyCommand}
                    </button>
                    <button type="button" class="agents-sm" onClick={() => void recheck(a().id)}>
                      {S.agents.set.agentsPage.recheck}
                    </button>
                  </div>
                </Show>
                <Show when={ready(a().id) && login()[a().id] !== "required"}>
                  <Caps a={a()} />
                  <Options a={a()} />
                </Show>
              </article>
            )}
          </For>
          <For each={missing()} keyed={(a) => a.id}>
            {(a) => (
              <article class="agents-agc off" style={{ "--agent-hue": String(hue(a().id)) }} data-agent={a().id}>
                <Head
                  a={a()}
                  status="missing"
                  end={
                    <Show when={a().homepage}>
                      <a class="agents-sm agents-linkbtn" href={a().homepage} target="_blank" rel="noopener noreferrer">
                        {S.agents.set.agentsPage.howToInstall}
                      </a>
                    </Show>
                  }
                />
                <ConnectionGuide a={a()} />
              </article>
            )}
          </For>
          <For each={registryPicked()} keyed={(a) => a.id}>
            {(a) => (
              <article class="agents-agc off" style={{ "--agent-hue": String(hue(a().id)) }} data-agent={a().id}>
                <Head
                  a={a()}
                  status="registry"
                  end={
                    <button type="button" class="agents-sm agents-registry-drop" onClick={() => pick(a().id, false)}>
                      {S.agents.set.agentsPage.remove}
                    </button>
                  }
                >
                  <span class="agents-small agents-mut agents-ell">{S.agents.set.agentsPage.registryNote}</span>
                </Head>
              </article>
            )}
          </For>
        </Show>
        <button type="button" class="ghost agents-find" aria-expanded={finding() ? "true" : "false"} onClick={() => setFinding(!finding())}>
          {S.agents.set.agentsPage.findMore}
        </button>
        <Show when={finding()}>
          <div class="agents-registry">
            <input type="search" class="agents-search" placeholder={S.agents.searchAgents} value={search()} onInput={(e) => setSearch(e.currentTarget.value)} />
            <p class="agents-note">{S.agents.set.agentsPage.registryNote} {labels.billingNote}</p>
            <div class="agents-registry-list">
              <For each={registryRest()} keyed={(a) => a.id}>
                {(a) => (
                  <article class="agents-agc off compact" data-agent={a().id}>
                    <div class="agents-row">
                      <i class="agents-dot" style={{ "--agent-hue": String(hue(a().id)) }} aria-hidden="true" />
                      <b>{a().name}</b>
                      <span class="agents-chip square">{S.agents.registry}</span>
                      <Show when={a().description}>
                        <span class="agents-small agents-mut agents-ell">{a().description}</span>
                      </Show>
                      <span class="spacer" />
                      <button type="button" class="agents-sm agents-registry-use" onClick={() => pick(a().id, true)}>
                        {S.agents.set.agentsPage.use}
                      </button>
                    </div>
                  </article>
                )}
              </For>
            </div>
          </div>
        </Show>
      </div>
    </>
  );
}
