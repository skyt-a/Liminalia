import { forwardClass, forwardFunction, forwardValue } from "./host.ts";
import type * as Web from "@liminalia/web";
import type * as StdWeb from "@liminalia/std/web";

/**
 * Web 描画プラグイン（プラグインの "./web" エントリ）向け API 定義。
 * 定義ヘルパーと型を公開し、描画用ユーティリティ（ui、systemText など）はプレイヤー（ビルド済みゲームおよび開発サーバー）側の実装へ転送する。
 */

/** Web 描画プラグインを定義する型ヘルパー関数。 */
export function defineWebPlugin(plugin: Web.WebPlugin): Web.WebPlugin {
  return plugin;
}

/** 外部 JavaScript ファイルを読み込む（同一 URL は 1 度だけ読み込む）。 */
export const loadScript = forwardFunction<typeof Web.loadScript>("web", "loadScript");
/** 現在のプレイヤー言語に対応したシステム UI 文言を取得する。 */
export const systemText = forwardFunction<typeof Web.systemText>("web", "systemText");
/** プロジェクトデータ内のプレイヤー向け表示テキストを取得する（翻訳があれば翻訳文を返す）。 */
export const dataText = forwardFunction<typeof Web.dataText>("web", "dataText");
/** 標準システム画面と同じデザイン・操作感の共通 UI コンポーネント群（ボタン、選択肢、スライダーなど）。 */
export const ui = forwardValue<typeof Web.ui>("web", "ui");
/** レイヤー配置要素（@free-image で消去される要素）のセーブデータロード時の復元ハンドラを登録する。 */
export const registerLayerItem = forwardFunction<typeof StdWeb.registerLayerItem>("std-web", "registerLayerItem");
export const keepAwake = forwardFunction<typeof Web.keepAwake>("web", "keepAwake");
export const openExternal = forwardFunction<typeof Web.openExternal>("web", "openExternal");
export const vibrate = forwardFunction<typeof Web.vibrate>("web", "vibrate");
export const bindPlayerInput = forwardFunction<typeof Web.bindPlayerInput>("web", "bindPlayerInput");
export const padLabel = forwardFunction<typeof Web.padLabel>("web", "padLabel");
export const findChoiceAhead = forwardFunction<typeof Web.findChoiceAhead>("web", "findChoiceAhead");
export const renderSystem = forwardFunction<typeof Web.renderSystem>("web", "renderSystem");
export const screenActionName = forwardFunction<typeof Web.screenActionName>("web", "screenActionName");
export const ChoiceHistory = forwardClass<typeof Web.ChoiceHistory>("web", "ChoiceHistory");
/** メニューやキーバインドに割り当て可能なシステム操作名一覧。 */
export const SYSTEM_ACTIONS = forwardValue<typeof Web.SYSTEM_ACTIONS>("web", "SYSTEM_ACTIONS", "array");
export const SYSTEM_REQUESTS = forwardValue<typeof Web.SYSTEM_REQUESTS>("web", "SYSTEM_REQUESTS", "array");
/** 設定項目の値範囲（プロジェクトの liminalia.json の ui.settings を反映した範囲）。 */
export const SETTING_RANGES = forwardValue<typeof Web.SETTING_RANGES>("web", "SETTING_RANGES");

export type {
  BacklogEntry,
  BacklogScreenApi,
  ButtonHandle,
  ButtonOptions,
  ChoiceAheadOptions,
  ChoiceHandle,
  ChoiceJump,
  ChoiceOptions,
  ChoiceScreenApi,
  ChoiceScreenOption,
  ArchiveScreenApi,
  ArchiveScreenCategory,
  ArchiveScreenEntry,
  Completion,
  CompletionCount,
  ConfigScreenApi,
  ConfirmScreenApi,
  Curtain,
  DefineScreenOptions,
  DialogScreenApi,
  EffectScope,
  EffectScopeOptions,
  EndingScreenApi,
  ExtraScreenApi,
  HelpScreenApi,
  HitArea,
  ImportData,
  IndicatorApi,
  ItemsScreenApi,
  LoadFrom,
  MenuBarApi,
  MenuScreenApi,
  NameScreenApi,
  NameShown,
  NoticeOptions,
  PlayerControls,
  PlayerInput,
  PlayerInputOptions,
  PlayerProject,
  PluginTheme,
  RenderContext,
  RenderEvent,
  RenderEventOf,
  RenderEventType,
  RenderSystem,
  SaveLoadScreenApi,
  ScreenAction,
  ScreenContent,
  ScreenHandle,
  ScreenLifecycle,
  ScreenOptions,
  ScreenScript,
  ScreenScriptApi,
  ScrollbarHandle,
  ScrollbarOptions,
  SeedSave,
  SettingBinding,
  Settings,
  SettingsPatch,
  SliderHandle,
  SliderOptions,
  SlotInfo,
  SlotRef,
  SpritePart,
  SpritePartContext,
  SpritePartFactory,
  SpritePartVariant,
  StandardScreens,
  SystemAction,
  SystemController,
  SystemEnv,
  SystemEvent,
  SystemFactory,
  SystemRequest,
  SystemStatus,
  SystemText,
  TitleApi,
  TitleFactory,
  ToastApi,
  ToggleHandle,
  ToggleOptions,
  Transitions,
  WebPlugin,
} from "@liminalia/web";
