// シナリオ分岐マップ（StoryMap）の構築処理はプレイヤー側のフローチャートと共有するため `@liminalia/lang` から再エクスポートする
export { buildStoryMap, promisedTargets, type StoryMapInput, type TargetHook } from "@liminalia/lang";
