import { getOwner, runWithOwner, type Owner } from "solid-js";
import { S } from "./strings.ts";

/**
 * プラグイン向け UI ヘルパー（`splitter`, `assetField` 等）をマウントする Solid リアクティブ `Owner` の管理。
 * プラグイン自身は素の DOM API で実装されるため、独立したリアクティブルートを作らず親ビュー／ペインの `Owner` 配下にぶら下げることで、
 * コンテナ破棄時の自動クリーンアップとコンテキスト共有を両立する。
 *
 * `Owner` の解決順（`pluginOwner`）: `ctx` に付与された `Owner` → 呼び出し時点のアクティブ `Owner` → `mount` 実行中の退避 `Owner`。
 * プラグインの `mount` 自体はリアクティブトラッキング外（`Owner` なし）で呼び出す（`mount` 内で通知発行や Signal 更新を行うため）一方、
 * `ctx` を渡さない UI ヘルパー呼び出しでも退避 `Owner` を参照できるようにしている。
 */
const OWNER = Symbol("liminalia.studio.owner");

/** `Owner` を紐づけたコンテキスト型（オブジェクトのスプレッドコピーでも消えないよう Symbol プロパティで保持）。 */
type Owned = { [OWNER]?: Owner | null };

/** コンテキストオブジェクトに `Owner` を紐づけてそのまま返す。 */
export function withOwner<T extends object>(ctx: T, owner: Owner | null): T {
  (ctx as Owned)[OWNER] = owner;
  return ctx;
}

/** `mount` コールバック実行中に参照させる親コンテナ側の退避 `Owner`。 */
let mounting: Owner | null = null;

/** プラグイン（ビュー／ペイン）の `mount` を実行し、内部で生成される UI ヘルパーが `owner` 配下に登録されるようにする。 */
export function mountWithOwner<T>(owner: Owner | null, mount: () => T): T {
  const before = mounting;
  mounting = owner;
  try {
    return runWithOwner(null, mount);
  } finally {
    mounting = before;
  }
}

/** UI ヘルパーを登録する `Owner` を解決する。解決できない場合は呼び出し可能箇所を案内するエラーを投げる。 */
export function pluginOwner(ctx: object | undefined, what: string): Owner {
  const owner = (ctx as Owned | undefined)?.[OWNER] ?? getOwner() ?? mounting;
  if (!owner) throw new Error(S.plugins.noOwner(what));
  return owner;
}
