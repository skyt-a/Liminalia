import type { Diagnostic } from "./ast.ts";
import { opensBody } from "./credits.ts";

/**
 * `.lim` シナリオフォーマットのバージョン管理と、旧記法から現行記法へのマイグレーション（`lim migrate` および構文チェックの `renamed-command` / `renamed-param` で使用）。
 *
 * `SCRIPT_FORMAT` は現行の `.lim` フォーマット番号を表す。プロジェクトの `liminalia.json` の `format` に記述され（`lim new` と `lim migrate` が記録）、
 * 未指定のプロジェクトはバージョン導入前（1）として扱う。エンジンの対応バージョンより大きい `format` が指定されている場合は構文チェックで警告する。
 *
 * フォーマットの変遷:
 * - 1: バージョン番号導入前（2026-11-07 まで）
 * - 2: 旧コマンド名（`@show`, `@hide`, `@hide-all`, `@sprite-config`, `@scene`）を `@chara*` 系および `@scene-change` へ改称
 * - 3: 終了コマンドの `ending=` を画面表示文言（`"BAD END"` など）からエンディング種別（`bad`, `other` など）に変更し、表示タイトルを `title=` に分離
 *   （`endings.ts` の `migrateEndingSource`。旧形式の `ending=` も互換動作し、構文チェックが `legacy-ending` で通知する）
 * - 4: 遷移時間のパラメータ名を `fade=` から `time=` に統一（`@bg`, `@chara`, `@mask` など `RENAMED_PARAMS` 対象コマンド）。`time=` を別用途で持つコマンド
 *   （`@effect`, `@effect-off`, `@staff-roll`, `@flash`, `@chapter-card`, `@chapter-end`）および `fade-in` / `crossfade` / `hide-fade` 等は変更しない。
 *   旧 `fade=` も互換動作し（`args.ts` の `normalizeBooleanArgs` が `time` に読み替える）、構文チェックが `renamed-param` で通知する
 *
 * フォーマットを更新する際はここに変更履歴を追記し、`RENAMED_COMMANDS` 等の変換規則を追加した上で `SCRIPT_FORMAT` をインクリメントする。
 */
export const SCRIPT_FORMAT = 4;

/** 旧コマンド名から現行コマンド名および改称されたフォーマット番号へのマップ（パラメータ仕様はそのまま互換）。 */
export const RENAMED_COMMANDS: Readonly<Record<string, { to: string; format: number }>> = {
  show: { to: "chara", format: 2 },
  hide: { to: "chara-hide", format: 2 },
  "hide-all": { to: "chara-hide-all", format: 2 },
  "sprite-config": { to: "chara-config", format: 2 },
  scene: { to: "scene-change", format: 2 },
};

/** フォーマット 4 で `fade=` パラメータが `time=` に改称されたコマンド一覧。 */
const FADE_TO_TIME = [
  "bg", "chara", "plane", "plane-hide", "atmosphere", "dof", "tone", "chara-hide", "chara-hide-all", "bgm", "stop-bgm", "se", "stop-se", "mask", "mask-off", "scene-change", "window",
  "bgm-volume", "se-volume", "voice-filter", "stop-voice",
  "image", "free-image", "blend", "blend-off", "filter", "filter-off", "bg-movie", "stop-bg-movie", "blend-movie", "bg-place", "layer-text", "html", "html-hide",
  "particles", "particles-off", "flipbook-off",
] as const;

/** 旧パラメータ名の対応表（コマンド名 → 旧パラメータ名 → 現行パラメータ名）。組み込みコマンドのみ対象とし、同名マクロには適用しない。 */
export const RENAMED_PARAMS: Readonly<Record<string, Readonly<Record<string, string>>>> = Object.fromEntries(FADE_TO_TIME.map((name) => [name, { fade: "time" }]));

/**
 * 指定キーが旧パラメータ名であれば現行のパラメータ名を返す（該当しない場合は null）。
 * コマンド仕様が旧名を持たず現行名を持つ組み込みコマンドにのみ適用する（マクロや同名プラグインコマンドは除外）。
 */
export function renamedParam(spec: { name: string; macro?: boolean; params: Readonly<Record<string, unknown>> }, key: string): string | null {
  if (spec.macro) return null;
  const to = RENAMED_PARAMS[spec.name]?.[key];
  return to !== undefined && !(key in spec.params) && to in spec.params ? to : null;
}

/** マイグレーションで書き換えた1箇所の記録（1始まりの行番号、変更前後の表記）。 */
export interface MigrationChange {
  line: number;
  from: string;
  to: string;
}

