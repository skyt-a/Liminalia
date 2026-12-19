import type { ProjectConfig } from "@liminalia/project";
import { parseSignCommand } from "../../sign/windows.ts";
import { updateModule } from "../../update.ts";
import { fail } from "./shared.ts";

type SteamConfig = NonNullable<NonNullable<ProjectConfig["build"]>["steam"]>;

/** 今回のビルドで使用する Steam 連携設定を解決する（Steam 非対応ビルドの場合は null）。 */
export function steamFor(steam: SteamConfig | undefined, choice: string | undefined): Omit<SteamConfig, "variants"> | null {
  const pick = (choice ?? process.env.LIMINALIA_STEAM ?? "").trim();
  if (pick === "off" || pick === "none") return null;
  if (pick === "") {
    if (!steam) return null;
    const { variants: _, ...rest } = steam;
    return rest;
  }
  const { variants, ...rest } = steam ?? { appId: 0 };
  if (/^\d+$/.test(pick)) return { ...rest, appId: Number(pick) };
  const id = variants?.[pick];
  if (id === undefined) return fail(`Steam のエディション設定に ${pick} がありません（${Object.keys(variants ?? {}).join("、") || "登録されたエディションがありません"}）`);
  return { ...rest, appId: id };
}

/** Windows 実行ファイルのラッパーコマンドを解決する（環境変数 LIMINALIA_WIN_WRAP_COMMAND 優先、"off" なら無効）。引数に "{file}" が無ければエラーで中断する。 */
export function wrapCommand(configured: string[] | undefined, env: Record<string, string | undefined> = process.env): string[] | null {
  const fromEnv = (env.LIMINALIA_WIN_WRAP_COMMAND ?? "").trim();
  if (fromEnv === "off") return null;
  const command = fromEnv ? parseSignCommand(fromEnv) : configured;
  if (!command || command.length === 0) return null;
  if (!command.some((a) => a.includes("{file}"))) return fail('Windows 版の保護コマンドには、実行ファイルの場所に "{file}" を指定してください');
  return command;
}

type UpdateConfig = NonNullable<NonNullable<ProjectConfig["build"]>["update"]>;

/**
 * デスクトップ版に埋め込むアップデート確認設定（game.json の update）を解決する。環境変数 LIMINALIA_UPDATE_URL が優先され、"off" なら無効化する。
 * Steam 版は Steam クライアント側でアップデートが配信されるため、update.steam が明示的に true の場合のみ有効にする。
 */
export function updateFor(update: UpdateConfig | undefined, steam: unknown, env: Record<string, string | undefined> = process.env): { url: string; startup: boolean; publicKey?: string[] } | null {
  const fromEnv = (env.LIMINALIA_UPDATE_URL ?? "").trim();
  if (fromEnv === "off") return null;
  const url = fromEnv || update?.url;
  if (!url) return null;
  if (steam && update?.steam !== true) return null;
  if (!/^https:\/\//.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) return fail(`アップデート確認の URL は https:// から始まる形式で指定してください: ${url}`);
  // 署名検証用の公開鍵（build.update.publicKey）の形式をビルド前に検証し、不正な場合は中断する
  const keys = update?.publicKey === undefined ? [] : Array.isArray(update.publicKey) ? update.publicKey : [update.publicKey];
  if (keys.length === 0 && url.startsWith("https://")) return fail("公開更新を使うには build.update.publicKey が必要です");
  for (const k of keys) {
    try {
      updateModule.publicKeyFrom(k);
    } catch (e) {
      fail(`アップデート確認の公開鍵を読み込めませんでした: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { url, startup: update?.checkOnStartup !== false, ...(keys.length > 0 ? { publicKey: keys } : {}) };
}
