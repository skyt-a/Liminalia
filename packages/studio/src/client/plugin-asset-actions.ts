import type { StudioAssetAction, StudioAssetRef, StudioContext, StudioPlugin } from "../plugin.ts";

/** 素材画面およびキャラクター画面に表示する、プラグイン提供のアセット操作ボタン。 */
export interface PluginAssetButton {
  /** `"<プラグイン名>/<アクション名>"` 形式の一意キー。 */
  key: string;
  title: string;
  run(): void;
}

/**
 * 各プラグインのアセット操作定義（`assetActions`）を統合し、対象アセットに対するアクションボタン配列を返すリゾルバを生成する。
 * `accepts` が例外を投げたアクションは除外し、描画中の副作用を避けるためマイクロタスクでアクションごとに初回 1 回だけエラー通知する。
 * `run` 実行時の例外や Promise reject もアクション名付きで通知する（`contextFor` はクリック時に評価）。
 */
export function pluginAssetActions(
  plugins: readonly Pick<StudioPlugin, "name" | "assetActions">[],
  contextFor: (plugin: string) => StudioContext,
  report: (text: string) => void,
): (asset: StudioAssetRef) => PluginAssetButton[] {
  const actions = plugins.flatMap((p) => (p.assetActions ?? []).map((action) => ({ plugin: p.name, action })));
  const broken = new Set<string>();
  const fail = (action: StudioAssetAction, e: unknown) => report(`${action.title}: ${e instanceof Error ? e.message : String(e)}`);
  const accepts = (key: string, action: StudioAssetAction, asset: StudioAssetRef): boolean => {
    if (!action.accepts) return true;
    try {
      return action.accepts(asset) === true;
    } catch (e) {
      // 描画ごとに呼ばれるため、エラー通知は同一アクションにつき初回のみ行い以降は黙ってボタンを除外する
      if (!broken.has(key)) {
        broken.add(key);
        queueMicrotask(() => fail(action, e));
      }
      return false;
    }
  };
  return (asset) =>
    actions.flatMap(({ plugin, action }) => {
      const key = `${plugin}/${action.id}`;
      if (!accepts(key, action, asset)) return [];
      const target: StudioAssetRef = { ...asset, ...(asset.cast ? { cast: { ...asset.cast } } : {}) };
      return [
        {
          key,
          title: action.title,
          run: () => {
            try {
              void Promise.resolve(action.run(target, contextFor(plugin))).catch((e: unknown) => fail(action, e));
            } catch (e) {
              fail(action, e);
            }
          },
        },
      ];
    });
}
