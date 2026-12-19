import { untrack } from "solid-js";
import { STUDIO_LANGUAGE } from "../../protocol.ts";
import { closeOnBackIfMobile } from "../mobile-back.ts";
import { mediaOf } from "../model/asset-kind.ts";
import { setStudioLanguage, studioLanguage } from "../strings.ts";
import type { Dispatch } from "./actions.ts";
import { herePlace } from "./nav-actions.ts";
import { stored, storeLocal } from "./local-store.ts";
import { AI_SIDE_SURFACES, type Panel, type Theme } from "./state.ts";
import type { StudioStore } from "./store.ts";
import type { LayoutTools, StudioTools } from "./tools.ts";
import { nextTheme } from "./topbar.tsx";

/** シェル枠・表示設定の状態更新アクション（描画自体は次の microtask に委ね、即時反映が必要な境界ツール側で paint を呼ぶ）。 */
export type LayoutAction =
  /** シナリオのアウトライン折りたたみ表示を切り替えて設定を保存する。 */
  | { type: "shell/fold"; on: boolean }
  /** UI ズーム倍率を変更して保存する（zoom で直接指定、step で 1 段階拡大・縮小）。 */
  | { type: "shell/zoom"; zoom: number }
  | { type: "shell/zoom"; step: 1 | -1 }
  /** テーマ配色を順送り（自動 → ライト → ダーク）または直接指定して保存する（DOM とデスクトップシェルへの反映は effect 側で行う）。 */
  | { type: "shell/theme"; theme?: Theme }
  /** 指定パネルの開閉を切り替えて保存する。 */
  | { type: "shell/panel"; id: Panel }
  /** プロジェクト表紙サムネイルを更新する（changed 指定時はエクスポート用アイコンのキャッシュを破棄して再確認する）。 */
  | { type: "shell/cover"; changed?: boolean };

const ZOOMS = [0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.6];

/** レイアウト管理ツール群が参照する外部ツール型。 */
type Tools = Pick<StudioTools, "api" | "script" | "views" | "mobile" | "paint" | "here" | "check" | "refs" | "askApp" | "state">;

