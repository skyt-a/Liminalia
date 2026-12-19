import { stored, storeLocal } from "./local-store.ts";
import type { StudioStore } from "./store.ts";
import type { StudioTools } from "./tools.ts";

/** プレビュー表示言語に関する状態更新アクション。 */
export type PreviewAction =
  /** 利用可能な翻訳言語一覧を取得して言語選択肢を更新し、保存済み言語があればプレビューへ適用する。 */
  | { type: "preview/load" }
  /** プレビュー言語を選択して保存し、プレビュー表示を切り替える（"" は原文）。 */
  | { type: "preview/choose"; language: string };

/** プレビュー言語 usecase が参照するツール群。 */
type Tools = Pick<StudioTools, "api">;

/** プロジェクトごとの選択言語を保存する localStorage キー。 */
const key = (store: StudioStore) => `previewLanguage.${store.project.peek()!.id}`;

/**
 * プレビュー言語切り替えの usecase を生成する。取得した言語一覧はチェック画面のテキストあふれ検査対象言語にも反映する。
 * テストハーネス（dev/snap-shell.ts）による差し替えに対応するため api.translationStatus は実行時に参照する。
 */
export function previewUsecases(store: StudioStore, tools: Tools): (action: PreviewAction) => Promise<void> {
  async function load(): Promise<void> {
    let languages: string[] = [];
    try {
      languages = (await tools.api.translationStatus()).languages;
    } catch {
      // 翻訳状況を取得できない場合は言語セレクタを非表示のままにする
    }
    store.overflow.setLanguages(languages);
    const [original, ...others] = languages;
    if (!original || others.length === 0) return;
    const saved = stored(key(store), "");
    const value = others.includes(saved) ? saved : "";
    store.preview.set(languages, value);
    store.stage.setLanguage(value);
  }

  function choose(language: string): void {
    store.preview.choose(language);
    storeLocal(key(store), language);
    store.stage.setLanguage(language);
  }

  return async (action) => {
    switch (action.type) {
      case "preview/load":
        return load();
      case "preview/choose":
        choose(action.language);
        return;
    }
  };
}
