import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { screenScriptFile, screenTemplateFile } from "@liminalia/lang";

/**
 * 標準画面の HTML テンプレートのプロジェクトへのコピー、標準テンプレートとの差分算出、標準へのリセット処理（@liminalia/project/screen-copy）。
 * lim screens、MCP ツール、Studio の画面テンプレート管理（@liminalia/studio の server/screen-files.ts）から利用する。
 *
 * 標準画面の定義は呼び出し側から渡す（@liminalia/web/screen-rules の STANDARD_SCREENS と同形式の 画面名 → { template } マップ）。
 *
 * - コピー先は ui.templates の登録パスとし、未登録なら ui/screens/<画面>/<画面>.html に出力して登録する
 * - コピー時点の元パーツを .liminalia/screens/<画面>/<パーツ>.<version>.html に保存し、エンジン側の標準更新差分とユーザー編集差分を分離表示できるようにする
 * - 画面スクリプトはテンプレートと同ディレクトリ・同名の .js（未登録時は ui/screens/<画面>/<画面>.js）とする
 * - ユーザーの編集内容を勝手に消さないよう、既存ファイルは force 指定時のみ上書きし、標準へ戻す際はリネームして退避する
 */

/** コピー対象の標準画面定義（StandardScreen のうちテンプレート文字列のみ）。 */
export interface CopyableScreen {
  template: string;
}

/** テンプレート内のトップレベル <template> パーツ 1 つ分のテキストと範囲。 */
export interface TemplatePartText {
  /** data-part 属性値（未指定なら null）。 */
  name: string | null;
  version: number | undefined;
  /** <template> から </template> までの HTML 文字列。 */
  text: string;
  start: number;
  end: number;
}

/** コピー元のオリジナルパーツを保存するプロジェクト相対ディレクトリ。 */
export const SCREEN_ORIGINALS_DIR = ".liminalia/screens";

