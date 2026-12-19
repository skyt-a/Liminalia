import { chapterHeading, type Cast, type ChapterInfo, type ExtraAchievement, type ExtraCg, type ExtraChapter, type ExtraCharacter, type ExtraConfig, type ExtraGlossary, type ExtraMovie, type ExtraMusic, type ExtraReplay } from "@liminalia/lang";
import type { Value } from "@liminalia/runtime";
import type { AudioPlayer } from "../audio.ts";
import { lazyThumb, THUMB_SIZE } from "./thumbs.ts";
import type { AssetKind } from "../dom-host.ts";
import { formatDate, TEXT } from "./strings.ts";
import { button, el, header, swallow } from "./ui.ts";
import { playSound } from "../ui-parts.ts";

export type ExtraTab = "cg" | "replay" | "music" | "movies" | "characters" | "chapters" | "glossary" | "achievements" | "endings";

export const EXTRA_TABS: readonly ExtraTab[] = ["cg", "replay", "music", "movies", "characters", "chapters", "glossary", "achievements", "endings"];

/** おまけ画面のエンディング一覧の1項目（シナリオから生成されたフローチャートの終端シーン情報）。 */
export interface ExtraEnding {
  /** 一覧表示用のエンディング名（種別ラベルと title= を組み合わせた翻訳済み文字列）。 */
  name: string;
  /** エンディング種別キー（ending= の "bad" 等。未指定時は空文字）。 */
  kind: string;
  /** シーンの見出し（該当シーンの冒頭本文など）。 */
  title: string;
  reached: boolean;
  /** 該当シーンからプレイを再開するコールバック（到達時のスナップショットが存在する場合のみ設定。確認ダイアログは呼び出し側で行う）。 */
  jump?(): void;
}

/** 全セーブ共通のシステム変数から指定キーの解放済みマップを取得する。 */
const unlockedSet = (system: Record<string, Value>, key: string): Record<string, Value> => {
  const v = system[key];
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, Value>) : {};
};

/** システム変数からおまけ各カテゴリの解放状態判定ヘルパーを生成する。 */
export function extraState(_extra: ExtraConfig, system: Record<string, Value>) {
  const cg = unlockedSet(system, "cg_unlocked");
  const replay = unlockedSet(system, "replay_unlocked");
  const music = unlockedSet(system, "bgm_heard");
  const achievements = unlockedSet(system, "achievements");
  const glossary = unlockedSet(system, "glossary_unlocked");
  const chapters = unlockedSet(system, "chapters_unlocked");
  const movies = unlockedSet(system, "movies_seen");
  const sprites = unlockedSet(system, "sprites_seen");
  const progress = unlockedSet(system, "achievement_progress");
  return {
    /** カウント型実績の現在進捗値を返す（未記録時は 0、解除済みの場合は goal 以上の値を保証する）。 */
    achievementProgress: (a: ExtraAchievement): number => {
      const v = progress[a.id];
      const n = typeof v === "number" ? v : 0;
      return achievements[a.id] && typeof a.goal === "number" ? Math.max(n, a.goal) : n;
    },
    movie: (m: ExtraMovie) => !!movies[m.file],
    /** キャラクターごとの閲覧済み立ち絵差分マップ（立ち絵セット名 → 差分名マップ）を返す。未閲覧の場合は null。 */
    character: (c: ExtraCharacter): Record<string, Record<string, Value>> | null => {
      const seen = sprites[c.who];
      return seen && typeof seen === "object" && !Array.isArray(seen) && Object.keys(seen).length > 0 ? (seen as Record<string, Record<string, Value>>) : null;
    },
    glossary: (g: ExtraGlossary) => !!glossary[g.id],
    chapter: (c: ExtraChapter) => !!chapters[c.id],
    cgImages: (c: ExtraCg) => (c.images ?? []).filter((i) => !!cg[i]),
    replay: (r: ExtraReplay) => !!replay[r.id],
    music: (m: ExtraMusic) => !!music[m.file],
    achievement: (a: ExtraAchievement): string | null => {
      const v = achievements[a.id];
      return v ? (typeof v === "string" ? v : "") : null;
    },
  };
}

/** カテゴリごとの達成件数（解放数 / 総数）。 */
export interface CompletionCount {
  done: number;
  total: number;
}

/**
 * おまけ要素およびシナリオ全体のコンプリート率情報。
 * read は既読本文ページ数、endings は到達エンディング数（フローチャート未取得時は null）、
 * cg / replay / music / movies / achievements は各おまけカテゴリの解放数。
 * rate は総数が 1 以上の全カテゴリの達成率を単純平均した全体コンプリート率（0〜1）。
 */
export interface Completion {
  read: CompletionCount | null;
  endings: CompletionCount | null;
  cg: CompletionCount;
  replay: CompletionCount;
  music: CompletionCount;
  movies: CompletionCount;
  achievements: CompletionCount;
  rate: number;
}

