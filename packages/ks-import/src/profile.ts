import type { Registry } from "@liminalia/lang";
import type { TagProfile } from "./convert.ts";
import type { AfterImportResult, TyranoImportProfile } from "./import.ts";
import { toProfile } from "./mapping.ts";

/**
 * 複数のインポートプロファイル（標準変換表および各プラグインの "./import"）を単一のプロファイルに統合する。
 * 配列順にマージし、同一タグ・同一コマンドのマッピングは後勝ちとする。[iscript] の変換ルールは先頭のプロファイルから順に試行する。
 * afterImport と writeCast フックは登録順にすべて実行する（cast は後勝ちでマージし、notes と変更ファイル一覧は連結する）。
 */
export function combineImportProfiles(profiles: readonly TyranoImportProfile[]): TyranoImportProfile {
  const combined: TyranoImportProfile = {
    skipFiles: profiles.flatMap((p) => p.skipFiles ?? []),
    tags: Object.assign({}, ...profiles.map((p) => p.tags ?? {})) as TagProfile,
    plugins: profiles.flatMap((p) => p.plugins ?? []),
    mappings: profiles.flatMap((p) => p.mappings ?? []),
    scriptRules: profiles.flatMap((p) => p.scriptRules ?? []),
    unsupportedTags: Object.assign({}, ...profiles.map((p) => p.unsupportedTags ?? {})) as Record<string, string>,
    backport: Object.assign({}, ...profiles.map((p) => p.backport ?? {})) as NonNullable<TyranoImportProfile["backport"]>,
  };
  const scriptProfiles = profiles.flatMap((p) => (p.scriptProfile ? [p.scriptProfile] : []));
  if (scriptProfiles.length > 0) {
    combined.scriptProfile = (code) => {
      for (const f of scriptProfiles) {
        const r = f(code);
        if (r) return r;
      }
      return null;
    };
  }
  const afterImports = profiles.flatMap((p) => (p.afterImport ? [p.afterImport.bind(p)] : []));
  if (afterImports.length > 0) {
    combined.afterImport = async (ctx) => {
      const out: AfterImportResult = {};
      for (const f of afterImports) {
        const r = await f(ctx);
        if (!r) continue;
        if (r.cast) out.cast = { ...(out.cast ?? {}), ...r.cast };
        if (r.notes) out.notes = [...(out.notes ?? []), ...r.notes];
      }
      return out;
    };
  }
  const writeCasts = profiles.flatMap((p) => (p.writeCast ? [p.writeCast.bind(p)] : []));
  if (writeCasts.length > 0) {
    combined.writeCast = async (ctx) => {
      const files: string[] = [];
      for (const f of writeCasts) files.push(...((await f(ctx)) ?? []));
      return files;
    };
  }
  return combined;
}

/**
 * TyranoImportProfile から convert() に渡すタグ変換マップ（TagProfile）と [iscript] 変換関数を構築する。
 * タグ定義は mappings → unsupportedTags → tags の順に重ねて後勝ちで解決し、[iscript] は scriptProfile、次いで scriptRules を先頭から順に試行する。
 */
export function resolveImportProfile(profile: TyranoImportProfile, registry: Registry): { tags: TagProfile; scriptProfile: (code: string) => string[] | null } {
  const tags = toProfile(profile.mappings ?? [], registry);
  for (const [tag, reason] of Object.entries(profile.unsupportedTags ?? {})) {
    tags[tag] = () => ({ name: "", positional: [], named: [], unsupported: reason });
  }
  Object.assign(tags, profile.tags ?? {});
  const rules = profile.scriptRules ?? [];
  return {
    tags,
    scriptProfile: (code) => {
      const r = profile.scriptProfile?.(code);
      if (r) return r;
      for (const rule of rules) {
        const out = rule(code);
        if (out) return out;
      }
      return null;
    },
  };
}