/** テンプレート HTML をトップレベルの <template> パーツごとに分割する（ネストされた <template> はパーツ内に含め、HTML コメント内は無視する）。 */
export function splitTemplateParts(html: string): TemplatePartText[] {
  const out: TemplatePartText[] = [];
  const token = /<!--[\s\S]*?(?:-->|$)|<template\b((?:[^>"']|"[^"]*"|'[^']*')*)>|<\/template\s*>/gi;
  let depth = 0;
  let open: { start: number; attrs: string } | null = null;
  for (const m of html.matchAll(token)) {
    if (m[0].startsWith("<!--")) continue;
    if (m[0].startsWith("</")) {
      if (depth === 0) continue;
      depth--;
      if (depth === 0 && open) {
        const end = m.index + m[0].length;
        const name = /\bdata-part\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(open.attrs);
        const version = /\bdata-version\s*=\s*(?:"\s*(\d+)\s*"|'\s*(\d+)\s*'|(\d+))/i.exec(open.attrs);
        const part = (name?.[1] ?? name?.[2] ?? name?.[3] ?? "").trim();
        const v = version?.[1] ?? version?.[2] ?? version?.[3];
        out.push({ name: part === "" ? null : part, version: v === undefined ? undefined : Number(v), text: html.slice(open.start, end), start: open.start, end });
        open = null;
      }
      continue;
    }
    if (depth === 0) open = { start: m.index, attrs: m[1] ?? "" };
    depth++;
  }
  return out;
}

// ---- パス解決 ----

const templatesOf = (ui: unknown): Record<string, unknown> => {
  const t = ui && typeof ui === "object" ? (ui as { templates?: unknown }).templates : undefined;
  return t && typeof t === "object" && !Array.isArray(t) ? (t as Record<string, unknown>) : {};
};

/** 指定画面のテンプレートパスを返す（ui.templates の登録パス、未登録なら既定の ui/screens/<画面>/<画面>.html）。プロジェクトルートからの / 区切り相対パス。 */
export function screenTemplatePath(ui: unknown, screen: string): string {
  return screenTemplateFile(templatesOf(ui), screen);
}

/** 指定画面のカスタム JS パスを返す（テンプレートと同ディレクトリ・同名の .js。構文チェックおよびランタイムと同規則）。 */
export function screenScriptPath(ui: unknown, screen: string): string {
  return screenScriptFile(templatesOf(ui), screen);
}

/** 指定画面のテンプレートが ui.templates に登録されているか。 */
export function screenRegistered(ui: unknown, screen: string): boolean {
  return typeof templatesOf(ui)[screen] === "string";
}

// ---- liminalia.json 読み書き ----

function readConfig(root: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(root, "liminalia.json"), "utf8")) as Record<string, unknown>;
}

function writeConfig(root: string, raw: Record<string, unknown>): void {
  writeFileSync(join(root, "liminalia.json"), `${JSON.stringify(raw, null, 2)}\n`);
}

/** プロジェクトルート内の絶対パスへ解決する（ルート外を指す場合は例外を投げる）。 */
function abs(root: string, file: string): string {
  const path = resolve(root, ...file.split("/"));
  const rel = relative(resolve(root), path);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error(`作品のフォルダの外は書けません: ${file}`);
  return path;
}

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function standardOf(screens: Readonly<Record<string, CopyableScreen>>, screen: string): CopyableScreen {
  const std = screens[screen];
  if (!std) throw new Error(`${screen} はテンプレートで作れる画面ではありません（テンプレートで作れる画面: ${Object.keys(screens).join("、")}）`);
  return std;
}

// ---- テンプレートのコピー ----

export interface CopyScreenOptions {
  /** コピー対象のパーツ名一覧（省略時は画面全体）。 */
  parts?: readonly string[];
  /** 既存のファイル（パーツ指定時は既存パーツ）を上書きするか。 */
  force?: boolean;
  /** 画面カスタム JS のスケルトンも同時生成するか。 */
  js?: boolean;
  /** 先頭コメントに記録するエンジンバージョン。 */
  engine?: string;
}

export interface CopyScreenResult {
  /** 出力先テンプレートファイルのプロジェクト相対パス。 */
  file: string;
  /** コピーしたパーツ名一覧。 */
  parts: string[];
  /** ui.templates に新規登録したか。 */
  registered: boolean;
  /** 保存したコピー元オリジナルファイルのパス一覧。 */
  originals: string[];
  /** 生成した画面カスタム JS のパス（js: true 指定時）。 */
  script?: string;
}

/** コピーしたテンプレート先頭に付与する案内コメント（人間向けでエンジンは参照しない）。 */
function header(screen: string, engine: string | undefined): string {
  return `<!-- 標準の画面 ${screen} のテンプレート${engine ? `（Liminalia ${engine}）` : ""}からコピーしました。部品の data-version はコピー元のバージョンなので、編集しても書き換えないでください。標準との違いは lim screens diff ${screen} で確認できます -->\n`;
}

/**
 * 標準画面のテンプレート（全体または指定パーツ）をプロジェクトへコピーし、ui.templates への登録と .liminalia/screens/ へのオリジナル保存を行う。
 * 全体コピー時は既存ファイルがあれば force 無しではエラーにし、パーツ指定時は既存ファイルへ追記・置換する（同名パーツが既にあれば force 無しではエラー）。
 */
export function copyScreen(root: string, screens: Readonly<Record<string, CopyableScreen>>, screen: string, o: CopyScreenOptions = {}): CopyScreenResult {
  const std = standardOf(screens, screen);
  const stdParts = splitTemplateParts(std.template).filter((p): p is TemplatePartText & { name: string } => p.name !== null);
  const wanted = o.parts && o.parts.length > 0 ? [...new Set(o.parts)] : null;
  for (const name of wanted ?? []) {
    if (!stdParts.some((p) => p.name === name)) throw new Error(`部品 ${name} は画面 ${screen} にありません（部品の名前: ${stdParts.map((p) => p.name).join("、")}）`);
  }
  const raw = readConfig(root);
  const file = screenTemplatePath(raw.ui, screen);
  const path = abs(root, file);
  const picked = wanted ? stdParts.filter((p) => wanted.includes(p.name)) : stdParts;
  const scriptFile = screenScriptPath(raw.ui, screen);
  if (o.js && !o.force && existsSync(abs(root, scriptFile))) throw new Error(`${scriptFile} はもうあります（書き直すなら --force を付けます）`);
  if (!wanted || !existsSync(path)) {
    if (existsSync(path) && !o.force) throw new Error(`${file} はもうあります（書き直すなら --force を付けます。部品だけを足すなら --part で選びます）`);
    const body = wanted ? `${picked.map((p) => p.text).join("\n")}\n` : std.template.endsWith("\n") ? std.template : `${std.template}\n`;
    write(path, `${header(screen, o.engine)}<style>\n</style>\n${body}`);
  } else {
    let html = readFileSync(path, "utf8");
    const mine = splitTemplateParts(html);
    const clash = picked.filter((p) => mine.some((m) => m.name === p.name));
    if (clash.length > 0 && !o.force) throw new Error(`部品 ${clash.map((p) => p.name).join("、")} はもう ${file} にあります（書き直すなら --force を付けます）`);
    // 文字オフセットがずれないよう末尾のパーツから置換し、未存在のパーツは末尾へ追記する
    for (const m of [...mine].reverse()) {
      const p = picked.find((x) => x.name === m.name);
      if (p) html = html.slice(0, m.start) + p.text + html.slice(m.end);
    }
    const added = picked.filter((p) => !mine.some((m) => m.name === p.name));
    if (added.length > 0) html = `${html.replace(/\s*$/, "\n")}${added.map((p) => p.text).join("\n")}\n`;
    write(path, html);
  }
  // コピー元のオリジナルパーツを保存する（同一バージョンの内容は不変なため既存ならスキップ）
  const originals: string[] = [];
  for (const p of picked) {
    const keep = `${SCREEN_ORIGINALS_DIR}/${screen}/${p.name}.${p.version ?? 0}.html`;
    const keepPath = abs(root, keep);
    if (!existsSync(keepPath)) write(keepPath, p.text);
    originals.push(keep);
  }
  const registered = !screenRegistered(raw.ui, screen);
  if (registered) {
    const ui = raw.ui && typeof raw.ui === "object" && !Array.isArray(raw.ui) ? (raw.ui as Record<string, unknown>) : {};
    ui.templates = { ...templatesOf(ui), [screen]: file };
    raw.ui = ui;
    writeConfig(root, raw);
  }
  const script = o.js ? writeScreenScript(root, screens, screen, { force: true }) : undefined;
  return { file, parts: picked.map((p) => p.name), registered, originals, ...(script ? { script } : {}) };
}

/** 画面カスタム JS のスケルトンコードを生成する。 */
function scriptSkeleton(screen: string, template: string): string {
  const name = template.split("/").pop()!;
  return `// 画面 ${screen} の JavaScript。テンプレート（${name}）から作った画面の要素と、画面の api を受け取る。
// 属性（data-role など）の働き、キー、フォーカス、読み上げは、ここに書かなくてもそのまま効く。属性で書けない動きだけを書く。
// api の中身: values（画面の値）、press(働きの名前)、close()、result(結果)、render(部品, 値)、text(標準の文言の鍵)。
// 書き方は Liminalia の資料 docs/design/screen-templates.md の「画面の JS」。

/**
 * @param {HTMLElement} screen テンプレートから作った画面の要素
 * @param {import("@liminalia/web").ScreenScriptApi} api 画面の api
 */
export default function (screen, api) {
  // 例: 画面の値を印にして、CSS から当てる
  // screen.dataset.kind = String(api.values.kind ?? "");

  // 閉じるときに片付けるもの（足した見張りなど）があれば、関数を返す
  return () => {};
}
`;
}

/** 画面カスタム JS のスケルトンを書き出す（既存ファイルがある場合は force 無しならエラー）。出力パスを返す。 */
export function writeScreenScript(root: string, screens: Readonly<Record<string, CopyableScreen>>, screen: string, o: { force?: boolean } = {}): string {
  standardOf(screens, screen);
  const ui = readConfig(root).ui;
  const file = screenScriptPath(ui, screen);
  const path = abs(root, file);
  if (existsSync(path) && !o.force) throw new Error(`${file} はもうあります（書き直すなら --force を付けます）`);
  write(path, scriptSkeleton(screen, screenTemplatePath(ui, screen)));
  return file;
}

// ---- 差分算出 ----

/** コピー元バージョンから現行の標準テンプレートまでのエンジン側変更内容。 */
export type StandardChange = { from: number | undefined; now: number; diff: string } | { from: number | undefined; now: number; missingOriginal: true };

export interface ScreenPartDiff {
  part: string;
  /** プロジェクト側パーツの data-version（コピー元バージョン）。 */
  version: number | undefined;
  /** 現行の標準パーツのバージョン（標準側に存在しない独自パーツなら undefined）。 */
  standardVersion: number | undefined;
  /** 現行の標準パーツからプロジェクト側パーツへの unified diff（同一または独自パーツなら空文字列）。 */
  authorDiff: string;
  /** コピー元バージョンから現行の標準パーツへの変更内容（未変更なら null）。 */
  standardChange: StandardChange | null;
}

export interface ScreenDiff {
  screen: string;
  file: string;
  parts: ScreenPartDiff[];
}

/** プロジェクトのテンプレートと現行標準との差分、およびコピー元バージョンから現行標準への変更点をパーツ単位で算出する。 */
export function diffScreen(root: string, screens: Readonly<Record<string, CopyableScreen>>, screen: string): ScreenDiff {
  const std = standardOf(screens, screen);
  const ui = readConfig(root).ui;
  if (!screenRegistered(ui, screen)) throw new Error(`${screen} は標準のテンプレートのままです（ui.templates.${screen} がありません。コピーするなら lim screens copy ${screen}）`);
  const file = screenTemplatePath(ui, screen);
  const path = abs(root, file);
  if (!existsSync(path)) throw new Error(`ui.templates.${screen} のファイル ${file} がありません`);
  const stdParts = splitTemplateParts(std.template);
  const out: ScreenPartDiff[] = [];
  for (const mine of splitTemplateParts(readFileSync(path, "utf8"))) {
    if (mine.name === null) continue;
    const now = stdParts.find((p) => p.name === mine.name);
    const authorDiff = now ? unifiedDiff(now.text, mine.text, `標準 ${mine.name}（バージョン ${now.version ?? "なし"}）`, `プロジェクト ${mine.name}（バージョン ${mine.version ?? "なし"}）`) : "";
    let standardChange: StandardChange | null = null;
    if (now?.version !== undefined && (mine.version === undefined || mine.version < now.version)) {
      const keep = join(root, ...SCREEN_ORIGINALS_DIR.split("/"), screen, `${mine.name}.${mine.version ?? 0}.html`);
      standardChange =
        mine.version !== undefined && existsSync(keep)
          ? { from: mine.version, now: now.version, diff: unifiedDiff(readFileSync(keep, "utf8"), now.text, `標準 ${mine.name}（バージョン ${mine.version}）`, `標準 ${mine.name}（バージョン ${now.version}）`) }
          : { from: mine.version, now: now.version, missingOriginal: true };
    }
    out.push({ part: mine.name, version: mine.version, standardVersion: now?.version, authorDiff, standardChange });
  }
  return { screen, file, parts: out };
}

/** 行単位の unified diff（前後 context 行、既定 3 行）を生成する。差分が無ければ空文字列を返す。 */
export function unifiedDiff(before: string, after: string, beforeLabel: string, afterLabel: string, context = 3): string {
  // 改行コードの違い（CRLF と LF）は差分として扱わない
  const split = (text: string) => text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  const a = split(before);
  const b = split(after);
  if (a.join("\n") === b.join("\n")) return "";
  // 最長共通部分列（LCS）を動的計画法で求める（テンプレートは小規模なため 2 次元テーブルで計算）
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const ops: { op: " " | "-" | "+"; line: string; a: number; b: number }[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) ops.push({ op: " ", line: a[i++]!, a: i, b: ++j });
    // 削除行（-）を追加行（+）より先に出力する
    else if (i < a.length && (j >= b.length || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) ops.push({ op: "-", line: a[i++]!, a: i, b: j });
    else ops.push({ op: "+", line: b[j++]!, a: i, b: j });
  }
  const lines = [`--- ${beforeLabel}`, `+++ ${afterLabel}`];
  let k = 0;
  while (k < ops.length) {
    if (ops[k]!.op === " ") {
      k++;
      continue;
    }
    let start = Math.max(0, k - context);
    let end = k;
    // 次の変更箇所が近接していれば同一ハンクにまとめる
    for (;;) {
      while (end < ops.length && ops[end]!.op !== " ") end++;
      let next = end;
      while (next < ops.length && ops[next]!.op === " ") next++;
      if (next < ops.length && next - end <= context * 2) end = next;
      else {
        end = Math.min(ops.length, end + context);
        break;
      }
    }
    const hunk = ops.slice(start, end);
    const aStart = hunk.find((o) => o.op !== "+");
    const bStart = hunk.find((o) => o.op !== "-");
    const aCount = hunk.filter((o) => o.op !== "+").length;
    const bCount = hunk.filter((o) => o.op !== "-").length;
    const aFrom = aStart ? aStart.a : (hunk[0]?.a ?? 0);
    const bFrom = bStart ? bStart.b : (hunk[0]?.b ?? 0);
    lines.push(`@@ -${aFrom},${aCount} +${bFrom},${bCount} @@`);
    for (const o of hunk) lines.push(`${o.op}${o.line}`);
    start = end;
    k = end;
  }
  return `${lines.join("\n")}\n`;
}

// ---- 標準へのリセット ----

export interface ResetScreenResult {
  /** ui.templates の登録を解除したか。 */
  unregistered: boolean;
  /** リネームして退避したファイルのプロジェクト相対パス一覧。 */
  moved: { from: string; to: string }[];
}

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * 指定画面を ui.templates から外して標準テンプレートに戻す。既存のテンプレートとカスタム JS は削除せず <名前>.reset-<日時>.html（.js）にリネームして退避する。
 * テンプレート登録もカスタム JS も存在しない場合はエラーを投げる。
 */
export function resetScreen(root: string, screen: string, now: Date = new Date()): ResetScreenResult {
  const raw = readConfig(root);
  const registered = screenRegistered(raw.ui, screen);
  const files = [screenTemplatePath(raw.ui, screen), screenScriptPath(raw.ui, screen)];
  const present = files.filter((f) => existsSync(abs(root, f)));
  // テンプレート未登録時は既定パスのカスタム JS のみを退避対象とする（未登録のテンプレートファイルは元々無効なため）
  const targets = registered ? present : present.filter((f) => f.endsWith(".js"));
  if (!registered && targets.length === 0) throw new Error(`${screen} は標準のテンプレートのままです（ui.templates.${screen} も画面の JS もありません）`);
  const time = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  // 同一秒に退避済みファイルがある場合は -2、-3 … を付与して上書きを防ぐ（テンプレートと JS で同じタイムスタンプサフィックスに揃える）
  const renamed = (stamp: string) => targets.map((from) => ({ from, to: from.replace(/\.(html|js)$/i, `.reset-${stamp}.$1`) }));
  let n = 1;
  while (renamed(n === 1 ? time : `${time}-${n}`).some((m) => existsSync(abs(root, m.to)))) n++;
  const moved = renamed(n === 1 ? time : `${time}-${n}`);
  for (const { from, to } of moved) renameSync(abs(root, from), abs(root, to));
  if (registered) {
    const ui = raw.ui as Record<string, unknown>;
    const templates = { ...templatesOf(ui) };
    delete templates[screen];
    if (Object.keys(templates).length > 0) ui.templates = templates;
    else delete ui.templates;
    writeConfig(root, raw);
  }
  return { unregistered: registered, moved };
}