/** シェルレイアウトの usecase と境界操作ツール群を構築する。 */
export function layoutTools(store: StudioStore, tools: Tools, dispatch: Dispatch): LayoutTools {
  const shell = store.shell;
  const measure = () => tools.script.editor?.view.requestMeasure();
  /** モバイル版でパーツパネルを開いた際に登録した戻るハンドラの解除関数（閉鎖中は null）。 */
  let releaseParts: (() => void) | null = null;
  /** 表紙表示用アイコンの URL キャッシュ（false はアイコン不在、null は未確認）とキャッシュ無効化用スタンプ。 */
  let coverIcon: string | false | null = null;
  let coverStamp = 0;

  const closed = (id: Panel) => shell.peek().closed.includes(id);

  /** プロジェクト表紙画像を決定する（エクスポート用アイコン → エントリシーン背景 → 先頭背景素材の順にフォールバック）。 */
  function updateCover(): void {
    const project = store.project.peek()!;
    const background = () => {
      const [entry] = project.entry.split("#");
      const track = entry ? tools.here.trackOf(entry) : undefined;
      const first = track?.states.find((st) => st.background)?.background ?? project.assets.backgrounds?.[0] ?? null;
      shell.write((s) => {
        s.cover = { image: first ? `url("${untrack(() => tools.script.ctx.assetUrl("backgrounds", first))}")` : "", icon: false };
      });
    };
    if (coverIcon === false) return background();
    const url = tools.api.iconUrl(undefined, coverStamp);
    if (coverIcon === url) return;
    const img = new Image();
    img.onload = () => {
      coverIcon = url;
      shell.write((s) => {
        s.cover = { image: `url("${url}")`, icon: true };
      });
    };
    img.onerror = () => {
      coverIcon = false;
      background();
    };
    img.src = url;
  }

  function run(action: LayoutAction): void {
    switch (action.type) {
      case "shell/fold":
        storeLocal("fold", action.on ? "1" : "0");
        shell.write((s) => {
          s.fold = action.on;
        });
        tools.script.editor?.setFold(action.on);
        return;
      case "shell/zoom": {
        let zoom: number;
        if ("zoom" in action) zoom = action.zoom;
        else {
          const now = shell.peek().zoom;
          const i = ZOOMS.findIndex((z) => z >= now - 0.001);
          zoom = ZOOMS[Math.min(Math.max((i < 0 ? ZOOMS.length - 1 : i) + action.step, 0), ZOOMS.length - 1)]!;
        }
        shell.write((s) => {
          s.zoom = zoom;
        });
        storeLocal("zoom", String(zoom));
        // html 要素へのズーム変数書き込みは外枠の effect が行い、次フレームの描画後に CodeMirror を再計測する
        measure();
        return;
      }
      case "shell/theme": {
        const theme = action.theme ?? nextTheme(shell.peek().theme);
        shell.write((s) => {
          s.theme = theme;
        });
        storeLocal("theme", theme);
        syncUrlTheme(theme);
        return;
      }
      case "shell/panel": {
        const id = action.id;
        shell.write((s) => {
          s.closed = s.closed.includes(id) ? s.closed.filter((p) => p !== id) : [...s.closed, id];
        });
        // モバイル版のパーツパネルは他のパネルと同様に戻るジェスチャー・ボタンで閉じられるよう登録する
        if (id === "parts") {
          if (!closed("parts"))
            releaseParts = closeOnBackIfMobile(() => {
              releaseParts = null;
              if (!closed("parts")) layout.togglePanel("parts");
            });
          else {
            const release = releaseParts;
            releaseParts = null;
            release?.();
          }
        }
        storeLocal("closedPanels", JSON.stringify(shell.peek().closed));
        // ペインの開閉状態とトグルボタンは外枠側が closed から描画し、エディタは幅変化に合わせて再計測する
        measure();
        if (id === "filmstrip") tools.here.film();
        return;
      }
      case "shell/cover":
        if (action.changed) {
          coverStamp++;
          coverIcon = null;
        }
        updateCover();
        return;
    }
  }

  /**
   * 画面切り替え時に上部バーを固定したままコンテンツ領域のみ 180ms のフェードトランジションをかける（入力はブロックしない）。
   * 編集画面は CodeMirror の座標計測に影響しないよう透明度のみ変化させ、ガイドツアー表示中はスポットライト位置ずれを防ぐためアニメーションを省く。
   */
  function revealSurface(surface: string): void {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || document.querySelector(".tour")) return;
    const refs = tools.refs;
    const el = surface === "desk" ? refs.desk : surface === "check" ? refs.check : tools.views.surface(surface);
    const rise = surface === "desk" ? [] : ["translateY(4px)", "none"];
    el?.animate({ opacity: [0, 1], ...(rise.length > 0 ? { transform: rise } : {}) }, { duration: 180, easing: "cubic-bezier(0.23, 1, 0.32, 1)" });
  }

  const layout: LayoutTools = {
    run,
    setSurface: (surface) => {
      const views = tools.views;
      if (surface !== "desk" && surface !== "check" && !views.has(surface)) return;
      const now = shell.peek().surface;
      const changed = surface !== now;
      if (changed) void dispatch({ type: "nav/remember", place: herePlace(store, tools) });
      // シェル状態の切り替えとタブ画面の表示・非表示を同一描画サイクルで反映し、新旧画面が同時に並ばないようにする
      const wrote = shell.write((s) => {
        s.surface = surface;
        // AI ワイド表示は編集画面専用のレイアウトのため、他画面へ遷移する際は解除する
        if (surface !== "desk") s.aiWide = false;
      });
      views.show(views.has(surface) ? surface : null);
      if (wrote) tools.paint();
      if (surface === "check") {
        // 外枠を描画して hidden を解除してからスクロール位置を復元する（非表示のまま復元すると仮想リストが数千行すべて描画してしまうため）
        tools.check.view()?.restoreScroll();
        void dispatch({ type: "check/open" });
      }
      tools.mobile?.surfaceChanged(surface);
      if (surface === "desk") requestAnimationFrame(() => measure());
      if (changed) revealSurface(surface);
    },
    setAiEnabled: async (enabled) => {
      // 未保存変更（エディタおよび各タブ画面）をフラッシュし現在位置を保存してから、AI 利用設定を更新して画面をリロードする。
      // 起動時の file / line クエリが URL に残っていると保存位置より優先されて古い行へ戻ってしまうため、リロード前に除去する
      await tools.script.flush();
      tools.state.remember();
      await tools.state.setAiEnabled(enabled);
      const params = new URLSearchParams(location.search);
      params.delete("file");
      params.delete("line");
      const query = params.toString();
      history.replaceState(null, "", `${location.pathname}${query ? `?${query}` : ""}${location.hash}`);
      location.reload();
    },
    setAiWide: (on) => {
      const s = shell.peek();
      if (s.surface === "desk" && s.aiWide === on) return;
      // レイアウト配分を切り替える前の位置をナビゲーション履歴に記録する（他画面からの遷移時は setSurface 側で記録される）
      if (s.surface === "desk") void dispatch({ type: "nav/remember", place: herePlace(store, tools) });
      else layout.setSurface("desk");
      shell.write((x) => {
        x.aiWide = on;
      });
      // シナリオ欄の横幅が変化するため、描画完了後に CodeMirror のレイアウトを再計測する
      requestAnimationFrame(() => measure());
    },
    setRightTab: (tab) => {
      shell.write((s) => {
        s.rightTab = tab;
      });
      storeLocal("rightTab", tab);
    },
    toggleAi: (open) => {
      const s = shell.peek();
      // 右サイドに AI ペインを併設する画面（レビュー一覧など）では画面遷移せずその場で AI タブを開閉する
      if (AI_SIDE_SURFACES.has(s.surface)) return layout.setRightTab((open ?? s.rightTab !== "ai") ? "ai" : "detail");
      const showing = s.surface === "desk" && !s.aiWide && s.rightTab === "ai" && (!s.mobile || !s.closed.includes("right"));
      const want = open ?? !showing;
      if (!want) return layout.setRightTab("detail");
      layout.setAiWide(false);
      if (s.mobile && shell.peek().closed.includes("right")) layout.togglePanel("right");
      layout.setRightTab("ai");
    },
    togglePanel: (id) => {
      run({ type: "shell/panel", id });
      // 開いたペインへ直後にフォーカス移動や座標計測を行う呼び出し元（⌘⇧F 横断検索やガイドツアー）のため、ここで同期描画する
      tools.paint();
    },
    searching: (on) => {
      shell.write((s) => {
        s.tocSearching = on;
      });
      measure();
    },
    switchLanguage: async () => {
      const next = studioLanguage() === "en" ? "ja" : "en";
      await tools.script.flush();
      const params = new URLSearchParams(location.search);
      if (params.get("desktop") === "1") {
        tools.askApp(`${STUDIO_LANGUAGE}?${new URLSearchParams({ lang: next })}`);
        return;
      }
      setStudioLanguage(next);
      params.delete("lang");
      location.search = params.toString();
    },
    large: () => {
      const large = store.stage.controls.toggle("large");
      // 描画反映後にペイン保存幅の復元とエディタの再計測を行う
      if (
        shell.write((s) => {
          s.stageLarge = large;
        })
      )
        tools.paint();
      for (const w of tools.refs.widths ?? []) w.restore();
      store.stage.setLarge(large);
      measure();
    },
  };
  // ウィンドウ幅が狭い状態（1000px 以下、style.css の @media と同一条件）になったらシーン一覧を自動で折りたたむ。
  // ウィンドウを再び広げた際は自動折りたたみ分のみ再展開する（モバイル版は専用レイアウトのため対象外）
  if (typeof matchMedia === "function") {
    const narrow = matchMedia("(max-width: 1000px)");
    let closedHere = false;
    narrow.addEventListener("change", (e) => {
      if (tools.mobile) return;
      const closed = shell.peek().closed.includes("toc");
      if (e.matches && !closed) {
        closedHere = true;
        layout.togglePanel("toc");
      } else if (!e.matches && closedHere) {
        closedHere = false;
        if (closed) layout.togglePanel("toc");
      }
    });
  }
  return layout;
}

