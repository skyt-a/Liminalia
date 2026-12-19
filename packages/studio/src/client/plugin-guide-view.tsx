import { createSignal, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { CatalogPluginInfo } from "../protocol.ts";
import { siteUrl } from "../protocol.ts";
import { cliCode, RESTART_STEP, type GuideStep, type GuideStepState, type GuideText, type PluginGuideResult, type ShownCommand, type ShownGuide } from "../plugin-guide.ts";
import type { Api } from "./api.ts";
import { errorText } from "./errors.ts";
import { openSite } from "./menu.tsx";
import { S, studioLanguage } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/**
 * プラグインの「はじめに」セットアップガイド（`GuidePage`）および公式プラグイン詳細ページ（`DetailPage`）。
 * 「プラグイン」タブの右ペインに表示され、ガイド本文・画像・各ステップの達成状態は開発サーバーが `guide/guide.json` から構築する（`../plugin-guide.ts`）。
 */

const G = S.plugins.guide;

/** セットアップガイドおよび詳細ページが Studio 本体から受け取るホストインターフェース。 */
export interface GuideHost {
  api: Api;
  notify(text: string): void;
  /** プロジェクトを再読み込み（開発サーバー再起動）する。 */
  restart(): void;
  /** 指定 ID の Studio ビューが現在登録されているか（プラグイン追加後、再起動するまでは `false`）。 */
  hasView(id: string): boolean;
  /** ビューの表示タイトルを返す（未登録時は `id` をそのまま返す）。 */
  viewTitle(id: string): string;
  /** 指定 ID の Studio ビューを開く。 */
  openView(id: string): void;
  /** プロジェクト内のキャラクター識別子一覧を返す（CLI ステップのキャラクター選択候補用）。 */
  characters(): string[];
  /** シナリオエディタの現在選択行の直後にコード行を挿入・保存してシナリオ画面へ切り替え、挿入行番号（不可時は `null`）を返す。 */
  insertLines(lines: string[]): Promise<number | null>;
  /** 指定した UI 箇所をガイドオーバーレイでハイライト案内する。 */
  showPlace(place: GuidePlace): void;
  /** 左ペインのプラグイン一覧のセットアップ進捗表示を再取得させる。 */
  changed(): void;
}

/** 「場所を表示」でハイライト案内する対象（`view` は画面タブまたは「その他の画面」メニュー、`scenario` はシナリオエディタ領域）。 */
export type GuidePlace = { kind: "view"; view: string; plugin: string } | { kind: "scenario"; plugin: string };

/** ガイドおよび詳細ページのヘッダーに表示するプラグイン基本情報。 */
export interface GuidePluginInfo {
  title: string;
  /** 適用範囲・カテゴリ・バージョンを全角スペース区切りで連結したメタ情報文字列。 */
  meta: string;
  thumbnail?: string | undefined;
  /** 公式カタログ掲載プラグインの場合のカタログ ID（詳細ページへの遷移ボタン表示用）。 */
  catalogId?: string | undefined;
}

const tx = (t: GuideText | undefined): string => (t ? (studioLanguage() === "en" ? t.en : t.ja) : "");

/** テキストをクリップボードへコピーし、結果をトースト通知する。 */
async function copyText(host: Pick<GuideHost, "notify">, text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    host.notify(G.copied);
  } catch (e) {
    host.notify(errorText(e));
  }
}

/** コピーボタン付きの 1 行コード表示コンポーネント。 */
function CodeLine(props: { code: string; host: Pick<GuideHost, "notify">; copy?: boolean }) {
  return (
    <div class="plg-code">
      <code>{props.code}</code>
      <Show when={props.copy !== false}>
        <button type="button" class="ghost small" onClick={() => void copyText(props.host, props.code)}>
          <Icon name="copy" />
          {G.copy}
        </button>
      </Show>
    </div>
  );
}

/** 自動判定ステップのステータスバッジ情報を返す。 */
function statusOf(state: GuideStepState): { text: string; ok: boolean } | null {
  const st = state.status;
  if (!st) return null;
  if (st.kind === "loaded") return { text: st.ok ? G.loaded : G.notLoaded, ok: st.ok };
  if (st.kind === "used") return { text: st.ok ? G.used : G.unused, ok: st.ok };
  if (st.count === 0) return { text: G.missing, ok: false };
  return { text: st.glob ? G.foundCount(st.count) : G.found, ok: true };
}

