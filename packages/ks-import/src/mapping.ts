import type { CommandSpec, ParamType, Registry } from "@liminalia/lang";
import { bool, color, ms, str, type TagConversion, type TagProfile } from "./convert.ts";
import type { Params } from "./types.ts";

/**
 * .ks タグから .lim コマンドへのマッピング定義。
 * コマンド自身の仕様（パラメータの型、名前なしパラメータ、デフォルト値）は二重管理せず、コマンドレジストリ（コア＋標準＋プラグイン）から参照する。
 * マッピング表はインポート処理側（本パッケージの標準変換表および各プラグインの "./import" エントリ）のみが保持し、ビルド後のゲーム本体には含まれない。
 *
 * 対応する .lim コマンドのデフォルト値は .ks タグの省略時挙動に合わせて設計されており、
 * 「.ks で指定された属性のうちデフォルト値と異なるもの」だけを出力する機械的変換で意味が保たれる。
 */
export interface TagMapping {
  /** 変換先の .lim コマンド名（先頭の "@" は含めない）。 */
  command: string;
  /** 変換対象とする .ks タグ名の配列。 */
  tags: readonly string[];
  /** .lim のパラメータ名から .ks の属性名への対応表。未指定のパラメータはハイフンをアンダースコアに置換した属性名に対応付け、null 指定時は対応する .ks 属性なしとして扱う。 */
  params?: Readonly<Record<string, string | null>>;
  /**
   * 機械的な属性マッピングだけでは変換できない場合のカスタム変換関数。null を返した場合は機械的変換にフォールバックする。
   * tag には実際の .ks タグ名が渡される（tags に複数タグを登録してタグごとに分岐する場合に使用）。
   */
  convert?(pm: Params, tag: string, ctx: TagMappingContext): TagConversion | null;
  /**
   * true を返した場合はこのマッピングを適用せず、組み込みの標準変換処理に委譲する。
   * 組み込みタグ（[jump] など）のうち特定の属性パターンだけをプラグインコマンドへ変換したい場合に使用する。
   */
  defer?(pm: Params): boolean;
  /** 変換時に無視する .ks 属性名の配列（視覚効果に影響しない属性や Liminalia では不要な属性）。 */
  ignore?: readonly string[];
  /**
   * 直後に続く [s] タグを吸収して出力から除去するか。
   * .ks では UI 表示後に [s] で停止して UI 側から [jump] していたタグが、.lim では単一コマンド内で待機・ジャンプまで完結する場合に true にする。
   */
  swallowStop?: boolean;
}

export interface TagMappingContext {
  /** 変換先 .lim コマンドの仕様定義。 */
  spec: CommandSpec;
  /** 現在変換中の .ks ファイルパス（data/scenario からの相対パス）。 */
  file: string;
  /** このマッピング定義の params / ignore ルールに従って機械的変換を実行する。 */
  mechanical(pm: Params): TagConversion;
  /**
   * 別のコマンドのマッピング定義を使って tag として変換する（対象マッピングに convert があればそれを呼び、なければ機械的変換を行う）。
   * command に対応するマッピングのうち tag を含むもの（なければ最後の定義）を使用する。defer と swallowStop は評価しない。
   */
  convertAs(command: string, pm: Params, tag: string): TagConversion;
}

/** .ks の属性値文字列を、指定された ParamType に対応する .lim のパラメータ記法に変換する。 */
export function ksValue(type: ParamType, value: string): string {
  switch (type.kind) {
    case "duration":
      return ms(value);
    case "bool":
      return bool(value);
    case "color":
      return color(value);
    case "number":
    case "int":
      return /^-?\d+(\.\d+)?$/.test(value.trim()) ? String(Number(value)) : str(value);
    default:
      return str(value);
  }
}

