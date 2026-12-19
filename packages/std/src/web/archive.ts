import type { Expr } from "@liminalia/lang";
import type { Runtime, Value } from "@liminalia/runtime";
import { dataText, systemText, type ArchiveScreenApi, type ArchiveScreenEntry, type DomHost, type RenderContext, type Renderer, type ScreenHandle, type SystemController } from "@liminalia/web";
import { ARCHIVE_FILE, ARCHIVE_SYSTEM_KEY, archiveKnown, archiveReads, archiveRecord, archiveShown, mirrorToSystem, readArchive, readsTouched, shownKeys, type ArchiveData, type ArchiveShown } from "../commands/archive.ts";
import { srcWithFallback } from "./fallback.ts";
import "./archive.css";

/**
 * 図鑑画面（@archive / メニュー / おまけ）の描画と解放通知。
 * data/archive.json が存在するプロジェクトでのみ画面 "archive" を登録する（メニューとおまけに表示され、@archive または @open-screen archive で開く）。
 * 標準システム画面のコンポーネント（lm-screen / lm-tab）で構築するためテーマのスタイルが適用される。
 * カテゴリの表示形式（type）は list（一覧）、timeline（年表）、relations（相関図）、map（地図）の4種類。
 * プロジェクト側が WebPlugin の screens.archive を提供している場合は UI 構築をそちらに委譲し、データと操作 API のみ渡す。
 * 本編プレイ中は現在の周回データと解放条件式に基づいて表示項目を決定し、タイトル画面のおまけからは全セーブ共通の既読解放記録を表示する。
 * 条件式が参照する変数が変化した際（@set、選択肢、所持品、プラグインの変数更新など）に再評価し、新規解放項目をトースト通知する。
 * ページ進行で変化する関数（read() など）または静的に依存変数を特定できない式が含まれる場合は、ページ表示ごとにも再評価する。
 */

type Scope = Record<string, Value>;
const english = () => (document.documentElement.lang || "").toLowerCase().startsWith("en");
/** 現在の表示言語に応じたテキストを返す（英語表示かつ英語フィールドがあればそれを使い、なければ data/archive.json の翻訳または原文を返す）。 */
const pick = (ja: string | undefined, en: string | undefined) => (english() && en ? en : dataText(ARCHIVE_FILE, ja ?? ""));
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const SVG = "http://www.w3.org/2000/svg";
/** 相関図の双方向エッジを曲線でずらすオフセット量（ボード幅・高さに対する %。関係ラベルはその半分の位置に配置する）。 */
const BOW = 16;
const isRecord = (v: unknown): v is Scope => !!v && typeof v === "object" && !Array.isArray(v);

/** 図鑑 UI のシステム文言を取得する（現在の言語の文言を返し、プロジェクト側の UI 文言定義 archive.* で上書き可能）。 */
const T = (k: "title" | "empty" | "fresh" | "related") => systemText().archive[k];

/** 現在解放されている図鑑項目と既読状態を取得する（本編プレイ中は条件式も評価する）。 */
export function currentArchive(data: ArchiveData, runtime: Runtime | null, system: Scope): { shown: ArchiveShown[]; seen: Scope } {
  if (!runtime) {
    const unlocked = isRecord(system[ARCHIVE_SYSTEM_KEY]) ? (system[ARCHIVE_SYSTEM_KEY] as Scope) : {};
    // タイトル画面のおまけから開いた場合は全項目を既読扱いにする（「新」バッジは本編プレイ中のみ表示）
    return { shown: archiveShown(data, { evaluate: null, unlocked }), seen: new Proxy({}, { get: () => true }) as Scope };
  }
  const game = runtime.state.game;
  const record = archiveRecord(game);
  const items = isRecord(game["@items"]) ? (game["@items"] as Scope) : {};
  return { shown: archiveShown(data, { evaluate: (e: Expr) => runtime.eval(e), unlocked: record.unlocked, items }), seen: record.seen };
}