/**
 * シナリオテキスト内の旧記法を現行記法へ変換する。旧コマンド名（RENAMED_COMMANDS）および旧パラメータ名（RENAMED_PARAMS、例: `@bg x.jpg fade=1s` → `time=1s`）を書き換える。
 * 行頭コマンド（`@scene …`）、インラインコマンド（`{@show …}`）、`@define` 内の行を対象とし、
 * `@script`、`@html`、`@staff-roll` のブロック本体およびコメント行は変更しない。
 * macros に含まれるプロジェクト定義マクロと同名のコマンドは置換しない（旧テンプレートの `@define scene` など）。改行コード（CRLF / LF）は維持する。
 */
export function migrateSource(source: string, macros: ReadonlySet<string> = new Set()): { text: string; changes: MigrationChange[] } {
  const renames = Object.entries(RENAMED_COMMANDS).filter(([from]) => !macros.has(from));
  const names = renames.map(([from]) => from.replace(/-/g, "\\-")).sort((a, b) => b.length - a.length).join("|");
  const head = renames.length > 0 ? new RegExp(`^(\\s*@)(${names})(?=\\s|$)`) : null;
  const inline = renames.length > 0 ? new RegExp(`(?<!\\\\)\\{@(${names})(?=[\\s}])`, "g") : null;
  const to = (from: string) => RENAMED_COMMANDS[from]!.to;
  const rows = source.split("\n");
  const changes: MigrationChange[] = [];
  /** 行内（行頭コマンドおよびインライン `{@…}`）の旧パラメータ名を現行名へ置換する（コマンド名の置換後に呼ばれる）。 */
  const params = (row: string, line: number): string => {
    let next = row.replace(/^(\s*@)([a-z][a-z0-9-]*)(.*)$/s, (all, at: string, name: string, rest: string) => {
      const renamed = renameArgs(rest, name, macros);
      for (const c of renamed.changes) changes.push({ line, from: `${name} ${c.from}=`, to: `${name} ${c.to}=` });
      return renamed.changes.length > 0 ? `${at}${name}${renamed.text}` : all;
    });
    // 本文中のインラインコマンド `{@コマンド名 …}`（閉じ `}` は引用符と括弧の外側で探す）
    const out: string[] = [];
    let at = 0;
    for (const m of next.matchAll(/(?<!\\)\{@([a-z][a-z0-9-]*)/g)) {
      if (m.index! < at) continue;
      const begin = m.index! + m[0].length;
      const close = closingBrace(next, begin);
      if (close < 0) break;
      const renamed = renameArgs(next.slice(begin, close), m[1]!, macros);
      for (const c of renamed.changes) changes.push({ line, from: `${m[1]} ${c.from}=`, to: `${m[1]} ${c.to}=` });
      out.push(next.slice(at, begin), renamed.text);
      at = close;
    }
    if (at > 0) next = out.join("") + next.slice(at);
    return next;
  };
  let raw = false;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const line = row.replace(/\r$/, "").trim();
    if (raw) {
      if (line === "@end") raw = false;
      continue;
    }
    if (line.startsWith("//")) continue;
    const m = /^@([a-z][a-z0-9-]*)(?:\s+(.*))?$/.exec(line);
    if (m && (m[1] === "script" || opensBody(m[1]!, (m[2] ?? "").trim()))) {
      // 生テキスト本体を持つブロック開始行自体（例: `@html notice fade=300ms`）のパラメータは変換対象にする
      rows[i] = params(row, i + 1);
      raw = true;
      continue;
    }
    let next = head
      ? row.replace(head, (_all, at: string, from: string) => {
          changes.push({ line: i + 1, from, to: to(from) });
          return `${at}${to(from)}`;
        })
      : row;
    if (inline)
      next = next.replace(inline, (_all, from: string) => {
        changes.push({ line: i + 1, from, to: to(from) });
        return `{@${to(from)}`;
      });
    rows[i] = params(next, i + 1);
  }
  return { text: rows.join("\n"), changes };
}