/** コマンド仕様（CommandSpec）とマッピング設定に基づき、.ks 属性群を機械的に TagConversion へ変換する。 */
export function mechanicalConversion(spec: CommandSpec, pm: Params, mapping: Pick<TagMapping, "params" | "ignore"> = {}): TagConversion {
  const positional: string[] = [];
  const named: TagConversion["named"] = [];
  const notes: string[] = [];
  const used = new Set<string>(["cond"]);
  const ksName = (name: string) => {
    const key = mapping.params?.[name];
    return key === undefined ? name.replace(/-/g, "_") : key;
  };
  for (const name of spec.positional) {
    const p = spec.params[name]!;
    const key = ksName(name);
    if (key === null) continue;
    used.add(key);
    const raw = pm[key];
    if (raw === undefined || raw === "") {
      if (p.required) notes.push(`必須の ${key} がありません`);
      break;
    }
    positional.push(ksValue(p.type, raw));
  }
  for (const [name, p] of Object.entries(spec.params)) {
    if (spec.positional.includes(name)) continue;
    const key = ksName(name);
    if (key === null) continue;
    used.add(key);
    const raw = pm[key];
    if (raw === undefined || raw === "") continue;
    let defaultValue = p.default ?? null;
    if (p.significantIf !== undefined) {
      const controlKey = ksName(p.significantIf);
      const control = controlKey === null ? undefined : pm[controlKey];
      const enabled = control ? bool(control) !== "false" : spec.params[p.significantIf]?.default === "true";
      if (enabled) defaultValue = null;
    }
    named.push([name, ksValue(p.type, raw), defaultValue]);
  }
  for (const key of Object.keys(pm)) {
    if (!used.has(key) && !(mapping.ignore ?? []).includes(key) && !key.startsWith("_")) notes.push(`${key}=${pm[key]} は変換していません`);
  }
  return notes.length > 0 ? { name: spec.name, positional, named, notes } : { name: spec.name, positional, named };
}

/**
 * TagMapping 配列から convert() に渡す TagProfile を構築する（コマンド仕様は registry から解決する）。
 * 同一タグまたは同一コマンドに対する定義が複数ある場合は後勝ちで上書きする。
 */
export function toProfile(mappings: readonly TagMapping[], registry: Registry): TagProfile {
  for (const m of mappings) {
    if (!registry.has(m.command)) throw new Error(`.ks のタグ ${m.tags.map((t) => `[${t}]`).join(" ")} の変換先 @${m.command} が命令の仕様にありません`);
  }
  const run = (m: TagMapping, pm: Params, tag: string, file: string): TagConversion => {
    const spec = registry.get(m.command)!;
    const ctx: TagMappingContext = {
      spec,
      file,
      mechanical: (p) => mechanicalConversion(spec, p, m),
      convertAs: (command, p, t) => {
        const tables = mappings.filter((x) => x.command === command);
        const other = tables.findLast((x) => x.tags.includes(t)) ?? tables.at(-1);
        if (!other) throw new Error(`@${command} の変換表がありません`);
        return run(other, p, t, file);
      },
    };
    return m.convert?.(pm, tag, ctx) ?? ctx.mechanical(pm);
  };
  const profile: TagProfile = {};
  for (const m of mappings) {
    for (const tag of m.tags) {
      profile[tag] = (pm, ctx) => {
        if (m.defer?.(pm)) return null;
        const converted = run(m, pm, tag, ctx?.file ?? "");
        return m.swallowStop ? { ...converted, swallowStop: true } : converted;
      };
    }
  }
  return profile;
}

/** マッピング配列から「.lim コマンド名 → 対応する変換元 .ks タグ名配列」の逆引きマップを作成する（リファレンス生成用。順序は定義順）。 */
export function tagsByCommand(mappings: readonly TagMapping[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const m of mappings) {
    const list = out.get(m.command) ?? [];
    for (const tag of m.tags) if (!list.includes(tag)) list.push(tag);
    out.set(m.command, list);
  }
  return out;
}