const darkScheme = typeof window === "undefined" ? null : window.matchMedia("(prefers-color-scheme: dark)");

export function asTheme(value: unknown): Theme | null {
  return value === "auto" || value === "light" || value === "dark" ? value : null;
}

/** 起動時の初期テーマを決定する（デスクトップ版が ?theme=… で渡したアプリ設定を優先し、無ければ localStorage を参照）。 */
export function initialTheme(): Theme {
  if (typeof location !== "undefined") {
    const fromUrl = asTheme(new URLSearchParams(location.search).get("theme"));
    if (fromUrl) {
      storeLocal("theme", fromUrl);
      return fromUrl;
    }
  }
  return asTheme(stored<string>("theme", "auto")) ?? "auto";
}

/** ?theme=… クエリ付きの画面（デスクトップ版）では、location.reload() 時も最新テーマが維持されるよう URL を同期更新する。 */
function syncUrlTheme(theme: Theme): void {
  if (typeof location === "undefined" || typeof history === "undefined" || typeof history.replaceState !== "function") return;
  try {
    const u = new URL(location.href);
    if (!u.searchParams.has("theme")) return;
    u.searchParams.set("theme", theme);
    history.replaceState(history.state, "", u);
  } catch {
    // テスト環境など history.replaceState が使えない特殊 URL ではスキップする
  }
}

/** OS のカラースキーム設定がダークモードか判定する。 */
export function osIsDark(): boolean {
  return !!darkScheme?.matches;
}

/** OS のカラースキーム変更を監視し、変化時にコールバックを呼ぶ（戻り値は購読解除関数）。 */
export function watchOsDark(change: (dark: boolean) => void): () => void {
  const listener = () => change(osIsDark());
  darkScheme?.addEventListener("change", listener);
  return () => darkScheme?.removeEventListener("change", listener);
}