/** コマンド名直後のパラメータ文字列内にある旧パラメータ名を現行名へ置換する（引用符内や式の括弧内は走査しない）。 */
function renameArgs(text: string, command: string, macros: ReadonlySet<string>): { text: string; changes: { from: string; to: string }[] } {
  const table = macros.has(command) ? undefined : RENAMED_PARAMS[command];
  if (!table) return { text, changes: [] };
  const changes: { from: string; to: string }[] = [];
  let out = "";
  let quote = false;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === "\\") {
        out += c + (text[i + 1] ?? "");
        i++;
        continue;
      }
      if (c === '"') quote = false;
      out += c;
      continue;
    }
    if (c === '"') quote = true;
    else if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0 && (i === 0 || /\s/.test(text[i - 1]!))) {
      const word = /^([a-z][a-z0-9-]*)=/.exec(text.slice(i));
      const to = word ? table[word[1]!] : undefined;
      if (word && to !== undefined) {
        changes.push({ from: word[1]!, to });
        out += `${to}=`;
        i += word[0].length - 1;
        continue;
      }
    }
    out += c;
  }
  return { text: out, changes };
}

/** インラインコマンド `{@…}` を閉じる `}` の位置を返す（引用符や括弧の内部はスキップする。見つからなければ -1）。 */
function closingBrace(text: string, from: number): number {
  let quote = false;
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === "\\") i++;
      else if (c === '"') quote = false;
    } else if (c === '"') quote = true;
    else if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    else if (c === "}" && depth === 0) return i;
  }
  return -1;
}

/**
 * `liminalia.json` の `commandDefaults` 内の旧コマンド名・旧パラメータ名を現行名へ変換する（同名マクロが存在するコマンドは変更しない）。
 * 旧パラメータ名（`fade`）と現行名（`time`）が同一コマンドに両方指定されている場合、旧名は無視されていた値なので削除し `dropped`（例: `{ from: "chara.fade", kept: "chara.time" }`）に記録する。
 */
export function migrateCommandDefaults(defaults: Record<string, unknown>, macros: ReadonlySet<string> = new Set()): { defaults: Record<string, unknown>; changes: { from: string; to: string }[]; dropped: { from: string; kept: string }[] } {
  const out: Record<string, unknown> = {};
  const changes: { from: string; to: string }[] = [];
  const dropped: { from: string; kept: string }[] = [];
  for (const [name, value] of Object.entries(defaults)) {
    const renamed = RENAMED_COMMANDS[name];
    if (renamed && !macros.has(name) && !(renamed.to in defaults)) {
      out[renamed.to] = value;
      changes.push({ from: name, to: renamed.to });
    } else out[name] = value;
  }
  // パラメータ名の変換（`"bg": { "fade": "1s" }` → `"time"`）。現行名が既に併記されている場合は旧名を削除する
  for (const [name, value] of Object.entries(out)) {
    const table = macros.has(name) ? undefined : RENAMED_PARAMS[name];
    if (!table || !value || typeof value !== "object" || Array.isArray(value)) continue;
    const params = value as Record<string, unknown>;
    if (!Object.keys(params).some((k) => table[k] !== undefined)) continue;
    out[name] = Object.fromEntries(
      Object.entries(params).flatMap(([k, v]) => {
        const to = table[k];
        if (to === undefined) return [[k, v]];
        if (to in params) {
          dropped.push({ from: `${name}.${k}`, kept: `${name}.${to}` });
          return [];
        }
        changes.push({ from: `${name}.${k}`, to: `${name}.${to}` });
        return [[to, v]];
      }),
    );
  }
  return { defaults: out, changes, dropped };
}

/** `liminalia.json` の `format`（シナリオフォーマット番号）を検証する。1以上の整数でなければエラー、エンジンの対応版より新しければ警告を返す。 */
export function checkFormat(format: unknown): Diagnostic[] {
  if (format === undefined) return [];
  if (typeof format !== "number" || !Number.isInteger(format) || format < 1) {
    // 0.1.17 以前のフォーマッタ設定（`"format": { "indent": 2 }`）が残っている場合は `fmt` への移行（`lim migrate`）を案内する
    const hint = format && typeof format === "object" && !Array.isArray(format) ? "整形の設定は fmt に移します（lim migrate）" : `"format": ${SCRIPT_FORMAT}`;
    return [{ severity: "error", code: "bad-config", message: `format は 1 以上の整数で書きます: ${JSON.stringify(format)}`, file: "liminalia.json", line: 1, hint }];
  }
  if (format > SCRIPT_FORMAT) {
    return [{ severity: "warning", code: "newer-format", message: `シナリオのフォーマットバージョン（format: ${format}）が、このエンジンの対応バージョン（${SCRIPT_FORMAT}）より新しくなっています`, file: "liminalia.json", line: 1, hint: "新しいバージョンのエンジン（lim）でチェックしてください" }];
  }
  return [];
}
