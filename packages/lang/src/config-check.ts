import type { Diagnostic, DiagnosticFix } from "./ast.ts";
import { typoDistance } from "./check.ts";
import { jsonLines } from "./data-schema.ts";
import { stripBom } from "./encoding.ts";

/**
 * 設定 JSON ファイル（`liminalia.json`、`cast.json`、`lang/<言語>.json`）の構文・スキーマ検証。
 * JSON パースエラーの発生位置（行・列）と理由を分かりやすいメッセージで返し、
 * JSON Schema（`packages/project/schemas`、`ProjectConfig` 等の型から生成）に定義されていない未知のプロパティを類似キー候補付きで警告する。
 */

/** バリデーションで使用する JSON Schema のサブセット型。 */
export interface JsonSchema {
  type?: string | string[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  enum?: unknown[];
  required?: string[];
  $schema?: string;
}

/** JSON の構文エラー位置（`offset` は 0 始まりの文字オフセット）とエラー理由を返す。正常な JSON であれば `null` を返す。 */
export function jsonSyntaxError(text: string): { offset: number; reason: string } | null {
  let i = 0;
  class Stop {
    constructor(
      readonly offset: number,
      readonly reason: string,
    ) {}
  }
  const fail = (reason: string, at = i): never => {
    throw new Stop(at, reason);
  };
  const ws = () => {
    for (;;) {
      while (i < text.length && /[ \t\r\n﻿]/.test(text[i]!)) i++;
      if (text.startsWith("//", i) || text.startsWith("/*", i)) fail("JSON にはコメントを書けません");
      return;
    }
  };
  const end = () => (i >= text.length ? fail("途中で終わっています（閉じ括弧か値が足りません）") : undefined);
  const string = () => {
    i++;
    while (i < text.length && text[i] !== '"') {
      if (text[i] === "\n" || text[i] === "\r") fail("文字列の中で改行できません（改行は \\n と書きます）");
      if (text[i] === "\\") i++;
      i++;
    }
    if (i >= text.length) fail("文字列が閉じていません");
    i++;
  };
  const value = (): void => {
    ws();
    end();
    const c = text[i]!;
    if (c === "{") return object();
    if (c === "[") return array();
    if (c === '"') return string();
    const literal = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i));
    if (!literal) fail(c === "'" ? "文字列は \"…\" で囲みます（' は使えません）" : "値として読めません（文字列は \"…\" で囲みます）");
    i += literal![0].length;
  };
  const object = () => {
    i++;
    ws();
    end();
    if (text[i] === "}") {
      i++;
      return;
    }
    for (;;) {
      ws();
      end();
      if (text[i] === "}") fail("最後の項目のあとの , は書けません");
      if (text[i] !== '"') fail("項目の名前は \"…\" で囲みます");
      string();
      ws();
      end();
      if (text[i] !== ":") fail("項目の名前のあとに : が必要です");
      i++;
      value();
      ws();
      end();
      if (text[i] === ",") {
        i++;
        continue;
      }
      if (text[i] === "}") {
        i++;
        return;
      }
      fail("値のあとに , か } が必要です（前の行の終わりの , を忘れていませんか）");
    }
  };
  const array = () => {
    i++;
    ws();
    end();
    if (text[i] === "]") {
      i++;
      return;
    }
    for (;;) {
      ws();
      end();
      if (text[i] === "]") fail("最後の値のあとの , は書けません");
      value();
      ws();
      end();
      if (text[i] === ",") {
        i++;
        continue;
      }
      if (text[i] === "]") {
        i++;
        return;
      }
      fail("値のあとに , か ] が必要です");
    }
  };
  try {
    value();
    ws();
    if (i < text.length) fail("値のあとに余分なものがあります");
    return null;
  } catch (e) {
    if (e instanceof Stop) return { offset: e.offset, reason: e.reason };
    throw e;
  }
}

/** 文字列内のオフセット位置を行番号・列番号（ともに 1 始まり）へ変換する。 */
export function lineColumn(text: string, offset: number): { line: number; column: number } {
  const before = text.slice(0, offset);
  const line = before.split("\n").length;
  return { line, column: offset - (before.lastIndexOf("\n") + 1) + 1 };
}

/**
 * 設定 JSON テキストをパースして検証する。構文エラー時は該当行・列のエラー診断（`code`）を返し、
 * パース成功時はパース結果の `value` と JSON Schema にない未知キーの警告（`unknown-config-key`）を返す。
 */
export function readConfigJson(text: string, file: string, schema: JsonSchema | null, code = "bad-config", skip: readonly string[] = []): { value: unknown; diagnostics: Diagnostic[] } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    const at = jsonSyntaxError(text) ?? { offset: 0, reason: "JSON として読めません" };
    const { line, column } = lineColumn(text, at.offset);
    return { value: undefined, diagnostics: [{ severity: "error", code, message: `JSON として読めません: ${at.reason}`, file, line, column }] };
  }
  return { value, diagnostics: schema ? unknownConfigKeys(value, schema, file, text, skip) : [] };
}