/** 解放済み項目の一覧を図鑑画面描画用のデータ構造（ArchiveScreenEntry）に変換する。 */
export function screenEntries(data: ArchiveData, shown: readonly ArchiveShown[], seen: Scope): ArchiveScreenEntry[] {
  const index = new Map(data.entries.map((e, i) => [e.id, i]));
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  return shown.map((s) => {
    const e = s.entry;
    const sections = s.sections.map(({ section, key }) => ({
      key,
      ...(section.id !== undefined ? { id: section.id } : {}),
      ...(section.title !== undefined ? { title: section.title } : {}),
      ...(section.titleEn !== undefined ? { titleEn: section.titleEn } : {}),
      text: section.text,
      ...(section.textEn !== undefined ? { textEn: section.textEn } : {}),
      fresh: seen[key] !== true,
    }));
    const x = num(e.x);
    const y = num(e.y);
    return {
      id: e.id,
      category: e.category,
      title: e.title,
      ...(e.titleEn !== undefined ? { titleEn: e.titleEn } : {}),
      ...(e.reading !== undefined ? { reading: e.reading } : {}),
      ...(e.image !== undefined ? { image: e.image } : {}),
      ...(e.summary !== undefined ? { summary: e.summary } : {}),
      ...(e.summaryEn !== undefined ? { summaryEn: e.summaryEn } : {}),
      related: (e.related ?? []).filter((r) => shown.some((x) => x.entry.id === r)),
      ...(e.date !== undefined ? { date: e.date } : {}),
      ...(e.dateEn !== undefined ? { dateEn: e.dateEn } : {}),
      order: num(e.order) ?? index.get(e.id) ?? 0,
      ...(x !== undefined ? { x } : {}),
      ...(y !== undefined ? { y } : {}),
      sections,
      links: (s.links ?? []).map(({ link, key }) => ({
        key,
        to: link.to,
        ...(link.label !== undefined ? { label: link.label } : {}),
        ...(link.labelEn !== undefined ? { labelEn: link.labelEn } : {}),
        tone: link.tone === "positive" || link.tone === "negative" ? link.tone : "neutral",
      })),
      fresh: seen[e.id] !== true || sections.some((x) => x.fresh),
    } satisfies ArchiveScreenEntry;
  });
}

/** 図鑑画面へ渡す操作 API オブジェクトを生成する（カスタム screens.archive と標準画面の双方で使用）。 */
export function archiveApi(
  ctx: Pick<RenderContext, "asset">,
  data: ArchiveData,
  o: { shown: readonly ArchiveShown[]; seen: Scope; playing: boolean; entry?: string; close(): void; markSeen(keys: string[]): void; onBack?(handler: () => boolean): void; handle?: ScreenHandle<null> },
): ArchiveScreenApi {
  const h = o.handle;
  const api: ArchiveScreenApi = {
    data: {
      ...(data.title !== undefined ? { title: data.title } : {}),
      ...(data.titleEn !== undefined ? { titleEn: data.titleEn } : {}),
      categories: data.categories.map((c) => ({ ...c })),
    },
    entries: screenEntries(data, o.shown, o.seen),
    ...(o.entry ? { entry: o.entry } : {}),
    playing: o.playing,
    markSeen: (keys) => {
      const fresh = keys.filter((k) => o.seen[k] !== true);
      if (fresh.length === 0) return;
      o.markSeen(fresh);
      for (const k of fresh) o.seen[k] = true;
    },
    text: (ja, en) => pick(ja, en),
    asset: (kind, path) => ctx.asset(kind, path),
    close: () => o.close(),
    onBack: (handler) => (h ? h.onBack(handler) : o.onBack?.(handler)),
    onClose: (listener) => (h ? h.onClose(listener) : () => undefined),
  };
  // カスタム画面が api.leave に設定したクローズ演出を ScreenHandle 側へ中継する
  if (h) {
    Object.defineProperty(api, "leave", {
      get: () => h.leave,
      set: (fn: ArchiveScreenApi["leave"]) => {
        if (fn) h.leave = fn;
        else delete h.leave;
      },
      enumerable: true,
    });
  }
  return api;
}

/**
 * 標準デザインの図鑑画面 DOM を構築する。カテゴリの表示形式（list / timeline / relations / map）に応じて左ペインを描画し、
 * エントリ未指定での起動時やカテゴリ切り替え時には、未読バッジ付き項目（なければ先頭項目）を右ペインに初期表示する。
 */
