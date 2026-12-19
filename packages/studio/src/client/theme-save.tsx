import type { UiThemePreset } from "@liminalia/lang";
import { createSignal, flush, For, Show } from "solid-js";
import type { Api } from "./api.ts";
import { S } from "./strings.ts";
import { askConfirm } from "./confirm-dialog.tsx";
import { Icon } from "./ui/icon.tsx";

/** カスタムテーマの保存・削除 UI がゲーム設定画面から受け取る依存オブジェクト。 */
export interface ThemeTools {
  api: Api;
  notify(text: string, action?: { label: string; run: () => void }): void;
  fail(e: unknown): void;
  /** テーマ保存（サーバー側がディスク上の `ui` を参照）の前に、デバウンス待機中の未保存設定をフラッシュする。 */
  flush(): Promise<void>;
  /** テーマ一覧と設定を再読み込みする。 */
  reload(): Promise<void>;
}

/** プロジェクト独自のカスタムテーマをごみ箱へ移動する（通知トーストの「元に戻す」で復元可能）。 */
export async function trashTheme(id: string, name: string, tools: ThemeTools): Promise<void> {
  try {
    const { id: trashId } = await tools.api.trashTheme(id);
    await tools.reload();
    tools.notify(S.game.themeTrashed(name), {
      label: S.assets.undo,
      run: () => {
        void tools.api
          .restoreAsset(trashId)
          .then(() => tools.reload())
          .then(() => tools.notify(S.assets.restored))
          .catch(tools.fail);
      },
    });
  } catch (e) {
    tools.fail(e);
  }
}

/** テーマ選択カード上に削除ボタンを重ねて配置するラッパー（`<button>` の入れ子を避けるため外側から包む）。 */
export function ThemeTrashWrap(props: { card: HTMLElement; title: string; trash(): void }) {
  return (
    <div class="game-theme-wrap">
      {props.card}
      <button type="button" class="ghost icon-btn game-theme-trash" title={props.title} aria-label={props.title} onClick={() => props.trash()}>
        <Icon name="close" />
      </button>
    </div>
  );
}

/** 「現在の見た目をテーマとして保存」フォーム（押下時に名前入力欄を開き、既存同名テーマがある場合は確認の上で上書き保存する）。 */
export function ThemeSaveForm(props: { themes: readonly UiThemePreset[]; tools: ThemeTools }) {
  const [open, setOpen] = createSignal(false);
  let input: HTMLInputElement | undefined;
  const show = () => {
    setOpen(true);
    // 名前入力欄の同期描画を完了させてからフォーカスを移す
    flush();
    input?.focus();
  };
  const save = async () => {
    if (!input) return;
    const name = input.value.trim();
    if (name === "") {
      input.focus();
      return;
    }
    const tools = props.tools;
    try {
      await tools.flush();
      const first = await tools.api.saveTheme(name);
      if (!first.ok) {
        if (!(await askConfirm(S.game.themeOverwrite(name)))) return;
        await tools.api.saveTheme(name, true);
      }
      await tools.reload();
      tools.notify(S.game.themeSaved(name));
    } catch (e) {
      tools.fail(e);
    }
  };
  return (
    <div class="game-theme-save">
      <Show
        when={open()}
        fallback={
          <div class="game-theme-save-row">
            <button type="button" class="ghost game-theme-save-open" onClick={show}>
              {S.game.themeSave}
            </button>
          </div>
        }
      >
        <div class="game-theme-save-row">
          <input
            ref={input}
            type="text"
            class="game-theme-save-name"
            placeholder={S.game.themeSaveName}
            aria-label={S.game.themeSaveName}
            maxlength={40}
            list="game-theme-names"
            onKeyDown={(e) => {
              if (e.key === "Enter") void save();
              if (e.key === "Escape") setOpen(false);
            }}
          />
          {/* 既存テーマを上書き更新しやすいよう、プロジェクト独自テーマ名を datalist 候補に提示する */}
          <datalist id="game-theme-names">
            <For each={props.themes.filter((t) => t.local)}>{(t) => <option value={t.name} />}</For>
          </datalist>
          <button type="button" class="primary" onClick={() => void save()}>
            {S.game.themeSaveOk}
          </button>
          <button type="button" class="ghost" onClick={() => setOpen(false)}>
            {S.game.themeSaveCancel}
          </button>
        </div>
      </Show>
      <p class="game-note">{S.game.themeSaveNote}</p>
    </div>
  );
}
