import type { StudioState } from "../../protocol.ts";
import { errorText } from "../errors.ts";
import { aiAvailable } from "../model/agent-mode.ts";
import { goalFromInput } from "../model/text-progress.ts";
import { DEFAULT_TODO_WORDS } from "../model/todos.ts";
import { S, studioLanguage } from "../strings.ts";
import { openStudioSettings, type StudioSection, type StudioSettingsSource } from "../studio-settings.tsx";
import { aiEnv } from "./ai-env.ts";
import type { StudioApp } from "./context.ts";

/** 設定変更による画面リロード後に再度開くセクション名を保持する sessionStorage キー（AI 有効化や表示言語変更で使用）。 */
const REOPEN_KEY = "liminalia.studio.settingsReopen";

/** リロード後に再度開く設定セクション名を sessionStorage に記録する。 */
function rememberReopen(section: StudioSection): void {
  try {
    sessionStorage.setItem(REOPEN_KEY, section);
  } catch {
    // sessionStorage 書き込み不可の環境ではリロード後の自動再表示を省略する
  }
}

/** リロード前に記録された設定セクション名を取り出して削除する（無ければ null）。 */
function takeReopen(): string | null {
  try {
    const section = sessionStorage.getItem(REOPEN_KEY);
    sessionStorage.removeItem(REOPEN_KEY);
    return section;
  } catch {
    // sessionStorage 読み取り不可の環境では null を返す
    return null;
  }
}

/** 設定変更に伴うリロード直後であれば、該当セクションで Studio 設定モーダルを再度開く（初期化完了後に一度だけ呼ぶ）。 */
export function reopenStudioSettings(app: StudioApp): void {
  const section = takeReopen();
  if (section) void showStudioSettings(app, section as StudioSection);
}

/**
 * Studio 設定モーダル（studio-settings.tsx）を開く（「…」メニュー、⌘K、AI ペインのエージェント設定などから起動。section は初期表示タブ）。
 * オープン時に .liminalia/studio.json を読み込んで現在値を表示し、変更時は各画面と共通の Action（stats/saveGoal、todos/saveWords、reviews/author、shell/theme）を dispatch して store と表示を双方向同期する。
 * AI 関連セクション（エージェント、参照資料と指示、権限と承認、保存した依頼、通知）は AI 有効時のみ表示し、「AI を使う」トグル自体は AI 利用可能環境なら OFF 時も表示する。
 */
let showing = false;
export async function showStudioSettings(app: StudioApp, section?: StudioSection): Promise<void> {
  // モーダル表示中の重複起動を防ぐ
  if (showing) return;
  showing = true;
  try {
    await openSettings(app, section);
  } finally {
    showing = false;
  }
}

async function openSettings(app: StudioApp, section?: StudioSection): Promise<void> {
  const { store, tools, dispatch } = app;
  const read = () => tools.api.studioState();
  let state: StudioState;
  try {
    state = await read();
  } catch (e) {
    tools.notify(S.studioSettings.saveFailed(errorText(e)));
    return;
  }
  const todoWords = (s: StudioState) => (s.todoWords ?? [...DEFAULT_TODO_WORDS]).join(S.listSep);
  const goalText = (s: StudioState) => (s.textGoal ? String(s.textGoal) : "");
  const source: StudioSettingsSource = {
    // AI 利用不可環境（制限モードやブラウザ単体版）ではトグル自体を隠し、利用可能環境では OFF から ON に戻せるよう常時表示する
    ai: aiAvailable(aiEnv(app))
      ? {
          enabled: tools.state.aiEnabled,
          // 切り替え時は画面をリロードし、リロード後に設定モーダルを再度開く（ON 時はエージェントタブ、OFF 時は表示タブ）
          set: async (enabled) => {
            rememberReopen(enabled ? "agents" : "display");
            try {
              await tools.layout.setAiEnabled(enabled);
            } catch (e) {
              takeReopen();
              throw e;
            }
          },
          failed: (e) => tools.notify(S.agents.useFailed(errorText(e))),
          settings: tools.screens.ai
            ? {
                api: tools.api,
                notify: (text) => tools.notify(text),
                loadState: read,
                updateState: async (change) => {
                  await tools.state.update(change);
                },
              }
            : null,
        }
      : null,
    theme: { value: () => store.shell.state().theme, set: (theme) => void dispatch({ type: "shell/theme", theme }) },
    language: {
      value: studioLanguage() === "en" ? "en" : "ja",
      switch: async () => {
        rememberReopen("display");
        try {
          await tools.layout.switchLanguage();
        } catch (e) {
          takeReopen();
          throw e;
        }
      },
    },
    failed: (e) => tools.notify(S.studioSettings.saveFailed(errorText(e))),
    // コメント一覧画面と同様、未設定時はサーバーが解決した OS ユーザー名を既定表示する
    reviewer: {
      value: store.reviews.peekList()?.author ?? state.reviewer ?? "",
      set: async (name) => {
        await dispatch({ type: "reviews/author", name });
        return store.reviews.peekList()?.author ?? name;
      },
    },
    goal: {
      value: goalText(state),
      set: async (text) => {
        await dispatch({ type: "stats/saveGoal", goal: goalFromInput(text) });
        return goalText(await read());
      },
    },
    todoWords: {
      value: todoWords(state),
      set: async (text) => {
        await dispatch({ type: "todos/saveWords", text });
        return todoWords(await read());
      },
    },
  };
  await openStudioSettings(source, section);
}