export function buildArchive(api: ArchiveScreenApi): HTMLElement {
  const root = el("div", "lm-screen lm-archive");
  const head = el("div", "lm-screen-header");
  head.append(el("h2", "lm-screen-title", api.text(api.data.title, api.data.titleEn) || T("title")));
  const tabs = el("nav", "lm-tabs");
  head.append(tabs);
  const close = el("button", "lm-button lm-close", systemText().close);
  close.type = "button";
  close.addEventListener("click", (e) => {
    e.stopPropagation();
    api.close();
  });
  head.append(close);
  const body = el("div", "lm-archive-body");
  const list = el("div", "lm-archive-list");
  const detail = el("div", "lm-archive-detail");
  body.append(list, detail);
  root.append(head, body);
  root.addEventListener("click", (e) => e.stopPropagation());
  const entries = api.entries;
  const byId = new Map(entries.map((s) => [s.id, s]));
  const categories = api.data.categories.filter((c) => entries.some((s) => s.category === c.id));
  let category = (api.entry && byId.get(api.entry)?.category) || categories[0]?.id || "";
  let current = api.entry && byId.has(api.entry) ? api.entry : "";
  /** この画面を開いている間に閲覧したキー集合（追記セクションの「新」表示は画面を閉じるまで維持するため別途保持）。 */
  const read = new Set<string>();
  const isFresh = (s: ArchiveScreenEntry) => s.fresh && !(read.has(s.id) && s.sections.every((x) => !x.fresh || read.has(x.key)));

  /** エントリ選択ボタンを生成する（一覧・年表・相関図・地図で共通）。 */
  const itemButton = (s: ArchiveScreenEntry, cls: string, inner: (HTMLElement | string)[]) => {
    const b = el("button", cls);
    b.type = "button";
    b.dataset.entry = s.id;
    b.setAttribute("aria-pressed", String(s.id === current));
    b.setAttribute("aria-label", api.text(s.title, s.titleEn));
    b.append(...inner);
    if (isFresh(s)) b.append(el("span", "lm-archive-fresh", T("fresh")));
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      showEntry(s.id);
    });
    return b;
  };
  const face = (s: ArchiveScreenEntry) => {
    if (!s.image) return [];
    const img = el("img", "lm-archive-node-image");
    img.alt = "";
    img.src = api.asset("images", s.image);
    return [img];
  };
  /** 相関図・マップ上の各ノード座標を算出する（座標未指定の項目は円周上に均等配置する）。 */
  const placeOf = (items: readonly ArchiveScreenEntry[]) => {
    const missing = items.filter((s) => s.x === undefined || s.y === undefined);
    return new Map(
      items.map((s) => {
        if (s.x !== undefined && s.y !== undefined) return [s.id, { x: s.x, y: s.y }];
        const i = missing.indexOf(s);
        const a = (i / Math.max(1, missing.length)) * Math.PI * 2 - Math.PI / 2;
        return [s.id, { x: 50 + Math.cos(a) * 36, y: 50 + Math.sin(a) * 36 }];
      }),
    );
  };

  /** 指定カテゴリの項目を表示順にソートして返す（年表は日付順、読み順指定の一覧は読み仮名順、それ以外は定義順）。 */
  const ordered = (categoryId: string): ArchiveScreenEntry[] => {
    const c = api.data.categories.find((x) => x.id === categoryId);
    const items = entries.filter((s) => s.category === categoryId);
    if (c?.type === "timeline") return items.sort((a, b) => a.order - b.order);
    if ((c?.type ?? "list") === "list" && c?.sort === "reading") return items.sort((a, b) => (a.reading ?? a.title).localeCompare(b.reading ?? b.title, "ja"));
    return items;
  };
  /** カテゴリ表示時に初期表示するエントリ ID を返す（未読項目があれば優先し、なければ先頭項目）。 */
  const firstOf = (categoryId: string): string | null => {
    const items = ordered(categoryId);
    return (items.find(isFresh) ?? items[0])?.id ?? null;
  };

  const showList = () => {
    for (const b of tabs.children) b.setAttribute("aria-pressed", String((b as HTMLElement).dataset.category === category));
    const c = api.data.categories.find((x) => x.id === category);
    const type = c?.type ?? "list";
    body.dataset.type = type;
    const items = ordered(category);
    if (items.length === 0) {
      list.replaceChildren(el("p", "lm-archive-empty", T("empty")));
      return;
    }
    if (type === "timeline") {
      list.replaceChildren(
        ...items.map((s) => {
          const date = api.text(s.date, s.dateEn);
          return itemButton(s, "lm-archive-item lm-archive-event", [el("span", "lm-archive-event-date", date), el("span", "lm-archive-item-title", api.text(s.title, s.titleEn))]);
        }),
      );
      return;
    }
    if (type === "relations" || type === "map") {
      const outer = el("div", "lm-archive-board");
      outer.dataset.type = type;
      // 背景画像がある場合は画像のアスペクト比に合わせたコンテナに配置し、なければペイン全体を使う
      const board = el("div", "lm-archive-board-inner");
      outer.append(board);
      if (c?.map) {
        board.dataset.image = "true";
        const img = el("img", "lm-archive-board-image");
        img.alt = "";
        const fit = () => {
          if (img.naturalWidth > 0 && img.naturalHeight > 0) board.style.setProperty("--lm-archive-ratio", `${img.naturalWidth / img.naturalHeight}`);
        };
        img.addEventListener("load", fit);
        // マップ選択コマンドと同様に backgrounds/ を優先して探し、なければ旧配置の images/ にフォールバックする
        srcWithFallback(img, [api.asset("backgrounds", c.map), api.asset("images", c.map)]);
        if (img.complete) fit();
        board.append(img);
      }
      const at = placeOf(items);
      if (type === "relations") {
        const svg = document.createElementNS(SVG, "svg");
        svg.setAttribute("class", "lm-archive-lines");
        svg.setAttribute("viewBox", "0 0 100 100");
        svg.setAttribute("preserveAspectRatio", "none");
        svg.setAttribute("aria-hidden", "true");
        const labels: HTMLElement[] = [];
        // 双方向リンク（A→B と B→A の両方）がある場合は線が重ならないよう進行方向左側へ孤状にずらす
        const pairs = new Set(items.flatMap((s) => s.links.map((l) => `${s.id}>${l.to}`)));
        for (const s of items) {
          for (const l of s.links) {
            const a = at.get(s.id);
            const b = at.get(l.to);
            if (!a || !b) continue;
            const both = pairs.has(`${l.to}>${s.id}`) && l.to !== s.id;
            const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
            let line: SVGElement;
            if (both) {
              // a→b ベクトルの左法線方向へ BOW だけずらした二次ベジェ制御点を求め、曲線の頂点（オフセットの半分）にラベルを置く
              const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
              const n = { x: (b.y - a.y) / len, y: -(b.x - a.x) / len };
              const c = { x: mid.x + n.x * BOW, y: mid.y + n.y * BOW };
              line = document.createElementNS(SVG, "path");
              line.setAttribute("d", `M ${a.x} ${a.y} Q ${c.x} ${c.y} ${b.x} ${b.y}`);
              line.setAttribute("fill", "none");
              mid.x += (n.x * BOW) / 2;
              mid.y += (n.y * BOW) / 2;
            } else {
              line = document.createElementNS(SVG, "line");
              line.setAttribute("x1", String(a.x));
              line.setAttribute("y1", String(a.y));
              line.setAttribute("x2", String(b.x));
              line.setAttribute("y2", String(b.y));
            }
            line.setAttribute("class", `lm-archive-line lm-archive-line--${l.tone}`);
            line.setAttribute("vector-effect", "non-scaling-stroke");
            line.dataset.link = l.key;
            svg.append(line);
            const text = api.text(l.label, l.labelEn);
            if (text) {
              const tag = el("span", `lm-archive-line-label lm-archive-line-label--${l.tone}`, text);
              tag.style.left = `${mid.x}%`;
              tag.style.top = `${mid.y}%`;
              labels.push(tag);
            }
          }
        }
        board.append(svg, ...labels);
      }
      for (const s of items) {
        const p = at.get(s.id)!;
        const b = itemButton(s, type === "map" ? "lm-archive-node lm-archive-marker" : "lm-archive-node", [...(type === "map" ? [el("span", "lm-archive-marker-dot")] : face(s)), el("span", "lm-archive-node-title", api.text(s.title, s.titleEn))]);
        b.style.left = `${p.x}%`;
        b.style.top = `${p.y}%`;
        board.append(b);
      }
      list.replaceChildren(outer);
      return;
    }
    list.replaceChildren(...items.map((s) => itemButton(s, "lm-archive-item", [el("span", "lm-archive-item-title", api.text(s.title, s.titleEn))])));
  };

  /**
   * 指定エントリの詳細を右ペインに表示する。
   * picked が false の場合（画面オープン時やタブ切り替え時の自動初期表示）はプレイヤーが明示選択していないため既読にせず、「新」バッジを維持する。
   */
  const showEntry = (id: string, picked = true) => {
    const s = byId.get(id);
    if (!s) return;
    current = id;
    if (s.category !== category) category = s.category;
    const wasFresh = new Set(picked ? [...(s.fresh && !read.has(s.id) ? [s.id] : []), ...s.sections.filter((x) => x.fresh && !read.has(x.key)).map((x) => x.key)] : []);
    const out: HTMLElement[] = [];
    if (s.image) {
      const img = el("img", "lm-archive-image");
      img.alt = "";
      img.src = api.asset("images", s.image);
      out.push(img);
    }
    out.push(el("h3", "lm-archive-title", api.text(s.title, s.titleEn)));
    const date = api.text(s.date, s.dateEn);
    if (date) out.push(el("p", "lm-archive-reading lm-archive-date", date));
    // 読み仮名は日本語表示時のみ表示する
    if (s.reading && (document.documentElement.lang || "ja").toLowerCase().startsWith("ja")) out.push(el("p", "lm-archive-reading", s.reading));
    const summary = api.text(s.summary, s.summaryEn);
    if (summary) out.push(el("p", "lm-archive-summary", summary));
    for (const section of s.sections) {
      const part = el("section", "lm-archive-section");
      if (section.fresh && !read.has(section.key)) part.dataset.fresh = "true";
      const heading = api.text(section.title, section.titleEn);
      if (heading) part.append(el("h4", "lm-archive-section-title", heading));
      for (const para of api.text(section.text, section.textEn).split(/\n+/)) part.append(el("p", "lm-archive-text", para));
      out.push(part);
    }
    // 相関図のリンク（この項目から出るリンクと、この項目へ向かうリンクの両方）から関連項目を集める
    const relations = [...s.links.map((l) => ({ other: l.to, label: api.text(l.label, l.labelEn) })), ...entries.flatMap((x) => x.links.filter((l) => l.to === s.id).map((l) => ({ other: x.id, label: api.text(l.label, l.labelEn) })))];
    const related = [...new Set([...s.related, ...relations.map((r) => r.other)])].filter((r) => byId.has(r) && r !== s.id);
    if (related.length > 0) {
      const nav = el("div", "lm-archive-related");
      nav.append(el("span", "lm-archive-related-label", T("related")));
      for (const r of related) {
        const label = relations.find((x) => x.other === r && x.label)?.label;
        const name = api.text(byId.get(r)!.title, byId.get(r)!.titleEn);
        const b = el("button", "lm-button lm-archive-link", label ? `${name}（${label}）` : name);
        b.type = "button";
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          showEntry(r);
        });
        nav.append(b);
      }
      out.push(nav);
    }
    detail.replaceChildren(...out);
    detail.scrollTop = 0;
    // 既読として記録する（項目一覧の「新」バッジを消し、追記セクションのハイライトはこの画面表示中のみ維持する）
    api.markSeen([...wasFresh]);
    for (const k of wasFresh) read.add(k);
    showList();
  };

  for (const c of categories) {
    const b = el("button", "lm-tab", api.text(c.label, c.labelEn));
    b.type = "button";
    b.dataset.category = c.id;
    b.dataset.type = c.type ?? "list";
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      category = c.id;
      // 切り替えたカテゴリの初期項目を表示する（未読項目優先、なければ先頭項目。自動表示のため既読にはしない）
      const first = firstOf(c.id);
      if (first) showEntry(first, false);
      else showList();
    });
    tabs.append(b);
  }
  showList();
  // @archive id=... で項目指定して開いた場合は既読にし、未指定で開いた場合は初期項目を表示するだけに留める（未読のまま）
  const picked = current !== "";
  current ||= firstOf(category) ?? "";
  if (current) showEntry(current, picked);
  else if (entries.length === 0) detail.append(el("p", "lm-archive-empty", T("empty")));
  return root;
}