/**
 * JSON Schema に定義されていない未知キー（`additionalProperties: false` のオブジェクト内）を検出し、類似キーがあれば置換修正案付きで警告する。
 * ルートの `$schema` プロパティは許容する。`skip` に指定されたトップレベルキー（別の専用バリデータが未知キーを検証する `"ui"` など）は走査をスキップする。
 */
export function unknownConfigKeys(value: unknown, schema: JsonSchema, file: string, text?: string, skip: readonly string[] = []): Diagnostic[] {
  const out: Diagnostic[] = [];
  const lines = text ? jsonLines(text) : new Map<string, number>();
  const pointer = (path: readonly string[]) => path.map((p) => `/${p.replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");
  const walk = (v: unknown, s: JsonSchema | undefined, path: string[]) => {
    if (!s || v === null || typeof v !== "object" || skip.includes(path.join("."))) return;
    if (Array.isArray(v)) {
      if (s.items) v.forEach((x, i) => walk(x, s.items, [...path, String(i)]));
      return;
    }
    // anyOf を含むスキーマでは、オブジェクト型スキーマ候補が 1 つに定まる場合のみプロパティを検証する
    const objects = (s.anyOf ?? [s]).filter((x) => x.properties || x.additionalProperties !== undefined);
    if (objects.length !== 1) return;
    const shape = objects[0]!;
    for (const [key, child] of Object.entries(v as Record<string, unknown>)) {
      const known = shape.properties?.[key];
      if (known) {
        walk(child, known, [...path, key]);
        continue;
      }
      if (typeof shape.additionalProperties === "object") {
        walk(child, shape.additionalProperties, [...path, key]);
        continue;
      }
      if (shape.additionalProperties !== false || (path.length === 0 && key === "$schema")) continue;
      const names = Object.keys(shape.properties ?? {});
      let near: string | null = null;
      let best = Infinity;
      for (const n of names) {
        const d = typoDistance(key.toLowerCase(), n.toLowerCase());
        if (d < best) [near, best] = [n, d];
      }
      if (near === null || best > Math.max(1, Math.floor(key.length / 3))) near = null;
      const where = [...path, key].join(".");
      const fix: DiagnosticFix | undefined = near ? { kind: "replace", find: JSON.stringify(key), with: JSON.stringify(near) } : undefined;
      out.push({
        severity: "warning",
        code: "unknown-config-key",
        message: `${file} の ${where} は知らない項目のため、使われません`,
        file,
        line: lines.get(pointer([...path, key])) ?? 1,
        ...(near ? { hint: `${near} のことですか？` } : { hint: `書ける項目: ${names.join("、")}` }),
        ...(fix ? { fix, fixes: [fix] } : {}),
      });
    }
  };
  walk(value, schema, []);
  return out;
}

/**
 * プロジェクト ID（`liminalia.json` の `id`）の許容パターン。`@liminalia/project` の `PROJECT_ID_PATTERN` と `PROJECT_ID_MAX`（40 文字）に相当する
 * （`lang` パッケージから `project` へ依存できないため同定義を持ち、一致をテストで検証する）。
 */
export const PROJECT_ID_SHAPE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;

/** `liminalia.json` の `variables` に定義可能な変数名パターン（`game.` または `system.` プレフィックス付きの識別子）。 */
export const VARIABLE_KEY = /^(game|system)\.[\p{ID_Start}_][\p{ID_Continue}_]*$/u;

/**
 * `liminalia.json` の設定値エラー（無効化して読み込みを継続する `variables` の型・キー名、`saves.location`）および `id` 形式の警告を検証する。
 * `config` はパース済みオブジェクト、`text` は行番号特定用の元 JSON 文字列。`loadProject` はここでエラーになった項目を無視して読み込む。
 */
export function configValueProblems(config: unknown, text: string, file = "liminalia.json"): Diagnostic[] {
  if (!config || typeof config !== "object" || Array.isArray(config)) return [];
  const c = config as { id?: unknown; variables?: unknown; saves?: { location?: unknown } | null };
  let lines: Map<string, number> | null = null;
  const out: Diagnostic[] = [];
  const problem = (pointer: string, message: string, severity: Diagnostic["severity"] = "error") => {
    lines ??= jsonLines(text);
    out.push({ severity, code: "bad-config", message, file, line: lines.get(pointer) ?? 1 });
  };
  // 形式外の id でも警告にとどめてプロジェクトは開けるようにする（パストラバーサル等の危険な id は loadProject 側で拒否する）
  if (typeof c.id === "string" && c.id !== "" && !PROJECT_ID_SHAPE.test(c.id)) {
    problem("/id", `${file} の id ${JSON.stringify(c.id)} は英数字、_、- で書き、英数字で始めて 40 文字までにします（書き出したフォルダとセーブデータの名前になります）`, "warning");
  }
  if (c.variables !== undefined) {
    if (typeof c.variables !== "object" || c.variables === null || Array.isArray(c.variables)) problem("/variables", `${file} の variables は "game.名前" → 値 の形で書きます`);
    else {
      for (const key of Object.keys(c.variables)) {
        if (!VARIABLE_KEY.test(key)) problem(`/variables/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`, `${file} の variables の ${key} は "game.名前" か "system.名前" で書きます`);
      }
    }
  }
  const location = c.saves && typeof c.saves === "object" ? c.saves.location : undefined;
  if (location !== undefined && location !== "user" && location !== "portable") problem("/saves/location", `${file} の saves.location は "user" か "portable" です`);
  return out;
}

/** 設定エラーの診断 `code` から対応するトップレベル項目の JSON Pointer へのマップ。行番号を持たないバリデータの診断を該当セクションの行へ配置するために使う。 */
const CONFIG_SECTIONS: Readonly<Record<string, string>> = {
  "bad-ui": "/ui",
  "bad-chapters": "/chapters",
  "bad-auto-layout": "/autoLayout",
  "bad-extra": "/extra",
  "bad-after-load": "/afterLoad",
  "bad-command-defaults": "/commandDefaults",
  "bad-items": "/items",
  "bad-rules": "/check/rules",
  "bad-scenes": "/scenes",
  "unknown-tone": "/ui/backgroundTones",
};

/** 未使用話者の診断メッセージ（`flow-check.ts` の `unused-speaker`）から話者名を抽出する正規表現。 */
const UNUSED_SPEAKER = /^話者 (.+) はどの台詞にも使われていません$/;

/** 診断メッセージ内に含まれる設定パス（`ui.window.padding`、`check.sound.off`、`chapters[2].target` など）を抽出する正規表現。 */
const CONFIG_PATH = /(?:^|[^\w.])((?:ui|extra|chapters|items|check|scenes|commandDefaults|entry|format|afterLoad|variables|saves|paths|build|languages|plugins)(?:\.[\w-]+|\[\d+\])*)/;

/**
 * 設定ファイル（`liminalia.json`、`cast.json`）の 1 行目に仮配置された診断を、実際の該当プロパティ行へ再配置する（`text` はファイルの JSON 文字列）。
 * メッセージ内の設定パス（`ui.window.padding` など）、`commandDefaults` の `@コマンド の パラメータ`、`cast.json` の未使用話者（`speakers` 配列要素）やキャラクター ID から JSON Pointer を特定し、
 * 見つからなければ診断 `code` に対応するセクション行（`CONFIG_SECTIONS`）へフォールバックする。該当行がない場合や JSON パース不能時は元の行番号を維持する。
 */
export function placeConfigLines(diagnostics: readonly Diagnostic[], text: string, file: string): Diagnostic[] {
  let lines: Map<string, number> | null = null;
  const lineOf = (pointers: readonly string[]): number | undefined => {
    lines ??= jsonLines(text);
    for (const p of pointers) {
      const at = lines.get(p);
      if (at !== undefined) return at;
    }
    return undefined;
  };
  /** JSON Pointer とその親パス群を深い順に列挙する。 */
  const prefixes = (pointer: string): string[] => {
    const parts = pointer.split("/").slice(1);
    return parts.map((_, i) => `/${parts.slice(0, parts.length - i).join("/")}`);
  };
  /** `cast.json` の `speakers` 配列キャッシュ（未使用話者の行番号解決用。パース失敗時は空配列）。 */
  let speakers: readonly unknown[] | null = null;
  const speakerIndex = (name: string): number => {
    if (speakers === null) {
      const value: unknown = jsonSyntaxError(text) === null ? JSON.parse(stripBom(text)) : null;
      const list = value && typeof value === "object" ? (value as { speakers?: unknown }).speakers : undefined;
      speakers = Array.isArray(list) ? list : [];
    }
    return speakers.indexOf(name);
  };
  return diagnostics.map((d) => {
    if (d.file !== file || d.line !== 1) return d;
    const tries: string[] = [];
    // 未使用話者（flow-check.ts の unused-speaker）は speakers 配列内の該当要素の行に配置する
    const speaker = d.code === "unused-speaker" ? UNUSED_SPEAKER.exec(d.message)?.[1] : undefined;
    if (speaker !== undefined && speakerIndex(speaker) >= 0) tries.push(`/speakers/${speakerIndex(speaker)}`);
    const path = CONFIG_PATH.exec(d.message)?.[1];
    if (path) tries.push(...prefixes(`/${path.replace(/\[(\d+)\]/g, ".$1").split(".").join("/")}`));
    const command = d.code === "bad-command-defaults" ? /@([a-z][a-z0-9-]*) の ([a-z][a-z0-9-]*)/.exec(d.message) : null;
    if (command) tries.push(`/commandDefaults/${command[1]}/${command[2]}`, `/commandDefaults/${command[1]}`);
    const who = d.cast?.who;
    if (who !== undefined) tries.push(`/cast/${who.replace(/~/g, "~0").replace(/\//g, "~1")}`);
    const section = CONFIG_SECTIONS[d.code];
    if (section) tries.push(...prefixes(section));
    const line = tries.length > 0 ? lineOf(tries) : undefined;
    return line !== undefined && line !== 1 ? { ...d, line } : d;
  });
}