/** おまけ各カテゴリの解放状態とフローチャートの既読・エンディング集計からコンプリート率を算出する。 */
export function extraCompletion(extra: ExtraConfig | undefined, system: Record<string, Value>, flow: { read: CompletionCount; endings: CompletionCount } | null = null): Completion {
  const s = extraState(extra ?? {}, system);
  const count = <T>(list: readonly T[] | undefined, done: (x: T) => number, size: (x: T) => number = () => 1): CompletionCount => ({
    done: (list ?? []).reduce((n, x) => n + done(x), 0),
    total: (list ?? []).reduce((n, x) => n + size(x), 0),
  });
  const out: Omit<Completion, "rate"> = {
    read: flow?.read ?? null,
    endings: flow?.endings ?? null,
    cg: count(extra?.cg, (c) => s.cgImages(c).length, (c) => (c.images ?? []).length),
    replay: count(extra?.replay, (r) => Number(s.replay(r))),
    music: count(extra?.music, (m) => Number(s.music(m))),
    movies: count(extra?.movies, (m) => Number(s.movie(m))),
    achievements: count(extra?.achievements, (a) => Number(s.achievement(a) !== null)),
  };
  const parts = Object.values(out).filter((c): c is CompletionCount => c !== null && c.total > 0);
  return { ...out, rate: parts.length > 0 ? parts.reduce((n, c) => n + Math.min(1, c.done / c.total), 0) / parts.length : 0 };
}

/** おまけ設定にエントリが存在する有効なタブ一覧を返す。 */
export function extraTabs(extra: ExtraConfig | undefined): ExtraTab[] {
  return EXTRA_TABS.filter((t) => (t === "endings" ? extra?.endings === true : (extra?.[t]?.length ?? 0) > 0));
}

/** おまけ要素がいずれか1件以上解放されているか判定する（タイトル画面の「おまけ」表示判定用）。 */
export function anyExtraUnlocked(extra: ExtraConfig | undefined, system: Record<string, Value>): boolean {
  if (!extra) return false;
  const s = extraState(extra, system);
  return (
    (extra.cg ?? []).some((c) => s.cgImages(c).length > 0) ||
    (extra.replay ?? []).some(s.replay) ||
    (extra.music ?? []).some(s.music) ||
    (extra.glossary ?? []).some(s.glossary) ||
    (extra.chapters ?? []).some(s.chapter) ||
    (extra.movies ?? []).some(s.movie) ||
    (extra.characters ?? []).some((c) => s.character(c) !== null) ||
    (extra.achievements ?? []).some((a) => s.achievement(a) !== null)
  );
}

export interface ExtraScreenOptions {
  extra: ExtraConfig;
  system: Record<string, Value>;
  asset(kind: AssetKind, path: string): string;
  audio: AudioPlayer;
  /** 回想シーンを再生する（おまけ画面のクローズは呼び出し側で行う）。 */
  replay(entry: ExtraReplay): void;
  /** 指定チャプターからプレイを再開する（確認ダイアログと画面クローズは呼び出し側で行う）。 */
  startChapter(chapter: ExtraChapter): void;
  /** 立ち絵鑑賞用: キャスト定義（立ち絵セットと差分一覧）および差分画像 URL 生成関数（パーツ合成時は合成済み URL）。 */
  cast?: Cast;
  sprite?(who: string, appearance: string, variant: string): Promise<string>;
  close(): void;
  tab?: ExtraTab;
  /** タブバー末尾に追加表示するカスタム画面起動ボタン一覧（defineScreen の extra 指定分）。 */
  screens?: readonly { label: string; open(): void }[];
  /** コンプリート率の非同期取得 Promise（フローチャート読み込み完了後にヘッダー下へ表示する）。 */
  completion?: Promise<Completion>;
  /** チャプター定義一覧（liminalia.json の chapters。CG の chapter 指定をグループ見出しに解決するために使用）。 */
  chapters?: readonly ChapterInfo[];
  /** エンディング一覧の非同期取得 Promise（extra.endings 有効時、フローチャート読み込み後に解決）。 */
  endings?: Promise<readonly ExtraEnding[]>;
}

export interface ExtraScreen {
  el: HTMLElement;
  /** Esc / 右クリック時の戻る処理。CG・ムービービューア表示中ならビューアのみ閉じて true を返し、一覧表示中なら false を返す。 */
  back(): boolean;
  /** おまけ画面を閉じる際のクリーンアップ処理（音楽鑑賞の再生停止など）。 */
  dispose(): void;
}

/** 直近に開いていたタブの記憶。 */
let lastTab: ExtraTab | null = null;
/** CG タブで直近に選択していたグループ名（group またはチャプター見出し）。 */
let lastGroup: string | null = null;

/** CG ビューアの最大ズーム倍率。 */
const CG_ZOOM_MAX = 4;

/**
 * おまけ（Extra）画面を生成する。liminalia.json の extra に定義されたカテゴリをタブで切り替えて表示する。
 * 未解放の項目はサムネイル・タイトルを伏せて表示する（実績のみ hidden でなければタイトルと条件説明を表示する）。
 */
