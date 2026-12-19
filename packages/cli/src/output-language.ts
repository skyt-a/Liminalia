/**
 * CLI（lim）の出力メッセージ（ヘルプ、エラー、進捗）の言語解決ルール。全サブコマンド共通で main.ts から 1 回だけ呼ばれる。
 *
 * 1. `--lang` オプション（`en` または `ja`。`lim shot --lang ko` のようなゲーム内言語指定は CLI 出力言語の対象外として次へ進む）
 * 2. 環境変数 `LIMINALIA_LANG`（`en` または `ja`）
 * 3. 端末のロケール環境変数（`LC_ALL` → `LC_MESSAGES` → `LANG` の順で最初に非空の値）。`ja` で始まれば日本語、`C` / `POSIX` はスキップ、それ以外は英語
 * 4. いずれでも決まらない場合のフォールバックは日本語
 */
export type OutputLanguage = "ja" | "en";

/** ロケール文字列が `en` または `ja` を表す場合に対応する言語コードを返す（`en-US`, `ja_JP.UTF-8` 等も対応。それ以外は null）。 */
function named(value: string | undefined): OutputLanguage | null {
  const v = value?.trim().toLowerCase() ?? "";
  if (/^en(?:[-_.@]|$)/.test(v)) return "en";
  if (/^ja(?:[-_.@]|$)/.test(v)) return "ja";
  return null;
}

/** 端末のロケール環境変数（`LC_ALL`, `LC_MESSAGES`, `LANG`）から出力言語を判定する（未決定なら null）。 */
function terminalLanguage(env: Readonly<Record<string, string | undefined>>): OutputLanguage | null {
  const value = [env.LC_ALL, env.LC_MESSAGES, env.LANG].find((v) => v !== undefined && v.trim() !== "")?.trim();
  if (value === undefined) return null;
  // C / POSIX ロケール（C.UTF-8 を含む）は言語未指定として扱う
  if (/^(c|posix)(?:[.@]|$)/i.test(value)) return null;
  return named(value) ?? "en";
}

/** CLI の出力言語を決定する。flag には `--lang` の指定値（未指定時は undefined）を渡す。 */
export function outputLanguage(flag: string | undefined, env: Readonly<Record<string, string | undefined>> = process.env): OutputLanguage {
  return named(flag) ?? named(env.LIMINALIA_LANG) ?? terminalLanguage(env) ?? "ja";
}

/** コマンドライン引数配列から `--lang` の値を抽出する（`--lang=value` 形式も対応。複数指定時は最後の値を優先し、未指定時は undefined）。 */
export function langFlag(args: readonly string[]): string | undefined {
  let out: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--lang" && args[i + 1] !== undefined && !args[i + 1]!.startsWith("--")) out = args[++i];
    else if (a.startsWith("--lang=")) out = a.slice("--lang=".length);
  }
  return out;
}