/** ステップの見出しと本文を現在の表示言語で返す（`step` が `null` の場合は Studio 再起動ステップ用の標準文言）。 */
function stepTexts(step: GuideStep | null): { title: string; body: string } {
  if (!step) return { title: G.restart, body: G.restartBody };
  return { title: tx(step.title), body: tx(step.body) };
}

/** ガイドステップ定義とサーバー判定状態を突き合わせた配列を返す（先頭の再起動ステップは `step: null`）。 */
function stepList(guide: ShownGuide, states: readonly GuideStepState[]): { step: GuideStep | null; state: GuideStepState }[] {
  return states.map((state) => ({ step: state.id === RESTART_STEP ? null : (guide.steps.find((s) => s.id === state.id) ?? null), state }));
}

/** `command` / `cli` ステップのコマンド文字列を生成する（入力値未指定時は `<フィールド名>` プレースホルダ表記）。 */
function codeOf(step: GuideStep | null): string | null {
  if (!step) return null;
  if (step.kind === "cli") return cliCode(step, null, studioLanguage() === "en");
  if (step.kind === "command") return step.code ?? null;
  if (step.kind === "file") return step.path ?? null;
  return null;
}

/** `cli` ステップのパラメータ入力フォームと、入力値を反映した実行コマンド表示（入力値は再描画をまたいで `values` に保持）。 */
function CliForm(props: { step: GuideStep; host: GuideHost; values: Map<string, Record<string, string>> }) {
  const [vals, setVals] = createSignal<Record<string, string>>(props.values.get(props.step.id) ?? {});
  const set = (name: string, value: string) => {
    const next = { ...vals(), [name]: value };
    props.values.set(props.step.id, next);
    setVals(next);
  };
  const en = studioLanguage() === "en";
  return (
    <>
      <div class="plg-step-form">
        {(props.step.inputs ?? []).map((input) => (
          <label class="plg-step-field">
            <span class="proj-soft">{tx(input.label)}</span>
            {input.kind === "character" ? (
              <select onChange={(e) => set(input.name, e.currentTarget.value)}>
                <option value="" selected={!vals()[input.name]}>
                  {S.plugins.assetNone}
                </option>
                {props.host.characters().map((name) => (
                  <option value={name} selected={vals()[input.name] === name}>
                    {name}
                  </option>
                ))}
              </select>
            ) : (
              <input type="text" class="mono" value={vals()[input.name] ?? ""} placeholder={input.placeholder ?? ""} aria-label={tx(input.label)} onInput={(e) => set(input.name, e.currentTarget.value)} />
            )}
          </label>
        ))}
      </div>
      <CodeLine code={cliCode(props.step, vals(), en)} host={props.host} />
    </>
  );
}

/** ガイド／詳細ページ上部のサムネイル画像コンポーネント。 */
function Thumb(props: { src: string | undefined }) {
  return <span class="plg-guide-thumb">{props.src ? <img src={props.src} alt="" decoding="async" /> : null}</span>;
}

/**
 * プラグインの「はじめに」セットアップガイド画面。操作実行のたびにサーバーからステップ達成状態を再取得して描画を更新する。
 * 現在アクティブなステップ（最初の未完了ステップまたはユーザーが選択した未完了ステップ）にのみ操作ボタンを表示し、再起動完了前は後続ステップを半透明にする。
 */
