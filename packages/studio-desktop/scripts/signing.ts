import { macSigning, type MacSigning } from "../../cli/src/sign/mac.ts";
import { windowsSigning, type WindowsSigner } from "../../cli/src/sign/windows.ts";
import update from "../../desktop/update.cjs";
import { studioUrlAllowed } from "../src/main/app-update.ts";
import { reportUrlAllowed } from "../src/shared/report.ts";

/**
 * デスクトップ版 Studio の配布・署名設定を環境変数（および package.json の liminaliaStudio）から解決する。
 * パッケージビルド開始前に呼び出し、必須項目の不足や不整合があれば例外を投げる。
 * コード署名・公証にはゲームエクスポートと共通のモジュール（packages/cli/src/sign）および環境変数を使用する:
 *   - macOS: LIMINALIA_MAC_SIGN_IDENTITY, LIMINALIA_NOTARY_*, LIMINALIA_NOTARIZE
 *   - Windows: LIMINALIA_WIN_PFX（+ LIMINALIA_WIN_PFX_PASSWORD）または LIMINALIA_WIN_SIGN_COMMAND
 * いずれも未設定の場合は null となり、macOS は ad-hoc 署名、Windows は署名なしでビルドする。
 */

type Env = Record<string, string | undefined>;
export type Target = "mac" | "windows";

export interface StudioRelease {
  updateUrl: string | null;
  /** 更新マニフェスト（update.json）の署名検証用公開鍵（LIMINALIA_STUDIO_UPDATE_PUBLIC_KEY、Ed25519 base64）。 */
  updatePublicKey?: string | null;
  /** 問題報告の受付先 URL テンプレート（LIMINALIA_STUDIO_REPORT_URL または package.json の liminaliaStudio.reportUrl。{title} / {body} を置換する https URL）。 */
  reportUrl?: string | null;
  mac: MacSigning | null;
  windows: WindowsSigner | null;
}

export function studioRelease(targets: readonly Target[], root: string, configuredUrl: unknown, env: Env = process.env, configuredReportUrl: unknown = undefined): StudioRelease {
  const report = (env.LIMINALIA_STUDIO_REPORT_URL ?? (typeof configuredReportUrl === "string" ? configuredReportUrl : "")).trim();
  if (report !== "" && !reportUrlAllowed(report)) throw new Error(`問題の報告の受け付けの場は https の URL で書きます（{title} と {body} に題と中身が入ります）: ${report}`);
  const given = (env.LIMINALIA_STUDIO_UPDATE_URL ?? (typeof configuredUrl === "string" ? configuredUrl : "")).trim();
  if (given !== "" && !studioUrlAllowed(given)) throw new Error(`更新の配信先は https の URL で書きます（確かめ用に http://127.0.0.1 も使えます）: ${given}`);
  const mac = targets.includes("mac") ? macSigning(undefined, root, env) : null;
  const win = targets.includes("windows") ? windowsSigning(undefined, root, { env }) : null;
  if (win?.problem) throw new Error(`${win.problem}（環境変数 LIMINALIA_WIN_PFX と LIMINALIA_WIN_SIGN_COMMAND を外すと署名せずに作ります）`);
  const publicKey = (env.LIMINALIA_STUDIO_UPDATE_PUBLIC_KEY ?? "").trim();
  // 配信先 URL のみ設定して公開鍵を埋め込まない場合、署名検証なしで更新を適用してしまい配信先侵害時に任意コード実行につながるため禁止する（ローカルテスト用 127.0.0.1 を除く）
  if (given !== "" && publicKey === "" && !/^http:\/\/127\.0\.0\.1[:/]/.test(given)) throw new Error("更新の配信先を書くときは、一覧の署名を確かめる公開鍵 LIMINALIA_STUDIO_UPDATE_PUBLIC_KEY も入れます（鍵の作り方は docs/distribution.md の「制作アプリの更新」）");
  if (publicKey !== "") {
    try {
      update.publicKeyFrom(publicKey);
    } catch (e) {
      throw new Error(`LIMINALIA_STUDIO_UPDATE_PUBLIC_KEY を読めません: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { updateUrl: given === "" ? null : given, updatePublicKey: publicKey === "" ? null : publicKey, reportUrl: report === "" ? null : report, mac, windows: win?.signer ?? null };
}

/** アプリ同梱の package.json に書き込む liminaliaStudio フィールドを生成する（実行時に src/main/distribution.ts の parseDistribution が参照）。 */
export function distributionFields(release: StudioRelease, target: Target): Record<string, unknown> {
  return {
    ...(release.updateUrl ? { updateUrl: release.updateUrl } : {}),
    ...(release.updatePublicKey ? { updatePublicKey: release.updatePublicKey } : {}),
    ...(release.reportUrl ? { reportUrl: release.reportUrl } : {}),
    ...(target === "mac" && release.mac?.notary ? { notarized: true } : {}),
    ...(target === "windows" && release.windows ? { codeSigned: true } : {}),
  };
}
