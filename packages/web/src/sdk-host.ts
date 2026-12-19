/**
 * プラグイン向け Web SDK（`@liminalia/sdk/web`）が呼び出す描画側の実体実装をホストブリッジへ登録する。
 * プラグインは `@liminalia/sdk/web` のみを参照し `@liminalia/web` を直接インポートしない場合があるため、プレイヤー入口（`main.ts`）とライブラリ入口（`index.ts`）で初期化する。
 */
import { provide as provideToSdk } from "@liminalia/sdk/host";
import * as uiPartsForSdk from "./ui-parts.ts";
import { loadScript as loadScriptForSdk } from "./load-script.ts";
import { systemText as systemTextForSdk } from "./system/strings.ts";
import { dataText as dataTextForSdk } from "./system/translation.ts";
import { keepAwake as keepAwakeForSdk, openExternal as openExternalForSdk, vibrate as vibrateForSdk } from "./native.ts";
import { bindPlayerInput as bindPlayerInputForSdk } from "./system/input.ts";
import { padLabel as padLabelForSdk } from "./system/pad-names.ts";
import { ChoiceHistory as ChoiceHistoryForSdk, findChoiceAhead as findChoiceAheadForSdk } from "./system/choice-history.ts";
import { renderSystem as renderSystemForSdk, screenActionName as screenActionNameForSdk, SYSTEM_ACTIONS as SYSTEM_ACTIONS_FOR_SDK, SYSTEM_REQUESTS as SYSTEM_REQUESTS_FOR_SDK } from "./plugin.ts";
import { SETTING_RANGES as SETTING_RANGES_FOR_SDK } from "./system/settings.ts";
provideToSdk("web", {
  loadScript: loadScriptForSdk,
  systemText: systemTextForSdk,
  dataText: dataTextForSdk,
  ui: uiPartsForSdk,
  keepAwake: keepAwakeForSdk,
  openExternal: openExternalForSdk,
  vibrate: vibrateForSdk,
  bindPlayerInput: bindPlayerInputForSdk,
  padLabel: padLabelForSdk,
  findChoiceAhead: findChoiceAheadForSdk,
  renderSystem: renderSystemForSdk,
  screenActionName: screenActionNameForSdk,
  ChoiceHistory: ChoiceHistoryForSdk,
  SYSTEM_ACTIONS: SYSTEM_ACTIONS_FOR_SDK,
  SYSTEM_REQUESTS: SYSTEM_REQUESTS_FOR_SDK,
  SETTING_RANGES: SETTING_RANGES_FOR_SDK,
});