export function createExtra(o: ExtraScreenOptions): ExtraScreen {
  const s = extraState(o.extra, o.system);
  const tabs = extraTabs(o.extra);
  const root = el("div", "lm-screen lm-extra");
  swallow(root);
  const body = el("div", "lm-extra-body");
  const nav = el("nav", "lm-tabs");
  const tabButtons = new Map<ExtraTab, HTMLButtonElement>();
  /** 音楽タブで現在再生中のトラック情報。 */
  let playing: { file: string; row: HTMLButtonElement } | null = null;
  /** サウンドテスト（音楽タブ）の再生状態（別タブへ切り替えても状態を維持する）。 */
  const music: { index: number | null; paused: boolean; repeat: "all" | "one" | "none"; shuffle: boolean; seeking: boolean } = { index: null, paused: false, repeat: "all", shuffle: false, seeking: false };
  let viewer: HTMLElement | null = null;

  for (const t of tabs) {
    const b = button("lm-tab", TEXT.extra.tabs[t], () => show(t));
    tabButtons.set(t, b);
    nav.append(b);
  }
  for (const s of o.screens ?? []) nav.append(button("lm-tab", s.label, () => s.open()));
  const summary = el("div", "lm-extra-summary");
  root.append(header(TEXT.extra.heading, o.close, nav), summary, body);
  // コンプリート率サマリー（全体および総数1以上の各項目）を描画する
  void o.completion?.then((c) => {
    const pct = (n: number) => Math.floor(n * 100);
    const item = (label: string, x: CompletionCount | null, percent = false) => (x && x.total > 0 ? [el("span", "lm-extra-summary-item", percent ? TEXT.extra.completionPercent(label, pct(x.done / x.total)) : TEXT.extra.completionCount(label, x.done, x.total))] : []);
    summary.replaceChildren(
      el("span", "lm-extra-summary-item is-total", TEXT.extra.completionPercent(TEXT.extra.completion, pct(c.rate))),
      ...item(TEXT.extra.completionRead, c.read, true),
      ...item(TEXT.extra.tabs.cg, c.cg),
      ...item(TEXT.extra.tabs.replay, c.replay),
      ...item(TEXT.extra.completionEndings, c.endings),
      ...item(TEXT.extra.tabs.achievements, c.achievements),
    );
  });

  function show(tab: ExtraTab): void {
    lastTab = tab;
    for (const [t, b] of tabButtons) b.setAttribute("aria-pressed", String(t === tab));
    body.replaceChildren(
      tab === "cg"
        ? cgGrid()
        : tab === "replay"
          ? replayGrid()
          : tab === "music"
            ? musicList()
            : tab === "movies"
              ? movieGrid()
              : tab === "characters"
                ? characterView()
                : tab === "chapters"
                  ? chapterList()
                  : tab === "glossary"
                    ? glossaryList()
                    : tab === "endings"
                      ? endingList()
                      : achievementList(),
    );
  }

  /** サムネイルタイルを1枚生成する。locked が true の場合は画像とタイトルを伏せる。 */
  function tile(image: string | null, title: string, locked: boolean, onOpen: () => void, folder: "backgrounds" | "characters" = "backgrounds", shrink = false): HTMLElement {
    const frame = el("span", "lm-extra-thumb");
    if (!locked && image) {
      const img = el("img");
      img.alt = "";
      img.draggable = false;
      // 専用サムネイルが未指定の CG は遅延縮小サムネイルを生成して表示する（フル解像度画像を一覧で保持し続けないため）
      if (shrink) lazyThumb(img, o.asset(folder, image), THUMB_SIZE);
      else {
        img.src = o.asset(folder, image);
        img.loading = "lazy";
      }
      frame.append(img);
    } else {
      frame.append(el("span", "lm-extra-locked", TEXT.extra.locked));
    }
    const b = button("lm-extra-tile", "", onOpen);
    b.append(frame, el("span", "lm-extra-title", locked ? TEXT.extra.unknown : title));
    b.disabled = locked;
    return b;
  }

  /** CG エントリの所属グループ名を返す（group 指定を優先し、無ければ chapter に対応するチャプター名、どちらも無ければ null）。 */
  const groupOf = (c: ExtraCg): string | null => {
    if (typeof c.group === "string" && c.group !== "") return c.group;
    const chapter = c.chapter ? o.chapters?.find((x) => x.id === c.chapter) : undefined;
    return chapter ? chapterHeading(chapter) : null;
  };

  /**
   * CG ギャラリー一覧を生成する。グループ（group またはチャプター）が2つ以上ある場合はサブタブで切り替え、グループごとの解放数・達成率を表示する。
   * タイルを選択するとそのグループ内の解放済み CG を順番に閲覧できるフルスクリーンビューア（openViewer）を開く。
   */
  function cgGrid(): HTMLElement {
    const all = o.extra.cg ?? [];
    const groups = [...new Set(all.map(groupOf))];
    const wrap = el("div", "lm-extra-cg");
    const grid = el("div", "lm-extra-grid");
    const progress = el("p", "lm-extra-progress");
    const groupTabs = el("div", "lm-tabs lm-extra-groups");
    const showGroup = (group: string | null) => {
      lastGroup = group;
      for (const b of groupTabs.querySelectorAll<HTMLButtonElement>("button")) b.setAttribute("aria-pressed", String(b.dataset.group === (group ?? "")));
      const entries = groups.length > 1 ? all.filter((c) => groupOf(c) === group) : all;
      const done = entries.reduce((n, c) => n + s.cgImages(c).length, 0);
      const total = entries.reduce((n, c) => n + (c.images ?? []).length, 0);
      progress.textContent = TEXT.extra.rate(done, total);
      // 解放済み差分を1枚以上持つ CG のみをビューアの前後送り対象にする
      const open = entries.filter((c) => s.cgImages(c).length > 0);
      grid.replaceChildren(
        ...entries.map((c) => {
          const images = s.cgImages(c);
          const thumb = c.thumb ?? images[0] ?? null;
          const t: HTMLElement = tile(thumb, c.title ?? "", images.length === 0, () => openViewer(open, open.indexOf(c), t), c.folder, !c.thumb);
          if (images.length > 0 && c.description) t.title = c.description;
          return t;
        }),
      );
    };
    if (groups.length > 1) {
      for (const g of groups) {
        const b = button("lm-tab", g ?? TEXT.extra.ungrouped, () => showGroup(g));
        b.dataset.group = g ?? "";
        groupTabs.append(b);
      }
      wrap.append(groupTabs);
    }
    wrap.append(progress, grid);
    showGroup(groups.length > 1 && lastGroup !== null && groups.includes(lastGroup) ? lastGroup : (groups[0] ?? null));
    return wrap;
  }

  /**
   * CG をフルスクリーンモーダルビューアで表示する（背面の一覧とタブは inert にし、フォーカスをビューア内に閉じ込める）。
   * - クリック / Enter / Space / パッド A: 次の差分へ進む（末尾差分の次はビューアを閉じる）
   * - 左右キー / パッド十字キー左右: 前後の CG へ移動。上下キー / 十字キー上下: 前後の差分へ移動。ホイール: 差分および前後の CG を連続移動
   * - ズーム: Ctrl+ホイール（トラックパッドピンチ）、2本指ピンチ、+ / - キー、パッド RT / LT（0 キーまたはパッド X で等倍リセット）。
   *   拡大中はドラッグ、ホイール、右スティックでパン移動
   * - Esc / 右クリック / パッド B: ビューアを閉じる（システムの back() 経由）
   */
  function openViewer(list: readonly ExtraCg[], start: number, opener: HTMLElement | null): void {
    if (start < 0 || !list[start]) return;
    let at = start;
    let i = 0;
    let scale = 1;
    let x = 0;
    let y = 0;
    const images = () => s.cgImages(list[at]!);
    const img = el("img");
    img.alt = "";
    img.draggable = false;
    const title = el("span", "lm-extra-caption-title");
    const description = el("span", "lm-extra-caption-text");
    const page = el("span", "lm-extra-page");
    const caption = el("div", "lm-extra-caption", title, description);
    const view = el("div", "lm-extra-viewer", img, caption, page);
    view.setAttribute("role", "dialog");
    view.setAttribute("aria-modal", "true");
    view.tabIndex = -1;
    viewer = view;

    /** ステージの表示スケール（画面上の実ピクセル / ステージ論理ピクセル）。 */
    const stageScale = () => view.getBoundingClientRect().width / (view.offsetWidth || 1) || 1;
    const clampPan = () => {
      const mx = ((scale - 1) * img.offsetWidth) / 2;
      const my = ((scale - 1) * img.offsetHeight) / 2;
      x = Math.min(mx, Math.max(-mx, x));
      y = Math.min(my, Math.max(-my, y));
    };
    const place = () => {
      clampPan();
      img.style.transform = scale === 1 ? "" : `translate(${x}px, ${y}px) scale(${scale})`;
      view.classList.toggle("is-zoomed", scale > 1);
    };
    /** 指定倍率へズームする（cx / cy はズーム基準点のクライアント座標。省略時はビューア中央）。 */
    const zoom = (next: number, cx?: number, cy?: number) => {
      const to = Math.min(CG_ZOOM_MAX, Math.max(1, next));
      if (to === scale) return;
      const r = view.getBoundingClientRect();
      const k = stageScale();
      // ズーム基準点が画面上の同じ位置に留まるようパンオフセット（ステージ論理ピクセル単位の中心からの距離）を補正する
      const px = cx === undefined ? 0 : (cx - (r.left + r.width / 2)) / k;
      const py = cy === undefined ? 0 : (cy - (r.top + r.height / 2)) / k;
      x = px - ((px - x) * to) / scale;
      y = py - ((py - y) * to) / scale;
      scale = to;
      if (scale === 1) x = y = 0;
      place();
    };
    const pan = (dx: number, dy: number) => {
      if (scale === 1) return;
      x += dx;
      y += dy;
      place();
    };
    const show = () => {
      const c = list[at]!;
      const files = images();
      i = Math.max(0, Math.min(i, files.length - 1));
      img.src = o.asset(c.folder ?? "backgrounds", files[i]!);
      scale = 1;
      x = y = 0;
      place();
      title.textContent = c.title ?? "";
      description.textContent = c.description ?? "";
      caption.hidden = !c.title && !c.description;
      page.textContent = files.length > 1 ? `${i + 1} / ${files.length}` : "";
      view.setAttribute("aria-label", c.title || TEXT.extra.tabs.cg);
    };
    /** 次の差分へ進む。末尾差分の場合は close が true ならビューアを閉じ、false なら次の CG の先頭差分へ移る。 */
    const next = (close: boolean) => {
      if (i + 1 < images().length) i++;
      else if (close) return closeViewer();
      else if (at + 1 < list.length) {
        at++;
        i = 0;
      } else return;
      playSound("page");
      show();
    };
    const prev = () => {
      if (i > 0) i--;
      else if (at > 0) {
        at--;
        i = images().length - 1;
      } else return;
      playSound("page");
      show();
    };
    const entry = (d: number) => {
      const to = at + d;
      if (to < 0 || to >= list.length) return;
      at = to;
      i = 0;
      playSound("page");
      show();
    };
    const variant = (d: number) => {
      const to = i + d;
      if (to < 0 || to >= images().length) return;
      i = to;
      playSound("page");
      show();
    };

    // タッチ・マウス操作: 拡大中はドラッグでパン移動（ドラッグ後の click は差分送りにしない）、2本指ピンチでズーム、等倍時の左右スワイプで前後の CG へ移動
    const pointers = new Map<number, { x: number; y: number }>();
    let moved = false;
    let pinch: { distance: number; scale: number } | null = null;
    let from: { x: number; y: number } | null = null;
    const two = () => [...pointers.values()] as [{ x: number; y: number }, { x: number; y: number }];
    view.addEventListener("pointerdown", (e) => {
      try {
        view.setPointerCapture?.(e.pointerId);
      } catch {
        // 合成イベントなど capture 非対応の pointerId は無視する
      }
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 1) {
        moved = false;
        from = { x: e.clientX, y: e.clientY };
      } else if (pointers.size === 2) {
        const [a, b] = two();
        pinch = { distance: Math.hypot(a.x - b.x, a.y - b.y), scale };
        from = null;
        moved = true;
      }
    });
    view.addEventListener("pointermove", (e) => {
      const last = pointers.get(e.pointerId);
      if (!last) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && pointers.size === 2) {
        const [a, b] = two();
        zoom((pinch.scale * Math.hypot(a.x - b.x, a.y - b.y)) / (pinch.distance || 1), (a.x + b.x) / 2, (a.y + b.y) / 2);
        return;
      }
      if (!moved && from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > 6) moved = true;
      if (moved && scale > 1) pan((e.clientX - last.x) / stageScale(), (e.clientY - last.y) / stageScale());
    });
    const release = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = null;
      // 等倍表示中のタッチ左右スワイプで前後の CG を切り替える
      if (from && e.pointerType === "touch" && scale === 1 && pointers.size === 0) {
        const dx = e.clientX - from.x;
        const dy = e.clientY - from.y;
        if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) entry(dx < 0 ? 1 : -1);
      }
      if (pointers.size === 0) from = null;
    };
    view.addEventListener("pointerup", release);
    view.addEventListener("pointercancel", release);
    view.addEventListener("lostpointercapture", release);
    view.addEventListener("click", (e) => {
      e.stopPropagation();
      if (moved || scale > 1) {
        moved = false;
        return;
      }
      next(true);
    });
    // ホイール操作: Ctrl 押下時（トラックパッドのピンチ）はズーム、拡大中はパン移動、等倍時は前後の差分・CG 送り
    let wheelAt = 0;
    view.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.ctrlKey || e.metaKey) return zoom(scale * Math.exp(-e.deltaY / 300), e.clientX, e.clientY);
        if (scale > 1) return pan(-e.deltaX / stageScale(), -e.deltaY / stageScale());
        const now = performance.now();
        if (now - wheelAt < 150 || e.deltaY === 0) return;
        wheelAt = now;
        if (e.deltaY > 0) next(false);
        else prev();
      },
      { passive: false },
    );
    view.addEventListener("keydown", (e) => {
      const keys: Record<string, () => void> = {
        ArrowLeft: () => entry(-1),
        ArrowRight: () => entry(1),
        ArrowUp: () => variant(-1),
        ArrowDown: () => variant(1),
        Enter: () => next(true),
        " ": () => next(true),
        "+": () => zoom(scale * 1.25),
        "=": () => zoom(scale * 1.25),
        "-": () => zoom(scale / 1.25),
        "0": () => zoom(1),
      };
      const run = keys[e.key];
      if (!run || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      run();
    });
    // ゲームパッド操作（bindPlayerInput からディスパッチされる lm-pad / lm-stick カスタムイベント）
    view.addEventListener("lm-pad", (e) => {
      const pads: Record<string, () => void> = {
        a: () => next(true),
        left: () => entry(-1),
        right: () => entry(1),
        up: () => variant(-1),
        down: () => variant(1),
        rt: () => zoom(scale * 1.25),
        lt: () => zoom(scale / 1.25),
        x: () => zoom(1),
      };
      const run = pads[(e as CustomEvent<{ button: string }>).detail.button];
      if (!run) return;
      e.preventDefault();
      run();
    });
    view.addEventListener("lm-stick", (e) => {
      const d = (e as CustomEvent<{ x: number; y: number; dt: number }>).detail;
      if (scale === 1) return;
      e.preventDefault();
      pan((-d.x * d.dt * 0.9) / stageScale(), (-d.y * d.dt * 0.9) / stageScale());
    });

    // 背面の一覧とタブを inert にして操作を遮断し、閉じた際は元のタイルへフォーカスを戻す
    const behind = [...root.children].filter((c): c is HTMLElement => c instanceof HTMLElement && c !== view);
    for (const b of behind) b.inert = true;
    restoreFocus = () => {
      for (const b of behind) b.inert = false;
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
    show();
    root.append(view);
    view.focus({ preventScroll: true });
    playSound("open");
  }

  /** ビューアを閉じた際に背面の inert を解除して元の要素へフォーカスを復元するコールバック。 */
  let restoreFocus: (() => void) | null = null;

  function closeViewer(): void {
    viewer?.querySelector("video")?.pause();
    const had = viewer !== null;
    viewer?.remove();
    viewer = null;
    restoreFocus?.();
    restoreFocus = null;
    if (had) playSound("close");
  }

  /** ムービーギャラリー: 再生済みムービーのみ選択可能とし、選択時はコントロール付きでフルスクリーン再生する（終了または Esc / 右クリックで閉じる）。 */
  function movieGrid(): HTMLElement {
    const grid = el("div", "lm-extra-grid");
    for (const m of o.extra.movies ?? []) {
      const seen = s.movie(m);
      const frame = el("span", "lm-extra-thumb");
      if (seen && m.thumb) {
        const img = el("img");
        img.src = o.asset("images", m.thumb);
        img.alt = "";
        img.draggable = false;
        frame.append(img);
      } else frame.append(el("span", "lm-extra-locked", seen ? "▶" : TEXT.extra.locked));
      const b = button("lm-extra-tile", "", () => openMovie(m));
      b.append(frame, el("span", "lm-extra-title", seen ? (m.title ?? m.file.replace(/^.*\//, "").replace(/\.[^.]+$/, "")) : TEXT.extra.unknown));
      b.disabled = !seen;
      grid.append(b);
    }
    return grid;
  }

  function openMovie(m: ExtraMovie): void {
    stopMusic();
    const video = el("video");
    video.src = o.asset("video", m.file);
    video.controls = true;
    video.autoplay = true;
    video.playsInline = true;
    // 本編の @movie と同じ音量バランス（設定の BGM 音量 × マスター音量、ミュート連動）を適用する
    o.audio.bindMedia(video, 100);
    if (m.subtitles) {
      const track = el("track");
      track.kind = "subtitles";
      track.default = true;
      track.src = o.asset("video", m.subtitles);
      video.append(track);
    }
    video.addEventListener("ended", closeViewer);
    viewer = el("div", "lm-extra-viewer lm-extra-movie", video);
    // 動画要素の外側（余白背景）をクリックした場合はビューアを閉じる（動画上のクリックはプレイヤー操作に任せる）
    viewer.addEventListener("click", (e) => {
      e.stopPropagation();
      if (e.target === viewer) closeViewer();
    });
    root.append(viewer);
    // DOM 追加後に track.mode を "showing" に切り替える（"disabled" のままだと WebKit で字幕ファイルが読み込まれないため）
    const track = video.querySelector("track");
    if (track) track.track.mode = "showing";
  }

  /**
   * 立ち絵鑑賞ビューを生成する。左ペインに閲覧済み差分を1つ以上持つキャラクター一覧、
   * 右ペインに立ち絵セット切り替えタブ・差分ボタン一覧（閲覧済み差分のみ選択可）・立ち絵プレビューを表示する。
   */
  function characterView(): HTMLElement {
    const wrap = el("div", "lm-chars");
    const list = el("div", "lm-chars-list");
    const main = el("div", "lm-chars-main");
    const people = (o.extra.characters ?? []).map((c) => ({ c, seen: s.character(c) }));
    const showPerson = (c: ExtraCharacter, seen: Record<string, Record<string, Value>>) => {
      for (const b of list.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.who === c.who));
      const entry = o.cast?.[c.who];
      const appearances = Object.keys(entry?.appearances ?? {}).filter((a) => seen[a]);
      const tabs = el("div", "lm-tabs lm-chars-sets");
      const variants = el("div", "lm-chars-variants");
      const picture = el("div", "lm-chars-picture");
      const showSet = (a: string) => {
        for (const b of tabs.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.set === a));
        const set = entry?.appearances[a];
        const names = Object.keys(set?.variants ?? {});
        variants.replaceChildren(
          ...names.map((v) => {
            const open = !!seen[a]?.[v];
            const b = button("lm-toggle lm-chars-variant", open ? v : TEXT.extra.locked, () => void showVariant(a, v, b));
            b.disabled = !open;
            return b;
          }),
        );
        const first = names.find((v) => seen[a]?.[v]);
        if (first) void showVariant(a, first, variants.querySelector<HTMLButtonElement>(".lm-chars-variant:not(:disabled)"));
      };
      const showVariant = async (a: string, v: string, b: HTMLButtonElement | null) => {
        for (const x of variants.querySelectorAll("button")) x.setAttribute("aria-pressed", String(x === b));
        const url = await o.sprite?.(c.who, a, v);
        if (!url) return;
        const img = el("img");
        img.src = url;
        img.alt = "";
        img.draggable = false;
        picture.replaceChildren(img);
      };
      for (const a of appearances) {
        const b = button("lm-tab", entry?.appearances[a]?.label ?? a, () => showSet(a));
        b.dataset.set = a;
        tabs.append(b);
      }
      main.replaceChildren(el("div", "lm-chars-side", el("h3", "lm-chars-name", c.name ?? c.who), ...(appearances.length > 1 ? [tabs] : []), variants), picture);
      if (appearances[0]) showSet(appearances[0]);
    };
    for (const { c, seen } of people) {
      const b = button("lm-extra-row lm-chars-person", seen ? (c.name ?? c.who) : TEXT.extra.unknown, () => seen && showPerson(c, seen));
      b.dataset.who = c.who;
      b.disabled = !seen;
      list.append(b);
    }
    wrap.append(list, main);
    const first = people.find((p) => p.seen);
    if (first) showPerson(first.c, first.seen!);
    return wrap;
  }

  function replayGrid(): HTMLElement {
    const grid = el("div", "lm-extra-grid");
    for (const r of o.extra.replay ?? []) {
      const open = s.replay(r);
      grid.append(tile(r.thumb ?? null, r.title ?? r.id, !open, () => o.replay(r)));
    }
    return grid;
  }

  /**
   * サウンドテスト（音楽室）ビューを生成する。視聴済みトラックを選択可能な曲一覧と、下部の再生コントロールパネル
   * （曲名、アーティスト、解説、シークバー、再生／一時停止、前後トラック、リピート［全曲／1曲／なし］、シャッフル）で構成する。
   * 全曲リピートおよびリピートなしでは単曲ループせず、曲終端で次のトラックへ進む。
   */
  function musicList(): HTMLElement {
    const tracks = o.extra.music ?? [];
    const wrap = el("div", "lm-music");
    const list = el("div", "lm-extra-list");
    const rows: HTMLButtonElement[] = [];
    const nameOf = (m: ExtraMusic) => m.title ?? m.file.replace(/^.*\//, "").replace(/\.[^.]+$/, "");
    tracks.forEach((m, i) => {
      const heard = s.music(m);
      const row = button("lm-extra-row lm-extra-track", "", () => (music.index === i ? toggle() : play(i)));
      row.append(
        el("span", "lm-extra-no", String(i + 1).padStart(2, "0")),
        el("span", "lm-extra-name", heard ? nameOf(m) : TEXT.extra.unknown),
        el("span", "lm-extra-artist", heard ? (m.artist ?? "") : ""),
      );
      row.disabled = !heard;
      rows.push(row);
      list.append(row);
    });
    // 下部の再生コントロールパネル
    const title = el("span", "lm-music-title");
    const artist = el("span", "lm-music-artist");
    const description = el("p", "lm-music-description");
    const seek = el("input", "lm-music-seek") as HTMLInputElement;
    seek.type = "range";
    seek.min = "0";
    seek.step = "0.1";
    seek.setAttribute("aria-label", TEXT.extra.musicSeek);
    const time = el("span", "lm-music-time");
    const prev = button("lm-button lm-music-prev", "⏮", () => step(-1));
    const playButton = button("lm-button lm-music-play", "▶", () => toggle());
    const next = button("lm-button lm-music-next", "⏭", () => step(1));
    const repeat = button("lm-button lm-music-repeat", "", () => {
      music.repeat = music.repeat === "all" ? "one" : music.repeat === "one" ? "none" : "all";
      // 1曲リピート時のみ単曲ループ再生を有効にする（埋め込みループポイントも使用）。それ以外は曲終端で停止させて次曲送りに委ねる
      if (music.index !== null) play(music.index, true);
      sync();
    });
    const shuffle = button("lm-button lm-music-shuffle", TEXT.extra.musicShuffle, () => {
      music.shuffle = !music.shuffle;
      sync();
    });
    prev.setAttribute("aria-label", TEXT.extra.musicPrev);
    next.setAttribute("aria-label", TEXT.extra.musicNext);
    seek.addEventListener("input", () => {
      music.seeking = true;
      time.textContent = clock(Number(seek.value), Number(seek.max));
    });
    seek.addEventListener("change", () => {
      music.seeking = false;
      o.audio.seekBgm(Number(seek.value));
    });
    const player = el(
      "div",
      "lm-music-player",
      el("div", "lm-music-now", title, artist),
      description,
      el("div", "lm-music-bar", seek, time),
      el("div", "lm-music-buttons", prev, playButton, next, repeat, shuffle),
    );
    wrap.append(list, player);

    const heardIndexes = () => tracks.flatMap((m, i) => (s.music(m) ? [i] : []));
    function play(i: number, keepPosition = false): void {
      const m = tracks[i];
      if (!m || !s.music(m)) return;
      const at = keepPosition && music.index === i ? (o.audio.bgmProgress()?.position ?? 0) : 0;
      if (music.index !== null) o.audio.stopBgm(keepPosition ? 0 : 300);
      music.index = i;
      music.paused = false;
      void o.audio.playBgm(m.file, 100, music.repeat === "one", keepPosition ? 0 : 300).then(() => {
        if (at > 0 && music.index === i) o.audio.seekBgm(at);
      });
      playing = { file: m.file, row: rows[i]! };
      sync();
    }
    function toggle(): void {
      if (music.index === null) return play(heardIndexes()[0] ?? -1);
      if (music.paused) {
        if (!o.audio.resumeBgm()) play(music.index);
        music.paused = false;
      } else {
        o.audio.pauseBgm();
        music.paused = true;
      }
      sync();
    }
    function step(d: number): void {
      const heard = heardIndexes();
      if (heard.length === 0) return;
      if (music.shuffle && heard.length > 1) {
        const others = heard.filter((i) => i !== music.index);
        return play(others[Math.floor(Math.random() * others.length)]!);
      }
      const at = music.index === null ? -1 : heard.indexOf(music.index);
      play(heard[(at + d + heard.length) % heard.length]!);
    }
    function sync(): void {
      const m = music.index === null ? null : tracks[music.index]!;
      rows.forEach((r, i) => r.setAttribute("aria-pressed", String(i === music.index)));
      title.textContent = m ? nameOf(m) : TEXT.extra.musicNone;
      artist.textContent = m?.artist ?? "";
      description.textContent = m?.description ?? "";
      description.hidden = !m?.description;
      playButton.textContent = music.index !== null && !music.paused ? "⏸" : "▶";
      playButton.setAttribute("aria-label", music.index !== null && !music.paused ? TEXT.extra.musicPause : TEXT.extra.musicPlay);
      repeat.textContent = TEXT.extra.musicRepeat[music.repeat];
      shuffle.setAttribute("aria-pressed", String(music.shuffle));
      for (const b of [prev, next, playButton, seek]) b.disabled = heardIndexes().length === 0;
    }
    // シークバーの進捗更新と曲終端での自動次曲送りを定期監視する
    const timer = window.setInterval(() => {
      if (!wrap.isConnected) return window.clearInterval(timer);
      const p = o.audio.bgmProgress();
      if (!p || music.index === null) return;
      if (!music.seeking) {
        seek.max = String(p.duration);
        seek.value = String(p.position);
        time.textContent = clock(p.position, p.duration);
      }
      if (music.repeat !== "one" && !music.paused && p.position >= p.duration - 0.05) {
        const heard = heardIndexes();
        const last = heard.indexOf(music.index) === heard.length - 1;
        if (music.repeat === "none" && last && !music.shuffle) {
          stopMusic();
          sync();
        } else step(1);
      }
    }, 250);
    sync();
    return wrap;
  }

  function stopMusic(): void {
    if (!playing && music.index === null) return;
    playing?.row.setAttribute("aria-pressed", "false");
    playing = null;
    music.index = null;
    music.paused = false;
    o.audio.stopBgm(300);
  }

  function chapterList(): HTMLElement {
    const list = el("div", "lm-extra-list");
    (o.extra.chapters ?? []).forEach((c, i) => {
      const open = s.chapter(c);
      const row = button(`lm-extra-row lm-extra-chapter${open ? "" : " is-locked"}`, "", () => open && o.startChapter(c));
      row.disabled = !open;
      const thumb = el("span", "lm-extra-chapter-thumb");
      if (open && c.thumb) {
        const img = el("img");
        img.src = o.asset("backgrounds", c.thumb);
        img.alt = "";
        thumb.append(img);
      }
      row.append(el("span", "lm-extra-no", String(i + 1).padStart(2, "0")), thumb, el("span", "lm-extra-text", el("span", "lm-extra-name", open ? c.title : TEXT.extra.unknown), el("span", "lm-extra-desc", open ? (c.synopsis ?? "") : "")));
      list.append(row);
    });
    return list;
  }

  function glossaryList(): HTMLElement {
    const list = el("div", "lm-extra-list lm-extra-glossary");
    const items = o.extra.glossary ?? [];
    list.append(el("p", "lm-extra-progress", TEXT.extra.progress(items.filter(s.glossary).length, items.length)));
    let group: string | undefined;
    // グループ順および読み仮名順（読み仮名が無い場合は用語名順）でソートしてグループ見出し付きで並べる
    const sorted = [...items].sort((a, b) => (a.group ?? "").localeCompare(b.group ?? "", "ja") || (a.reading ?? a.term).localeCompare(b.reading ?? b.term, "ja"));
    for (const g of sorted) {
      if (g.group !== undefined && g.group !== group) list.append(el("h3", "lm-extra-group", g.group));
      group = g.group;
      const open = s.glossary(g);
      list.append(el("div", `lm-extra-row lm-extra-term${open ? "" : " is-locked"}`, el("span", "lm-extra-text", el("span", "lm-extra-name", open ? g.term : TEXT.extra.unknown), el("span", "lm-extra-desc", open ? g.description : ""))));
    }
    return list;
  }

  /** エンディング一覧を生成する（フローチャートのエンディングタブと同形式。到達済みは名称とシーン見出しを表示し、スナップショットがあればクリックで再開可能）。 */
  function endingList(): HTMLElement {
    const list = el("div", "lm-extra-list lm-flow-endings");
    void o.endings?.then((endings) => {
      const reached = endings.filter((e) => e.reached).length;
      list.replaceChildren(endings.length === 0 ? el("p", "lm-log-empty", TEXT.flowchart.noEndings) : el("p", "lm-extra-progress", TEXT.extra.progress(reached, endings.length)));
      endings.forEach((e, i) => {
        const row = button(`lm-extra-row lm-flow-ending${e.reached ? "" : " is-locked"}`, "", () => e.reached && e.jump?.());
        row.disabled = !e.reached || !e.jump;
        if (e.kind) row.dataset.kind = e.kind;
        row.append(el("span", "lm-extra-no", String(i + 1).padStart(2, "0")), el("span", "lm-extra-text", el("span", "lm-extra-name", e.reached ? e.name : TEXT.flowchart.locked), el("span", "lm-extra-desc", e.reached ? e.title : "")));
        list.append(row);
      });
    });
    return list;
  }

  function achievementList(): HTMLElement {
    const list = el("div", "lm-extra-list");
    const items = o.extra.achievements ?? [];
    const done = items.filter((a) => s.achievement(a) !== null).length;
    list.append(el("p", "lm-extra-progress", TEXT.extra.progress(done, items.length)));
    for (const a of items) {
      const at = s.achievement(a);
      const hidden = at === null && a.hidden === true;
      const icon = el("span", "lm-extra-icon");
      if (at !== null && a.icon) {
        const img = el("img");
        img.src = o.asset("images", a.icon);
        img.alt = "";
        icon.append(img);
      } else {
        icon.textContent = at !== null ? "★" : "☆";
      }
      const text = el("span", "lm-extra-text", el("span", "lm-extra-name", hidden ? TEXT.extra.unknown : a.title), el("span", "lm-extra-desc", hidden ? TEXT.extra.hiddenDescription : (a.description ?? "")));
      // カウント型実績が未解除で非シークレットの場合は「現在値 / 目標値」を表示する
      const counted = at === null && typeof a.goal === "number" && !hidden ? TEXT.extra.progress(Math.min(s.achievementProgress(a), a.goal), a.goal) : "";
      const row = el("div", `lm-extra-row lm-extra-achievement${at === null ? " is-locked" : ""}`, icon, text, el("span", "lm-extra-date", at ? formatDate(at) : counted));
      list.append(row);
    }
    return list;
  }

  const first = o.tab && tabs.includes(o.tab) ? o.tab : lastTab && tabs.includes(lastTab) ? lastTab : tabs[0];
  if (first) show(first);
  else body.append(el("p", "lm-log-empty", TEXT.extra.empty));

  return {
    el: root,
    back: () => {
      if (!viewer) return false;
      closeViewer();
      return true;
    },
    dispose: stopMusic,
  };
}

/** 秒数を "分:秒 / 分:秒" 形式の再生時間文字列に整形する。 */
function clock(at: number, total: number): string {
  const f = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
  return `${f(at)} / ${f(total)}`;
}