/** data/archive.json の読み込みキャッシュ（ファイルが存在しないプロジェクトでは null）。 */
let loaded: Promise<ArchiveData | null> | null = null;
const loadArchive = (ctx: Pick<RenderContext, "loadData">) => (loaded ??= ctx.loadData(ARCHIVE_FILE).then(readArchive, () => null));

/** 図鑑画面のルート要素を生成する（プロジェクトのカスタム screens.archive があればそちらを使い、なければ標準 UI を構築する）。 */
function archiveContent(system: SystemController, ctx: Pick<RenderContext, "asset">, data: ArchiveData, h: ScreenHandle<null>, entry?: string): HTMLElement {
  const rt = system.mode === "game" ? system.runtime : null;
  const { shown, seen } = currentArchive(data, rt, system.systemVariables ?? {});
  const api = archiveApi(ctx, data, {
    shown,
    seen,
    playing: rt !== null,
    ...(entry ? { entry } : {}),
    close: () => h.close(null),
    markSeen: (keys) => {
      const now = system.mode === "game" ? system.runtime : null;
      if (now) for (const k of keys) archiveRecord(now.state.game).seen[k] = true;
    },
    handle: h,
  });
  const custom = system.standardScreens?.archive;
  return custom ? custom(api) : buildArchive(api);
}