let pendingTheme: ViewTransition | undefined;

/** テーマクラスを html 要素に適用する（Radix Colors のダークパレットは dark-theme クラスで有効化され、auto 時は OS 設定に従う）。 */
export function applyTheme(theme: Theme, osIsDark: boolean): void {
  const root = document.documentElement;
  if (theme === "auto") root.removeAttribute("data-theme");
  else root.dataset.theme = theme;
  const dark = theme === "dark" || (theme === "auto" && osIsDark);
  const flip = () => {
    root.classList.toggle("dark-theme", dark);
    root.classList.toggle("light-theme", !dark);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", dark ? "#0c0d18" : "#f5f4fb");
  };
  // 連続操作中に画面全体を再度キャプチャしない。中断した遷移の更新コールバックも古い配色を適用しない。
  if (pendingTheme) {
    pendingTheme.skipTransition();
    pendingTheme = undefined;
    root.classList.remove("theme-swap");
    return flip();
  }
  // 起動時や実質的な明暗変化がない場合はトランジションを省き、切り替わる場合のみ View Transition（motion.css）を適用する
  const swaps = root.classList.contains(dark ? "light-theme" : "dark-theme");
  if (!swaps || !document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) return flip();
  root.classList.add("theme-swap");
  const current = document.startViewTransition(() => {
    if (pendingTheme === current) flip();
  });
  pendingTheme = current;
  void current.ready.catch((error: unknown) => {
    if (!(error instanceof DOMException && error.name === "AbortError")) console.warn("Studio theme transition", error);
  });
  void current.finished.finally(() => {
    if (pendingTheme !== current) return;
    pendingTheme = undefined;
    root.classList.remove("theme-swap");
  });
}

/** UI ズーム倍率を html の CSS 変数 --zoom に反映する（100% 時は上部バーの倍率バッジを非表示にする）。 */
export function applyZoom(zoom: number): void {
  document.documentElement.style.setProperty("--zoom", String(zoom));
  document.documentElement.style.fontSize = `${Math.max(12, 14 * zoom)}px`;
}

/** ウィンドウ全体への素材ファイルドロップを監視し、素材インポート確認ダイアログを開く（エディタ外へのドロップでブラウザが直接ファイルを開くのも防止）。 */
export function bindFileDrop(root: HTMLElement, store: StudioStore): void {
  const drop = store.overlays.drop;
  const cover = (on: boolean) =>
    store.shell.write((s) => {
      s.dropCover = on;
    });
  const isFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
  const inAiDrop = (e: Event) =>
    e.target instanceof Element &&
    !!e.target.closest('.blk-ask, .cm-draft-hunk[data-hunk="ask"], .ai-col, .ai-dock, .ai-side, .agents-view');
  const inEditor = (e: Event) => e.target instanceof Element && !!e.target.closest(".cm-editor") && !inAiDrop(e);
  let timer: ReturnType<typeof setTimeout> | null = null;
  const hide = () => {
    if (timer) clearTimeout(timer);
    cover(false);
  };
  // dragleave は子要素を跨ぐたびに発火するため使わず、dragover が一定時間途切れた時点でドロップオーバーレイを閉じる
  const show = () => {
    cover(true);
    if (timer) clearTimeout(timer);
    timer = setTimeout(hide, 250);
  };
  const take = (e: DragEvent) => {
    e.preventDefault();
    hide();
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length > 0 && !drop.isOpen()) drop.show(files);
  };
  root.addEventListener(
    "dragover",
    (e) => {
      if (!isFiles(e)) return;
      if (inAiDrop(e)) return hide();
      if (!inEditor(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer!.dropEffect = "copy";
      show();
    },
    true,
  );
  root.addEventListener(
    "drop",
    (e) => {
      if (!isFiles(e)) return;
      if (inAiDrop(e)) return hide();
      if (!inEditor(e)) return;
      if (![...(e.dataTransfer?.files ?? [])].some((f) => mediaOf(f.name))) {
        hide();
        return;
      }
      e.stopPropagation();
      take(e);
    },
    true,
  );
  root.addEventListener("dragover", (e) => {
    if (!isFiles(e)) return;
    if (e.defaultPrevented) return hide();
    // ドロップ対象外の領域に落とした場合もブラウザのページ遷移が発生しないよう preventDefault する
    e.preventDefault();
    e.dataTransfer!.dropEffect = drop.isOpen() ? "none" : "copy";
    if (!drop.isOpen()) show();
  });
  root.addEventListener("drop", (e) => {
    if (!isFiles(e)) return;
    if (e.defaultPrevented) return hide();
    take(e);
  });
}
