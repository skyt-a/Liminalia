/**
 * Ink のタグ（`# bg: forest.png`）および Yarn Spinner のコマンド（`<<bg forest.png>>`）から `.lim` コマンドへの変換マッピング。
 *
 * キーはタグ／コマンド名（大文字・小文字区別なし）、値は出力する `.lim` 行のテンプレート文字列。プレースホルダ記法:
 * - `{1}`, `{2}`, ...: 1始まりの位置引数（不足時は `"missing"` 扱い）
 * - `{2?}`: 省略可能な位置引数（未指定時は空文字に展開）
 * - `{1:s}`: 秒数値を `.lim` の時間リテラルに変換（`2` → `2s`、単位付きはそのまま維持）
 * - `{*}`: 全引数を空白区切りで連結した文字列
 * 改行（`\n`）区切りで複数行出力に対応し、値に `null` を指定したタグ／コマンドは出力を抑制する。
 * プロジェクトの `liminalia.json`（`import.ink.commands` / `import.yarn.commands`）で追加・上書きできる。
 */
export type CommandMap = Readonly<Record<string, string | null>>;

/** デフォルトの変換マッピング。一般的なノベルゲームでよく使われるタグ／コマンド名を定義する。 */
export const DEFAULT_COMMANDS: CommandMap = {
  bg: "@bg {1}",
  background: "@bg {1}",
  bgm: "@bgm {1}",
  music: "@bgm {1}",
  "stop-bgm": "@stop-bgm",
  stop_bgm: "@stop-bgm",
  stopmusic: "@stop-bgm",
  stop_music: "@stop-bgm",
  se: "@se {1}",
  sfx: "@se {1}",
  sound: "@se {1}",
  voice: "@voice {1}",
  wait: "@wait {1:s}",
  chara: "@chara {1} {2?}",
  show: "@chara {1} {2?}",
  hide: "@chara-hide {1}",
  "hide-all": "@chara-hide-all",
  hide_all: "@chara-hide-all",
  quake: "@quake",
  shake: "@quake",
};

/** タグまたはコマンド文字列を名前と引数配列に分割する（`bg: forest.png` と `bg forest.png` の両形式に対応）。`"..."` で囲まれた引数は空白を含められる。 */
export function splitCommand(text: string): { name: string; args: string[] } {
  const t = text.trim();
  const m = /^([^\s:：]+)\s*[:：]?\s*(.*)$/s.exec(t);
  if (!m) return { name: t.toLowerCase(), args: [] };
  return { name: m[1]!.toLowerCase(), args: splitArgs(m[2]!) };
}

function splitArgs(text: string): string[] {
  const out: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|(\S+)/g;
  for (let m = re.exec(text); m; m = re.exec(text)) out.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[2]!);
  return out;
}

/** 値を `.lim` のコマンドパラメータとして出力可能な形式にフォーマットする（空文字、空白、`"` を含む場合は `"..."` でクォートしエスケープする）。 */
function arg(v: string): string {
  return /[\s"]/.test(v) || v === "" ? `"${v.replace(/[\\"]/g, (c) => `\\${c}`)}"` : v;
}

/** マッピング定義に従って `.lim` のコマンド行配列を生成する。未定義の名前は `"unmapped"`、必須引数不足は `"missing"`、`null` 指定の名前は空配列を返す。 */
export function mapCommand(map: CommandMap, name: string, args: readonly string[]): string[] | "unmapped" | "missing" {
  if (!Object.prototype.hasOwnProperty.call(map, name)) return "unmapped";
  const template = map[name];
  if (template === null || template === undefined) return [];
  let missing = false;
  const text = template.replace(/\{(\*|\d+)(\?|:s|:ms)?\}/g, (_, which: string, mod: string | undefined) => {
    if (which === "*") return args.map(arg).join(" ");
    const v = args[Number(which) - 1];
    if (v === undefined) {
      if (mod !== "?") missing = true;
      return "";
    }
    if (mod === ":s" || mod === ":ms") return /^-?\d+(\.\d+)?$/.test(v) ? `${v}${mod === ":s" ? "s" : "ms"}` : arg(v);
    return arg(v);
  });
  if (missing) return "missing";
  return text.split("\n").map((l) => l.replace(/[ \t]+$/, "").replace(/ {2,}/g, " "));
}