/** system.openScreen 経由で図鑑画面を開く（entry は初期選択する項目 ID）。 */
function openArchive(system: SystemController, ctx: Pick<RenderContext, "asset">, data: ArchiveData, entry?: string): ScreenHandle<null> | null {
  if (!system.openScreen) return null;
  return system.openScreen<null>((h) => archiveContent(system, ctx, data, h, entry), { name: "archive", closeOnBack: true, allowMenu: true });
}

/**
 * 新規解放された図鑑項目または追記セクションをトースト通知する。
 * ctx.notify を使うため連続解放時はキューに積まれ、全画面演出中は待機し、スキップ中は短縮される。同時に複数解放された場合は件数表示にまとめる。
 */
function announce(ctx: Pick<RenderContext, "notify">, titles: readonly string[], kind: "entry" | "section"): void {
  if (titles.length === 0) return;
  const t = systemText().archive;
  const text = titles.length > 1 ? (kind === "entry" ? t.addedMany(titles.length) : t.updatedMany(titles.length)) : kind === "entry" ? t.added(titles[0]!) : t.updated(titles[0]!);
  ctx.notify(text);
}

/**
 * 図鑑機能を初期化する（WebPlugin の ready フックから呼ばれる）。data/archive.json がなければ何もしない。
 * 画面 "archive" を登録し、解放条件式が依存する変数の変更を監視して新規解放時に通知を出す。
 */
