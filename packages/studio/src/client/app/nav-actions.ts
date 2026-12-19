import type { StudioStore } from "./store.ts";
import type { StudioTools } from "./tools.ts";
import { samePlace, type Place } from "./nav-store.ts";

/** ナビゲーション履歴の最大保持件数。 */
const NAV_LIMIT = 100;

/** 履歴の戻る・進むに関する状態更新アクション。 */
export type NavAction =
  /** 履歴を戻る（-1）または進む（1）。削除済みファイルの位置はスキップし、遷移完了後に解決する。 */
  | { type: "nav/go"; dir: -1 | 1 }
  /** 遷移前の位置を戻る履歴に記録し、進む履歴をクリアする（履歴記録の一時停止中 held は何もしない。同期完了）。 */
  | { type: "nav/remember"; place: Place };

/** ナビゲーション usecase が参照するツール群。 */
export type NavTools = Pick<StudioTools, "script" | "layout" | "views" | "here">;

/** 現在の画面・ファイル・カーソル行から履歴記録用の Place を生成する。 */
export function herePlace(store: StudioStore, tools: Pick<StudioTools, "script" | "views">): Place {
  const surface = store.shell.peek().surface;
  const desk = surface === "desk";
  const file = store.file.peekName();
  const state = desk ? undefined : tools.views.navState(surface);
  return { surface, file: desk ? file : null, line: desk && file ? tools.script.editor!.cursorLine() : 0, ...(state === undefined ? {} : { state }), ...(desk && store.shell.peek().aiWide ? { wide: true } : {}) };
}

/** 戻る・進むアクションの usecase を生成する（ファイルオープンに伴う画面切り替え中に held がずれないよう remember は同期処理とする）。 */
export function navUsecases(store: StudioStore, tools: NavTools): (action: NavAction) => Promise<void> {
  const nav = store.nav;
  const updateNav = () =>
    store.shell.write((s) => {
      s.canBack = nav.back.length > 0;
      s.canForward = nav.forward.length > 0;
    });
  return async (action) => {
    switch (action.type) {
      case "nav/remember": {
        if (nav.held > 0) return;
        const place = action.place;
        const last = nav.back.at(-1);
        if (last && samePlace(last, place)) return;
        nav.back.push(place);
        if (nav.back.length > NAV_LIMIT) nav.back.shift();
        nav.forward = [];
        updateNav();
        return;
      }
      case "nav/go": {
        const from = action.dir < 0 ? nav.back : nav.forward;
        const to = action.dir < 0 ? nav.forward : nav.back;
        const files = store.project.peek()?.files ?? [];
        let place: Place | undefined;
        while ((place = from.pop())) if (!place.file || files.some((f) => f.file === place!.file)) break;
        if (place) {
          const here = herePlace(store, tools);
          nav.held++;
          try {
            if (place.surface === "desk" && place.file) {
              await tools.script.open(place.file, place.line);
              // 同一ファイルの同じ行へ戻った場合もデバウンスを待たず即座にプレビュー・状態パネル・到達ルートを更新する
              if (store.file.peekName() === place.file) tools.here.placeNow();
            } else {
              tools.layout.setSurface(place.surface);
              if (place.state !== undefined) tools.views.restoreNav(place.surface, place.state);
            }
            // 編集画面へ戻った際は記録時点のレイアウト配分（通常表示または AI ワイド表示）も復元する
            if (place.surface === "desk") tools.layout.setAiWide(!!place.wide);
          } finally {
            nav.held--;
          }
          to.push(here);
        }
        updateNav();
        return;
      }
    }
  };
}
