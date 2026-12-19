import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CORE_COMMANDS, createRegistry, withCommandDefaults, type Registry, type VoiceLock } from "@liminalia/lang";
import { CONFIG_FILE, loadCommandPlugins, loadProject, projectDataReader, readCast, readVoiceLock, type CastFile, type Project } from "@liminalia/project";
import { projectRuntimeOptions, type CommandImpl, type ProjectRuntimeOptions } from "@liminalia/runtime";
import { combinePlugins, type CommandPlugin } from "@liminalia/plugin-host";

/** CLI 起動時に --restricted フラグが指定されたか（main.ts が LIMINALIA_RESTRICTED=1 を設定する際に記録し、ビルド拒否メッセージで環境変数指定時と区別する）。 */
let restrictedFlag = false;

/** --restricted フラグが指定されたことを記録する（main.ts から呼ばれる）。 */
export function markRestrictedFlag(): void {
  restrictedFlag = true;
}

/** 制限モード（プラグイン無効状態）でのビルド拒否エラーメッセージを返す（--restricted フラグ指定時と環境変数 LIMINALIA_RESTRICTED=1 指定時で解除手順を出し分ける）。 */
export function restrictedBuildMessage(env: Readonly<Record<string, string | undefined>> = process.env, byFlag = restrictedFlag): string {
  if (byFlag) return "--restricted が指定されているため書き出せません（プロジェクトのプラグインを読み込まずに書き出すと、別のゲームになります）。--restricted を外してから書き出してください";
  if (env.LIMINALIA_RESTRICTED === "1") return "環境変数 LIMINALIA_RESTRICTED=1 で制限付きになっているため書き出せません。LIMINALIA_RESTRICTED を外してから書き出してください";
  return "制限付きで開いているため書き出せません（プロジェクトのプラグインを読み込まずに書き出すと、別のゲームになります）";
}

/** 各 CLI コマンドで共通利用する、読み込み済みプロジェクト情報およびプラグイン・コマンドレジストリのコンテキスト。 */
export interface Context {
  project: Project;
  cast: CastFile;
  plugins: CommandPlugin[];
  /** 組み込みコマンドとプラグインコマンドの仕様にプロジェクト設定の既定値（commandDefaults）を適用したレジストリ。 */
  registry: Registry;
  implementations: CommandImpl[];
  combined: ReturnType<typeof combinePlugins>;
}

/**
 * ヘッドレス実行用のランタイムオプションを生成する（lim trace, lim test, lim coverage, lim reach, lim build --seed, lim voice-lock 用）。
 * プレイヤー実行時と同じく @liminalia/runtime の projectRuntimeOptions を用いてプロジェクト設定から構築する（言語は原文言語、翻訳適用なし）。
 * 実行回数上限、エラー時の停止可否、乱数シードなど呼び出し元固有の設定は返却後に追加する。
 */
export function runtimeOptionsOf(ctx: Context): ProjectRuntimeOptions {
  return projectRuntimeOptions({
    config: ctx.project.config,
    speakers: ctx.cast.speakers,
    commands: ctx.implementations,
    cast: ctx.cast.cast,
    voiceLock: voiceLockOf(ctx.project),
    // データファイルを参照するコマンド（図鑑、調査画面など）向けの ctx.data リーダー
    loadData: projectDataReader(ctx.project),
  });
}

/** 自動連番ボイスの固定情報（voice-lock.json）を読み込む。未作成または読み込み失敗時は null を返す（プレイヤーと同様。構文エラー等は lim check 側で報告する）。 */
function voiceLockOf(project: Project): VoiceLock | null {
  try {
    return readVoiceLock(project);
  } catch {
    // パース不能なロックファイルは未設定として扱う（プレイヤー側の player-info.ts と同様。JSON 構文エラーは lim check が bad-voice-lock として報告する）
    return null;
  }
}

export async function loadContext(dir: string): Promise<Context> {
  const project = loadProject(dir);
  const plugins = await loadCommandPlugins(project);
  const combined = combinePlugins(plugins);
  return {
    project,
    cast: readCast(project),
    plugins,
    // プロジェクトの既定値（commandDefaults）を反映したレジストリ（構文チェックや lim trace で省略されたパラメータの既定値解決に使用）
    registry: withCommandDefaults(createRegistry(CORE_COMMANDS, combined.specs), project.config.commandDefaults),
    implementations: combined.implementations,
    combined,
  };
}

/**
 * 位置引数の先頭がプロジェクトディレクトリ（liminalia.json を含むフォルダ）であればそれを取り出し、そうでなければカレントディレクトリを返す。
 * optional: true 指定時はどちらにも liminalia.json が見つからない場合に null を返す。
 */
export function takeProjectDir(args: string[]): string;
export function takeProjectDir(args: string[], o: { optional: true }): string | null;
export function takeProjectDir(args: string[], o?: { optional: true }): string | null {
  const first = args[0];
  if (first !== undefined && !first.startsWith("--") && existsSync(join(first, CONFIG_FILE))) {
    args.shift();
    return first;
  }
  if (existsSync(CONFIG_FILE)) return ".";
  if (o?.optional) return null;
  throw new Error(`プロジェクトが見つかりません。${CONFIG_FILE} のあるフォルダを指定してください`);
}

// インポート用の変換器は、取り込みやリファレンス生成を行うときだけ読み込む。
export async function loadImportProfile(project: Project) {
  return (await import("@liminalia/ks-import/node")).loadImportProfile(project);
}

export async function loadPluginImports(project: Project) {
  return (await import("@liminalia/ks-import/node")).loadPluginImports(project);
}

export function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, "utf8")) as T;
}

export interface Flags {
  positional: string[];
  flags: Map<string, string | true>;
}

const BOOLEAN_FLAGS = new Set(["count", "update", "json", "settle", "title", "intro", "no-import", "no-verify", "seed-overwrite", "write", "force", "check", "fresh", "zip", "dmg", "github", "strict", "dry-run", "all", "aab", "archive", "upload", "preview", "rebuild", "require-endings", "clear-rerecord", "assets", "no-assets", "fast", "log", "shots", "untranslated", "changed", "stamp-ids", "lines", "feedback", "only-used", "resume", "no-audio", "auto", "endings", "screens", "portrait", "landscape", "line", "no-studio"]);

/** CLI 引数を位置引数とフラグにパースする。booleans は値を取らない真偽値フラグ名の集合（既定は全サブコマンド共通のフラグ集合。lim new の --title 等は値を取るため含めない）。 */
export function parseFlags(argv: string[], booleans: ReadonlySet<string> = BOOLEAN_FLAGS): Flags {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const eq = a.indexOf("=", 2);
      if (eq >= 0) {
        // --flag=value 形式の処理（--min-lines=80 など）。
        // 真偽値フラグの場合は否定値（false / 0 / no / off）なら無効、それ以外なら有効として扱う（--write=false で誤って有効化されないようにするため）
        const key = a.slice(2, eq);
        if (booleans.has(key)) {
          if (!/^(?:false|0|no|off)$/i.test(a.slice(eq + 1))) flags.set(key, true);
        } else {
          flags.set(key, a.slice(eq + 1));
        }
        continue;
      }
      const name = a.slice(2);
      const next = argv[i + 1];
      if (!booleans.has(name) && next !== undefined && !next.startsWith("--")) {
        flags.set(name, next);
        i++;
      } else {
        flags.set(name, true);
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

export function str(flags: Flags, name: string): string | undefined {
  const v = flags.flags.get(name);
  return typeof v === "string" ? v : undefined;
}