export async function setupArchive(host: DomHost, system: SystemController): Promise<void> {
  const ctx = host.context;
  const data = await loadArchive(ctx);
  if (!data) return;
  system.defineScreen?.("archive", (h: ScreenHandle) => archiveContent(system, ctx, data, h as ScreenHandle<null>), {
    // 画面タイトルは開くたびに現在の言語で解決する（data/archive.json の title / titleEn を優先し、なければシステム文言 archive.title）
    label: new Proxy({} as Record<string, string>, { get: (_target, lang) => (lang === "en" && data.titleEn ? data.titleEn : data.title ? dataText(ARCHIVE_FILE, data.title) : "") || systemText().archive.title }),
    menu: true,
    closeOnBack: true,
    // 本編中に @open-screen archive で開いた場合も上からメニュー・セーブ・バックログ・コンフィグを開けるようにする
    allowMenu: true,
    extra: () => {
      const all = system.systemVariables?.[ARCHIVE_SYSTEM_KEY];
      return isRecord(all) && Object.keys(all).length > 0;
    },
  });
  // 条件式が参照する依存キー集合。変数変更時は該当キーに影響する場合のみ再スキャンする
  const reads = archiveReads(data);
  const everyPage = reads.has("page") || reads.has("*");
  /** 解放状態を再評価する（first が true の初回スキャン時点で既に解放済みの項目は通知しない）。 */
  const scan = (runtime: Runtime, first: boolean, skipping: boolean) => {
    const game = runtime.state.game;
    first ||= archiveRecord(game).known === null;
    const known = archiveKnown(game);
    const { shown } = currentArchive(data, runtime, system.systemVariables ?? {});
    const keys = shownKeys(shown).filter((k) => known[k] !== true);
    if (keys.length === 0) return;
    for (const k of keys) known[k] = true;
    mirrorToSystem(system.systemVariables ?? {}, keys);
    system.persist?.();
    // 初回スキャン時点で解放されている項目（初期解放項目やロードしたセーブデータで解放済みの項目）は通知対象外にする
    if (first && Object.keys(known).length === keys.length) return;
    if (data.notify === false || skipping) return;
    const added = shown.filter((x) => keys.includes(x.entry.id));
    const updated = shown.filter((x) => !keys.includes(x.entry.id) && x.sections.some((y) => keys.includes(y.key)));
    announce(ctx, added.map((x) => pick(x.entry.title, x.entry.titleEn)), "entry");
    announce(ctx, updated.map((x) => pick(x.entry.title, x.entry.titleEn)), "section");
  };
  let rt: Runtime | null = null;
  let unwatch: (() => void) | null = null;
  let queued = false;
  /** セーブデータのロード等でランタイム状態が巻き戻された際は、通知を出さずに既知の解放状態を同期し直す。 */
  let revision = -1;
  const baseline = (runtime: Runtime) => {
    revision = runtime.restoreRevision;
    scan(runtime, true, true);
  };
  /** アクティブな Runtime インスタンスが切り替わったら変数変更リスナーを張り直し、現在の解放状態を通知なしで記録する。 */
  const follow = (runtime: Runtime) => {
    unwatch?.();
    rt = runtime;
    baseline(runtime);
    unwatch =
      runtime.onVariableChange?.((path) => {
        if (queued || !readsTouched(reads, path)) return;
        // 同一コマンド内で複数の変数が連続更新されてもマイクロタスクで1回のスキャンにまとめる
        queued = true;
        queueMicrotask(() => {
          queued = false;
          if (system.mode !== "game" || system.runtime !== runtime) return;
          if (runtime.restoreRevision !== revision) baseline(runtime);
          else scan(runtime, false, ctx.skipping || system.status?.skip === true);
        });
      }) ?? null;
  };
  system.onStatusChange?.((s) => {
    if (s.mode !== "game" || !system.runtime) return;
    const runtime = system.runtime;
    if (runtime !== rt) follow(runtime);
    else if (runtime.restoreRevision !== revision) baseline(runtime);
    else if (everyPage && s.waiting) scan(runtime, false, s.skip);
  });
  // 非同期ロード完了時点で既にゲーム本編が開始されていれば現在の Runtime を即座に監視対象にする
  if (system.mode === "game" && system.runtime) follow(system.runtime);
}

export const renderers: Record<string, Renderer> = {
  "archive-unlock": async (ctx, args) => {
    if (args.notify === false || ctx.skipping || (args.fresh !== "entry" && args.fresh !== "section")) return;
    const data = await loadArchive(ctx);
    if (!data || data.notify === false) return;
    const entry = data.entries.find((e) => e.id === args.id);
    if (entry) announce(ctx, [pick(entry.title, entry.titleEn)], args.fresh);
  },
  archive: async (ctx, args) => {
    const data = await loadArchive(ctx);
    const system = ctx.system?.controller;
    if (!data || !system) return;
    const handle = openArchive(system, ctx, data, typeof args.id === "string" ? args.id : undefined);
    if (!handle) return;
    // 自動録画（lim shot --video）時は閲覧用の待機時間を置いてから自動で閉じるよう選択肢フックを登録する
    const withdraw = ctx.offer?.({ options: [systemText().close], proceed: 0, choose: () => handle.close() });
    await handle.result.finally(() => withdraw?.());
  },
};