export function GuidePage(props: { spec: string; host: GuideHost; info: () => GuidePluginInfo; openDetail(id: string): void }) {
  const host = props.host;
  const [result, setResult] = createSignal<PluginGuideResult | string | null>(null);
  /** ユーザーが明示選択したステップ ID（`null` の場合は最初の未完了ステップを自動選択）。 */
  const [focus, setFocus] = createSignal<string | null>(null);
  /** `cli` ステップごとのフォーム入力値キャッシュ（ステップ ID → フィールド名 → 入力値。再取得後も維持）。 */
  const cliValues = new Map<string, Record<string, string>>();
  const take = (r: PluginGuideResult | null) => setResult(r ?? G.failed(G.noDetail));
  const load = async () => {
    try {
      take(await host.api.pluginGuide(props.spec));
    } catch (e) {
      setResult(G.failed(errorText(e)));
    }
  };
  /** ステップ操作を実行し、ガイド状態と左ペインの進捗表示を更新する。 */
  const act = async (work: () => Promise<PluginGuideResult | null | void>) => {
    try {
      const r = await work();
      if (r) take(r);
      else await load();
      host.changed();
    } catch (e) {
      host.notify(errorText(e));
    }
  };
  void load();

  const body = (r: PluginGuideResult): JSX.Element => {
    const guide = r.guide;
    const info = props.info;
    const steps = stepList(guide, r.steps);
    const done = r.steps.filter((s) => s.done).length;
    const loaded = r.steps[0]?.done ?? false;
    const firstOpen = steps.find((s) => !s.state.done)?.state.id ?? null;
    // 選択中だったステップが完了になった場合は、次の未完了ステップへフォーカスを移す（完了済みステップには操作ボタンを出さない）
    const current = () => {
      const f = focus();
      return f && !r.steps.find((s) => s.id === f)?.done ? f : firstOpen;
    };
    const mark = (id: string, on: boolean) => act(() => host.api.setPluginGuideStep(props.spec, id, on));
    const pluginName = () => info().title;

    const actions = (step: GuideStep | null, state: GuideStepState): JSX.Element => {
      if (!step) {
        return state.done ? null : (
          <div class="plg-step-actions">
            <button type="button" class="primary small" onClick={() => host.restart()}>
              <Icon name="refresh" />
              {S.plugins.restart}
            </button>
          </div>
        );
      }
      const place = (p: GuidePlace) => (
        <button type="button" class="ghost small" onClick={() => host.showPlace(p)}>
          <Icon name="target" />
          {G.showPlace}
        </button>
      );
      const status = statusOf(state);
      const chip = status ? <span class={["plg-status", { ok: status.ok, warn: !status.ok && step.kind === "file" }]}>{status.text}</span> : null;
      switch (step.kind) {
        case "view": {
          const has = host.hasView(step.view!);
          return (
            <div class="plg-step-actions">
              <button
                type="button"
                class="primary small"
                disabled={!has}
                title={has ? undefined : G.viewMissing}
                onClick={() => {
                  host.openView(step.view!);
                  if (!state.done) void mark(step.id, true);
                }}
              >
                {G.open}
              </button>
              {has ? place({ kind: "view", view: step.view!, plugin: pluginName() }) : null}
            </div>
          );
        }
        case "command":
          return (
            <div class="plg-step-actions">
              <button
                type="button"
                class="primary small"
                disabled={!loaded}
                title={loaded ? undefined : G.viewMissing}
                onClick={async () => {
                  const line = await host.insertLines(step.code!.split("\n"));
                  host.notify(line === null ? G.noScenario : G.added(line));
                  if (line !== null) void act(async () => undefined);
                }}
              >
                <Icon name="plus" />
                {G.addToScenario}
              </button>
              {place({ kind: "scenario", plugin: pluginName() })}
              <span class="spacer" />
              {chip}
            </div>
          );
        case "file":
          return (
            <div class="plg-step-actions">
              <button type="button" class="primary small" onClick={() => void act(() => host.api.revealPluginGuideFolder(props.spec, step.id))}>
                <Icon name="folder" />
                {G.openFolder}
              </button>
              <button type="button" class="small" onClick={() => void act(async () => undefined)}>
                <Icon name="refresh" />
                {G.recheck}
              </button>
              <span class="spacer" />
              {chip}
            </div>
          );
        case "cli":
          return (
            <div class="plg-step-actions">
              <span class="proj-soft">{G.runIn}</span>
            </div>
          );
        case "link":
          return (
            <div class="plg-step-actions">
              <button type="button" class="primary small" onClick={() => openSite(step.url!)}>
                {G.openPage}
                <Icon name="popout" />
              </button>
            </div>
          );
        default:
          return null;
      }
    };

    /** ステップ見出し右側の要素（自動判定ステータスバッジまたは手動の「完了にする」ボタン）を返す。 */
    const headRight = (step: GuideStep | null, state: GuideStepState, now: boolean): JSX.Element => {
      if (state.auto) {
        // アクティブな `command` / `file` ステップのステータスバッジはアクション行側に出すため見出し側では省略する（再起動ステップは見出しに表示）
        if (now && step && (step.kind === "command" || step.kind === "file")) return null;
        const status = statusOf(state);
        return status ? <span class={["plg-status", { ok: status.ok, warn: !status.ok && (step === null || step.kind === "file") }]}>{status.text}</span> : null;
      }
      return (
        <label class="plg-done-check" onClick={(e) => e.stopPropagation()}>
          <input type="checkbox" checked={state.done} disabled={!loaded} onChange={(e) => void mark(state.id, e.currentTarget.checked)} />
          {G.markDone}
        </label>
      );
    };

    const image = guide.images[0];
    const caption = tx(guide.caption) || (image ? tx(image.caption) : "");
    const shot = () => image?.src ?? info().thumbnail;
    return (
      <div class="plg-guide">
        <div class="plg-guide-main">
          <header class="plg-guide-head">
            <Thumb src={info().thumbnail ?? image?.src} />
            <div class="plg-guide-name">
              <h2 class="page-title">{info().title}</h2>
              <Show when={info().meta}>
                <span class="proj-soft">{info().meta}</span>
              </Show>
            </div>
            <Show when={info().catalogId}>
              {(id) => (
                <button type="button" class="ghost small" onClick={() => props.openDetail(id())}>
                  {S.plugins.details}
                </button>
              )}
            </Show>
          </header>
          <div class="plg-guide-progress">
            <b>{G.start}</b>
            <span class="proj-soft">{G.progress(done, r.steps.length)}</span>
            <span class="plg-guide-bar" role="progressbar" aria-valuemin={0} aria-valuemax={r.steps.length} aria-valuenow={done}>
              <i style={{ width: `${Math.round((done / Math.max(1, r.steps.length)) * 100)}%` }} />
            </span>
          </div>
          <ol class="plg-steps">
            {steps.map((item, i) => {
                const { step, state } = item;
                const now = () => current() === state.id;
                const wait = !loaded && step !== null;
                const texts = stepTexts(step);
                const code = codeOf(step);
                return (
                  <li
                    class={["plg-step", { done: state.done, now: now(), wait }]}
                    onClick={(e) => {
                      if (state.done || (e.target as HTMLElement).closest("button, input, label, a")) return;
                      setFocus(state.id);
                    }}
                  >
                    <span class="plg-step-no">{state.done ? <Icon name="check" /> : i + 1}</span>
                    <div class="plg-step-body">
                      <div class="plg-step-head">
                        <span class="plg-step-title">{texts.title}</span>
                        <span class="spacer" />
                        {step === null && now() ? (state.done ? null : <span class="plg-status warn">{G.notLoaded}</span>) : headRight(step, state, now())}
                      </div>
                      {state.done ? null : (
                        <>
                          {texts.body && (now() || step !== null) ? <p class="plg-step-text">{texts.body}</p> : null}
                          {step?.kind === "cli" && (step.inputs ?? []).length > 0 ? (
                            <Show when={now()} fallback={<CodeLine code={code!} host={host} copy={false} />}>
                              <CliForm step={step} host={host} values={cliValues} />
                            </Show>
                          ) : code ? (
                            <CodeLine code={code} host={host} copy={now()} />
                          ) : null}
                          {now() ? actions(step, state) : null}
                        </>
                      )}
                    </div>
                  </li>
                );
              })}
          </ol>
        </div>
        <aside class="plg-guide-aside">
          <Show when={shot()}>
            {(src) => (
              <div class="plg-aside-sec">
                <img class="plg-thumbnail" src={src()} alt="" decoding="async" />
                {caption ? <span class="proj-soft">{caption}</span> : null}
              </div>
            )}
          </Show>
          {guide.commands.length > 0 ? (
            <div class="plg-aside-sec">
              <span class="plg-aside-head">{G.commands}</span>
              <CommandList commands={guide.commands} host={host} loaded={loaded} />
            </div>
          ) : null}
          {(guide.links ?? []).length > 0 ? (
            <div class="plg-aside-sec">
              <span class="plg-aside-head">{G.links}</span>
              <div class="plg-cmd-list">
                {guide.links!.map((l) => (
                  <div class="plg-cmd-row is-link">
                    <span class="plg-cmd-text">{tx(l.title)}</span>
                    <button type="button" class="ghost small" onClick={() => openSite(l.url)}>
                      {G.openPage}
                      <Icon name="popout" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          {(guide.notes ?? []).map((n) => (
            <div class="plg-aside-sec">
              <span class="plg-aside-head">{tx(n.title)}</span>
              <p class="plg-note">{tx(n.body)}</p>
            </div>
          ))}
          {(guide.data ?? []).length > 0 ? (
            <div class="plg-aside-sec">
              <span class="plg-aside-head">{G.data}</span>
              {guide.data!.map((d) => (
                <span class="mono proj-soft">{d}</span>
              ))}
            </div>
          ) : null}
        </aside>
      </div>
    );
  };

  return (
    <div class="proj-scroll">
      <Show when={result()} keyed fallback={<p class="proj-empty plg-guide-wait">{G.loading}</p>}>
        {(r) => (typeof r === "string" ? <p class="proj-error plg-guide-wait">{r}</p> : body(r))}
      </Show>
    </div>
  );
}

/** ガイド右カラムの提供コマンド一覧（使用例があるコマンドは「シナリオに追加」で現在の選択行直後へ挿入可能）。 */
function CommandList(props: { commands: readonly ShownCommand[]; host: GuideHost; loaded: boolean }) {
  const en = studioLanguage() === "en";
  return (
    <div class="plg-cmd-list">
      {props.commands.map((c) => {
        const example = en ? (c.exampleEn ?? c.example) : c.example;
        const addable = c.name.startsWith("@") && !!example;
        return (
          <div class={["plg-cmd-row", { "no-add": !addable }]}>
            <span class="plg-cmd-name mono">{c.name}</span>
            <span class="plg-cmd-text" title={tx(c.summary)}>
              {tx(c.summary)}
            </span>
            {addable ? (
              <button
                type="button"
                class="ghost small"
                disabled={!props.loaded}
                title={props.loaded ? example : G.viewMissing}
                onClick={async () => {
                  const line = await props.host.insertLines(example!.split("\n"));
                  props.host.notify(line === null ? G.noScenario : G.added(line));
                  if (line !== null) props.host.changed();
                }}
              >
                {G.add}
              </button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/**
 * 公式プラグインの詳細ページ（スクリーンショット、概要、インストール／はじめにボタン、機能一覧、導入後手順、コマンド一覧）。
 * 本文と画像は、インストール済みならローカルパッケージから、未導入なら公式リリース配布物から開発サーバーが取得する。
 */
export function DetailPage(props: {
  id: string;
  host: Pick<GuideHost, "api" | "notify">;
  entry: () => CatalogPluginInfo | undefined;
  thumbnail?: string | undefined;
  caption?: string | undefined;
  back(): void;
  install(entry: CatalogPluginInfo): void;
  openGuide(spec: string): void;
}) {
  const [guide, setGuide] = createSignal<ShownGuide | string | null | undefined>(undefined);
  props.host.api.catalogGuide(props.id).then(
    (g) => setGuide(g),
    (e: unknown) => setGuide(errorText(e)),
  );
  const [shown, setShown] = createSignal(0);
  const en = studioLanguage() === "en";

  const page = (g: ShownGuide | null, error: string | null): JSX.Element => {
    const c = props.entry();
    const name = c ? (en ? c.nameEn : c.name) : props.id;
    const description = c ? (en ? c.descriptionEn : c.description) : "";
    const images = g && g.images.length > 0 ? g.images.map((im) => ({ src: im.src, caption: tx(im.caption) })) : props.thumbnail ? [{ src: props.thumbnail, caption: props.caption ?? "" }] : [];
    const meta = c ? [c.scope ? S.plugins.scopes[c.scope] : "", c.category ? S.plugins.categories[c.category] : "", c.version].filter(Boolean).join("　") : "";
    const button = (() => {
      if (!c || c.error) return null;
      const current = c.installed !== null && c.added;
      if (current && !c.update) {
        return (
          <>
            <button type="button" class="primary plg-detail-main-btn" onClick={() => props.openGuide(`./plugins/${c.id}`)}>
              {G.start}
            </button>
            <button type="button" class="ghost plg-detail-main-btn" onClick={() => props.install(c)}>
              {S.plugins.reinstall}
            </button>
          </>
        );
      }
      return (
        <button type="button" class="primary plg-detail-main-btn" onClick={() => props.install(c)}>
          {c.update && current ? S.plugins.updateTo(c.version) : c.installed !== null ? S.plugins.reinstall : S.plugins.install}
        </button>
      );
    })();
    const commands = g?.commands ?? [];
    const steps = g ? [{ title: G.restart, body: "", code: null as string | null }, ...g.steps.map((s) => ({ title: tx(s.title), body: tx(s.body), code: codeOf(s) }))] : [];
    return (
      <div class="plg-detail">
        <div>
          <button type="button" class="ghost small" onClick={() => props.back()}>
            <Icon name="back" />
            {G.backToList}
          </button>
        </div>
        <div class="plg-detail-top">
          <div class="plg-gallery">
            {images.length > 0 ? (
              <div class="plg-gallery-main">
                <img src={images[Math.min(shown(), images.length - 1)]!.src} alt={images[Math.min(shown(), images.length - 1)]!.caption} decoding="async" />
                {images[Math.min(shown(), images.length - 1)]!.caption ? <span class="plg-gallery-caption">{images[Math.min(shown(), images.length - 1)]!.caption}</span> : null}
              </div>
            ) : null}
            {images.length > 1 ? (
              <div class="plg-gallery-thumbs">
                {images.map((im, i) => (
                  <button type="button" class={["plg-gallery-thumb", { on: shown() === i }]} aria-label={G.image(i + 1)} aria-pressed={shown() === i ? "true" : "false"} onClick={() => setShown(i)}>
                    <img src={im.src} alt="" decoding="async" />
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <aside class="plg-detail-side">
            <div class="plg-detail-name">
              <h2 class="page-title">{name}</h2>
              {meta ? <span class="proj-soft">{meta}</span> : null}
            </div>
            {description ? <p class="plg-detail-text">{description}</p> : null}
            {button}
            {c?.error ? <p class="proj-error">{c.error}</p> : null}
            <button type="button" class="ghost plg-detail-main-btn" onClick={() => openSite(siteUrl(`/plugins/${props.id}/`, studioLanguage()))}>
              {G.openSite}
              <Icon name="popout" />
            </button>
            {commands.length > 0 || (g?.data ?? []).length > 0 ? <div class="plg-detail-rule" /> : null}
            {commands.length > 0 ? (
              <div class="plg-aside-sec">
                <span class="plg-aside-head">{G.addedCommands}</span>
                <div class="proj-chips">
                  {commands.map((cmd) => (
                    <span class="proj-chip mono">{cmd.name}</span>
                  ))}
                </div>
              </div>
            ) : null}
            {(g?.data ?? []).length > 0 ? (
              <div class="plg-aside-sec">
                <span class="plg-aside-head">{G.data}</span>
                {g!.data!.map((d) => (
                  <span class="mono proj-soft">{d}</span>
                ))}
              </div>
            ) : null}
          </aside>
        </div>
        {error ? <p class="proj-error">{error}</p> : null}
        {g && g.features.length > 0 ? (
          <section class="plg-detail-sec">
            <h3>{G.features}</h3>
            <div class="plg-features">
              {g.features.map((f) => (
                <div class="plg-feature">
                  {f.image ? <img class="plg-thumbnail" src={f.image} alt="" decoding="async" /> : null}
                  <b>{tx(f.title)}</b>
                  <span class="proj-soft">{tx(f.body)}</span>
                </div>
              ))}
            </div>
          </section>
        ) : null}
        {steps.length > 0 ? (
          <section class="plg-detail-sec">
            <h3>{G.afterInstall}</h3>
            <ol class="plg-steps is-plain">
              {steps.map((s, i) => (
                <li class="plg-step">
                  <span class="plg-step-no">{i + 1}</span>
                  <div class="plg-step-body">
                    <span class="plg-step-title">{s.title}</span>
                    {s.body ? <p class="plg-step-text">{s.body}</p> : null}
                    {s.code ? <CodeLine code={s.code} host={props.host} copy={false} /> : null}
                  </div>
                </li>
              ))}
            </ol>
          </section>
        ) : null}
        {commands.length > 0 ? (
          <section class="plg-detail-sec">
            <h3>{G.commandTable}</h3>
            <div class="plg-cmd-table" role="table">
              <div class="plg-cmd-table-row is-head" role="row">
                <span role="columnheader">{G.commandHead}</span>
                <span role="columnheader">{G.summaryHead}</span>
                <span role="columnheader">{G.exampleHead}</span>
              </div>
              {commands.map((cmd) => (
                <div class="plg-cmd-table-row" role="row">
                  <span role="cell" class="plg-cmd-name mono">
                    {cmd.name}
                  </span>
                  <span role="cell">{tx(cmd.summary)}</span>
                  <span role="cell" class="mono plg-cmd-example">
                    {(en ? (cmd.exampleEn ?? cmd.example) : cmd.example) ?? ""}
                  </span>
                </div>
              ))}
            </div>
          </section>
        ) : null}
      </div>
    );
  };

  return (
    <div class="proj-scroll">
      <Show when={guide() !== undefined} fallback={<p class="proj-empty plg-guide-wait">{G.loading}</p>}>
        {(() => {
          const g = guide();
          return typeof g === "string" ? page(null, g) : page(g ?? null, null);
        })()}
      </Show>
    </div>
  );
}
