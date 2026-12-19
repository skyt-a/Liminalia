import { assetReferences, CHOICE_OPTION, isVariablePath, parse, parseTargetText, projectMacros, renameInData, renameVariableInLine, resolveTargetText, targetSitesOf, variableUses, type Cast, type CommandSpec, type Script, type TranslationFile, type VoiceLock } from "@liminalia/lang";
import { commandSiteAt, namedArgs, optionSite, tokenAt, type Token } from "@liminalia/lang/line-syntax";
import { baselineRenames, jsonIndent, moveReviewThreads, moveVoiceLock, translationMoves, voiceLockMoves, type MovedLine } from "@liminalia/editor/label-follow";
import {
  assetSites,
  castNameProblem,
  castSites,
  macroNameProblem,
  macroSites,
  moveCastImages,
  moveTranslationEntries,
  renameInCast,
  renameStateAssets,
  renameStateCast,
  renameStateFile,
  renameStateVariable,
  renameTranslationFileKeys,
  renameTranslationSpeaker,
  renameVoiceLockFileKeys,
  renameVoiceLockSpeaker,
  rewriteAssetInScript,
  rewriteCastInScript,
  rewriteConfigAssets,
  rewriteConfigCast,
  rewriteConfigFile,
  rewriteConfigMacro,
  rewriteConfigVariable,
  rewriteFileInScript,
  rewriteInlineAssets,
  rewriteMacroInScript,
  rewriteSpeakerInScript,
  rewriteVariableInScript,
  speakerSites,
  variableSites,
  type NameSite,
  type ScriptRewrite,
} from "@liminalia/editor/name-rename";
import { targetVariables } from "@liminalia/editor/label-rename";
import { assetRenameLeft, assetUsePlace, isRenamedCss, renameCssAssets } from "@liminalia/editor/asset-rename";
import type { AssetUse, ReviewThread, StudioState } from "@liminalia/editor/protocol";
import type { AssetTextSource } from "@liminalia/project/asset-uses";
import type { Location, Position, Range, SymbolInformation, TextEdit, WorkspaceEdit } from "vscode-languageserver";
import { labelAt, renameLabelEdit, specOf, type Lang, type RenameFiles, type TextFile } from "./actions.ts";
import { walk, type LimProject } from "./model.ts";

/**
 * シンボル参照検索（⇧F12）、リネーム（F2）、ワークスペースシンボル検索（⌘T）。
 * 対象シンボルはシーン（ラベル）、シナリオファイル、マクロ（@define）、変数、キャラクター、話者、アセット。
 * 書き換え処理は Studio のリネームおよび lim rename と共通の実装（@liminalia/editor の name-rename.ts と label-rename.ts）を使用する。
 */

const range = (line: number, start: number, end: number): Range => ({ start: { line, character: start }, end: { line, character: end } });
const SymbolKind = { File: 1, Function: 12, Key: 20 } as const;

/** カーソル位置にある識別子情報。range はエディタ上のテキスト範囲。 */
export type NameAt =
  | { kind: "label"; file: string; name: string; range: Range }
  | { kind: "file"; name: string; range: Range }
  | { kind: "macro"; name: string; range: Range }
  | { kind: "variable"; name: string; range: Range }
  | { kind: "cast"; name: string; range: Range }
  | { kind: "speaker"; name: string; range: Range }
  | { kind: "asset"; folder: string; name: string; range: Range };

const T = {
  nothing: { ja: "ここには名前を変えられるもの（シーン、ファイル、マクロ、変数、キャラクター、話者、素材）がありません", en: "There's nothing here to rename (a scene, file, macro, variable, character, speaker or asset)" },
  badVariable: { ja: (n: string) => `変数名は game.名前、system.名前、temp.名前 のどれかの形で指定します: ${n}`, en: (n: string) => `Give the variable as game.name, system.name or temp.name: ${n}` },
  variableTaken: { ja: (n: string) => `変数 ${n} はすでにあります`, en: (n: string) => `The variable ${n} already exists` },
  badName: { ja: (n: string) => `名前として使えません: ${n}`, en: (n: string) => `Not a usable name: ${n}` },
  castTaken: { ja: (n: string) => `キャラクター ${n} はすでにあります`, en: (n: string) => `The character ${n} already exists` },
  castMissing: { ja: (n: string) => `キャラクター ${n} は cast.json にありません`, en: (n: string) => `The character ${n} isn't in cast.json` },
  speakerTaken: { ja: (n: string) => `話者 ${n} はすでにあります`, en: (n: string) => `The speaker ${n} already exists` },
  macroTaken: { ja: (n: string) => `マクロ @${n} はすでにあります`, en: (n: string) => `The macro @${n} already exists` },
  macroTwice: { ja: (n: string) => `@define ${n} が二つ以上あります。先に一つにしてください`, en: (n: string) => `@define ${n} appears more than once. Keep only one first` },
  badFile: { ja: (n: string) => `シナリオの名前として使えません: ${n}`, en: (n: string) => `Not a usable script name: ${n}` },
  fileTaken: { ja: (n: string) => `${n}.lim はすでにあります`, en: (n: string) => `${n}.lim already exists` },
  badAsset: { ja: (n: string) => `素材の名前として使えません（同じ種類のフォルダの中のパスで、拡張子は変えません）: ${n}`, en: (n: string) => `Not a usable asset name (a path inside the same kind of folder, with the same extension): ${n}` },
  assetTaken: { ja: (n: string) => `${n} はすでにあります`, en: (n: string) => `${n} already exists` },
  assetMissing: { ja: (n: string) => `${n} がありません`, en: (n: string) => `${n} doesn't exist` },
  assetLeft: {
    ja: (n: number, list: string) => `書き換えられなかった参照が ${n} か所あります（式に渡す文字、データ、訳、テンプレート、プラグインの中など）。手で直してください: ${list}`,
    en: (n: number, list: string) => `${n} ${n === 1 ? "reference" : "references"} couldn't be rewritten (text passed to expressions, data, translations, templates, plugins and so on). Fix them by hand: ${list}`,
  },
  more: { ja: (n: number) => `ほか ${n} か所`, en: (n: number) => `and ${n} more` },
};

/** アセットのリネーム時に自動書き換えできなかった箇所（手動修正が必要な参照）の警告文を組み立てる。表記は lim rename asset の出力と揃え、最大 limit 件まで列挙する。 */
export function assetLeftMessage(left: readonly AssetUse[], lang: Lang, limit = 10): string {
  const places = left.slice(0, limit).map(assetUsePlace);
  if (left.length > limit) places.push(T.more[lang](left.length - limit));
  return T.assetLeft[lang](left.length, places.join(lang === "ja" ? "、" : ", "));
}

/** リネーム時にファイル名変更の URI 解決（言語サーバー側で生成）および書き換え対象となる設定・関連ファイル群。 */
export interface NameRenameFiles extends RenameFiles {
  /** cast.json。 */
  cast?: TextFile;
  /** シナリオ名 → .lim ファイルの URI を返す関数。 */
  scenarioUri?: (name: string) => string;
  /** アセットフォルダ名と相対パス → ファイル URI を返す関数。 */
  assetUri?: (folder: string, path: string) => string;
  /** 指定アセットが存在するかを判定する関数（アセットのリネーム先が未使用かを確認するために使用）。 */
  assetExists?: (folder: string, path: string) => boolean;
  /** Studio の変更履歴ディレクトリ（.liminalia/history/<シナリオ>）の URI 取得と存在確認。 */
  history?: { uri: (name: string) => string; has: (name: string) => boolean };
  /**
   * アセット名をテキスト検索する対象ファイル群（@liminalia/project の assetTextFiles）を返す関数。
   * アセットのリネーム時にカスタム CSS を自動書き換えし、手動修正が必要な残存箇所を検出するために使用する。
   * where は通知用の場所表示名（プロジェクト外は絶対パス）、rel はプロジェクトルートからの相対パス。
   */
  assetTexts?: () => readonly { source: AssetTextSource; where: string; rel: string; file: TextFile }[];
  /** アセットルートフォルダ（プロジェクトルートからの相対パス、CSS の url() 書き換えに使用）。 */
  assetsDir?: string;
}

// ---- カーソル位置のシンボル特定 ----

function lookup(project: LimProject, file: string): (name: string) => CommandSpec | undefined {
  return (name) => specOf(project, file, name);
}

/** プロジェクト全体の @define も含めてコマンド仕様を検索する関数を返す（character 型パラメータを持つ未 @use マクロも対象にするため）。 */
function projectSpecs(project: LimProject): (name: string) => CommandSpec | undefined {
  return (name) => project.registry.get(name) ?? project.findDefine(name)?.spec;
}

/** パラメータトークンの値の範囲と文字列を取得する（二重引用符 "…" で囲まれている場合は内側のみ）。 */
function valueOf(line: string, token: Token): { start: number; end: number; value: string } {
  const raw = line.slice(token.valueStart, token.end);
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) return { start: token.valueStart + 1, end: token.end - 1, value: raw.slice(1, -1) };
  return { start: token.valueStart, end: token.end, value: raw };
}

/** カーソル位置にあるシンボル情報を返す（対象外の位置なら null）。 */
export function nameAt(project: LimProject, file: string, pos: Position): NameAt | null {
  const lines = project.lines(file);
  const line = lines[pos.line] ?? "";
  const offset = pos.character;
  const within = (start: number, end: number) => offset >= start && offset <= end;

  // シーン（ラベル定義行のラベル名、またはジャンプ先指定のラベル部分）
  const label = labelAt(project, file, pos);
  if (label && within(label.range.start.character, label.range.end.character)) return { kind: "label", file: label.file, name: label.label, range: label.range };

  const block = project.blockAt(file, pos.line);
  // ジャンプ先指定のファイル名部分（@jump / @call / 選択肢 / target 型パラメータ）
  for (const site of targetSitesOf(lines, pos.line, lookup(project, file), block)) {
    if (!within(site.start, site.end)) continue;
    const t = parseTargetText(site.text);
    if (!t?.file || !project.input.files.has(t.file)) continue;
    const at = line.indexOf(t.file, site.start);
    if (at >= 0 && within(at, at + t.file.length)) return { kind: "file", name: t.file, range: range(pos.line, at, at + t.file.length) };
  }

  const head = /^([ \t]*)@define[ \t]+([a-z][a-z0-9-]*)\(/.exec(line);
  if (head) {
    const start = line.indexOf(head[2]!, head[1]!.length + 7);
    if (within(start, start + head[2]!.length)) return { kind: "macro", name: head[2]!, range: range(pos.line, start, start + head[2]!.length) };
  }
  const site = commandSiteAt(line, offset, block);
  if (site) {
    if (within(site.nameStart, site.nameEnd)) {
      if (project.findDefine(site.name)) return { kind: "macro", name: site.name, range: range(pos.line, site.nameStart, site.nameEnd) };
    } else if (!site.inline && (site.name === "with" || site.name === "use")) {
      const t = site.args[0];
      if (t && within(t.start, t.end)) {
        if (site.name === "with" && project.findDefine(t.text)) return { kind: "macro", name: t.text, range: range(pos.line, t.start, t.end) };
        if (site.name === "use" && project.input.files.has(t.text)) return { kind: "file", name: t.text, range: range(pos.line, t.start, t.end) };
      }
    }
  }

  // 変数（式内、@set、{= …}、variable 型パラメータ。実際にその行で変数参照として解釈される箇所のみ対象）
  const pattern = /(?<![\p{ID_Continue}_.])(?:game|system|temp)\.[\p{ID_Start}_][\p{ID_Continue}_]*/gu;
  for (const m of line.matchAll(pattern)) {
    if (!within(m.index!, m.index! + m[0].length)) continue;
    const script = project.script(file);
    if (script && variableUses(script, project.registry).some((u) => u.line === pos.line + 1 && u.path === m[0])) return { kind: "variable", name: m[0], range: range(pos.line, m.index!, m.index! + m[0].length) };
  }

  // キャラクター名とアセットパス（コマンドまたは選択肢のパラメータ値）
  const args = site && !within(site.at, site.nameEnd) ? { spec: lookup(project, file)(site.name), tokens: site.args } : block === "choice" ? { spec: CHOICE_OPTION, tokens: optionSite(line)?.args ?? [] } : null;
  const token = args?.spec ? tokenAt(args.tokens, offset) : null;
  if (args?.spec && token) {
    const spec = args.spec;
    const given = namedArgs(args.tokens, spec.positional);
    const param = [...given].find(([, v]) => v.token === token)?.[0];
    const type = param !== undefined ? spec.params[param]?.type : undefined;
    const v = valueOf(line, token);
    if (type?.kind === "cast" && within(v.start, v.end) && v.value in project.input.cast) return { kind: "cast", name: v.value, range: range(pos.line, v.start, v.end) };
    if (type?.kind === "asset" && within(v.start, v.end) && v.value !== "" && !v.value.startsWith("(")) {
      const folder = "folder" in spec.params ? (given.get("folder")?.value ?? type.folder) : type.folder;
      return { kind: "asset", folder, name: v.value, range: range(pos.line, v.start, v.end) };
    }
  }
  // 本文内のインライン画像 {img …}
  for (const m of line.matchAll(/\{img[ \t]+([^}\s]+)/g)) {
    const start = m.index! + m[0].length - m[1]!.length;
    if (within(start, start + m[1]!.length)) return { kind: "asset", folder: "images", name: m[1]!, range: range(pos.line, start, start + m[1]!.length) };
  }
  // 単一行のトークン解析だけではコマンドパラメータと判定できないアセット参照（@with 経由のマクロパラメータや @html ブロック内の <img src>）。
  // lim rename asset や Studio と共通の assetReferences で収集し、記録された列位置（パラメータまたはパスの先頭）からパス文字列の範囲を特定する
  const here = project.script(file);
  if (here) {
    for (const r of assetReferences(here, project.registry, projectMacros(project.scripts()))) {
      if (r.line !== pos.line + 1 || (r.form !== "with" && r.form !== "html-image")) continue;
      const at = line.indexOf(r.path, Math.max(0, r.column - 1));
      if (at >= 0 && within(at, at + r.path.length)) return { kind: "asset", folder: r.folder, name: r.path, range: range(pos.line, at, at + r.path.length) };
    }
  }

  // セリフ行の話者名
  const script = project.script(file);
  let speaker: NameAt | null = null;
  if (script) {
    walk(script.body, (s) => {
      if (speaker || s.kind !== "say" || s.line !== pos.line + 1) return;
      const lead = /^\s*/.exec(line)![0].length;
      if (line.startsWith(s.speaker, lead) && within(lead, lead + s.speaker.length)) speaker = { kind: "speaker", name: s.speaker, range: range(pos.line, lead, lead + s.speaker.length) };
    });
  }
  return speaker;
}

// ---- 参照検索 ----

function locations(project: LimProject, file: string, sites: readonly NameSite[]): Location[] {
  const uri = project.input.files.get(file)!.uri;
  return sites.map((s) => ({ uri, range: range(s.line - 1, s.start, s.end) }));
}

/** カーソル位置のシンボルの全参照箇所を返す（includeDeclaration が true の場合はラベル定義行・@define 行・ファイル先頭も含める）。 */
export function references(project: LimProject, file: string, pos: Position, includeDeclaration = true): Location[] {
  const at = nameAt(project, file, pos);
  if (!at) return [];
  const out: Location[] = [];
  const files = [...project.input.files.keys()].sort();
  const text = (f: string) => project.input.files.get(f)!.text;
  const targetFiles = { has: (f: string) => project.input.files.has(f), labels: (f: string) => project.labels(f) };
  switch (at.kind) {
    case "label":
    case "file": {
      if (includeDeclaration) {
        if (at.kind === "label") {
          const l = project.labels(at.file).find((x) => x.name === at.name);
          if (l) {
            const t = project.lines(at.file)[l.line - 1] ?? "";
            const c = t.indexOf(at.name, t.indexOf("#"));
            out.push({ uri: project.input.files.get(at.file)!.uri, range: range(l.line - 1, Math.max(0, c), Math.max(0, c) + at.name.length) });
          }
        } else out.push({ uri: project.input.files.get(at.name)!.uri, range: range(0, 0, 0) });
      }
      for (const f of files) {
        const lines = project.lines(f);
        const specs = lookup(project, f);
        lines.forEach((line, i) => {
          if (!line.includes(at.name)) return;
          for (const site of targetSitesOf(lines, i, specs, project.blockAt(f, i))) {
            const place = resolveTargetText(site.text, f, targetFiles);
            const t = parseTargetText(site.text);
            if (!place || !t) continue;
            if (at.kind === "label" && place.file === at.file && place.label === at.name) {
              const c = line.indexOf(`#${at.name}`, site.start);
              if (c >= 0) out.push({ uri: project.input.files.get(f)!.uri, range: range(i, c + 1, c + 1 + at.name.length) });
            } else if (at.kind === "file" && t.file === at.name) {
              const c = line.indexOf(at.name, site.start);
              if (c >= 0) out.push({ uri: project.input.files.get(f)!.uri, range: range(i, c, c + at.name.length) });
            }
          }
        });
        if (at.kind === "file") {
          const script = project.script(f);
          for (const s of script?.body ?? []) {
            if (s.kind !== "use" || s.file !== at.name) continue;
            const line = lines[s.line - 1] ?? "";
            const c = line.indexOf(at.name, line.indexOf("@use") + 4);
            if (c >= 0) out.push({ uri: project.input.files.get(f)!.uri, range: range(s.line - 1, c, c + at.name.length) });
          }
        }
      }
      return out;
    }
    case "macro":
      for (const f of files) {
        const sites = macroSites(text(f), project.script(f)!, at.name);
        const own = project.defines(f).find((d) => d.name === at.name);
        out.push(...locations(project, f, includeDeclaration || !own ? sites : sites.filter((s) => s.line !== own.line)));
      }
      return out;
    case "variable":
      for (const f of files) out.push(...locations(project, f, variableSites(text(f), project.script(f)!, project.registry, at.name)));
      return out;
    case "cast":
      for (const f of files) out.push(...locations(project, f, castSites(text(f), project.script(f)!, projectSpecs(project), at.name)));
      return out;
    case "speaker":
      for (const f of files) out.push(...locations(project, f, speakerSites(text(f), project.script(f)!, at.name)));
      return out;
    case "asset":
      for (const f of files) out.push(...locations(project, f, assetSites(text(f), project.script(f)!, project.registry, at.folder, at.name)));
      return out;
  }
}

// ---- ワークスペースシンボル検索 ----

/** プロジェクト内の全シナリオから、名前に query を含むシーン（ラベル）と @define を返す（大文字・小文字を区別しない）。 */
export function workspaceSymbols(project: LimProject, query: string): SymbolInformation[] {
  const q = query.toLowerCase();
  const out: SymbolInformation[] = [];
  for (const f of [...project.input.files.keys()].sort()) {
    const uri = project.input.files.get(f)!.uri;
    const lines = project.lines(f);
    for (const l of project.labels(f)) {
      if (q && !l.name.toLowerCase().includes(q) && !`${f}#${l.name}`.toLowerCase().includes(q)) continue;
      const t = lines[l.line - 1] ?? "";
      const c = Math.max(0, t.indexOf(l.name, t.indexOf("#")));
      out.push({ name: `# ${l.name}`, kind: SymbolKind.Key, location: { uri, range: range(l.line - 1, c, c + l.name.length) }, containerName: f });
    }
    for (const d of project.defines(f)) {
      if (q && !d.name.toLowerCase().includes(q)) continue;
      const t = lines[d.line - 1] ?? "";
      const c = Math.max(0, t.indexOf(d.name));
      out.push({ name: `@${d.name}`, kind: SymbolKind.Function, location: { uri, range: range(d.line - 1, c, c + d.name.length) }, containerName: f });
    }
  }
  return out;
}

// ---- リネーム ----

/** リネーム実行前の事前検証を行い、対象範囲と現在のシンボル名を返す。 */
export function prepareRename(project: LimProject, file: string, pos: Position): { range: Range; placeholder: string } | null {
  const at = nameAt(project, file, pos);
  return at ? { range: at.range, placeholder: at.name } : null;
}

function readJson<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

const json = (value: unknown, indent: string | number = 2) => `${JSON.stringify(value, null, indent)}\n`;

function whole(text: string, newText: string): TextEdit {
  const lines = text.split("\n");
  return { range: { start: { line: 0, character: 0 }, end: { line: lines.length - 1, character: lines.at(-1)!.length } }, newText };
}

/** WorkspaceEdit の組み立てヘルパー。シナリオは変更行のみを差分置換し、設定・JSON ファイルは全体を書き換える。 */
class EditBuilder {
  changes: Record<string, TextEdit[]> = {};
  renames: { oldUri: string; newUri: string }[] = [];
  /** 書き換えを適用した後のファイル内容キャッシュ（URI → 更新後テキスト）。 */
  after = new Map<string, string>();

  script(uri: string, before: string, r: ScriptRewrite): void {
    if (r.changed.length === 0) return;
    const old = before.split("\n");
    const next = r.text.split("\n");
    this.changes[uri] = [...(this.changes[uri] ?? []), ...r.changed.map((n) => ({ range: range(n - 1, 0, (old[n - 1] ?? "").length), newText: next[n - 1] ?? "" }))];
    this.after.set(uri, r.text);
  }

  put(f: TextFile | undefined, next: string | null): void {
    if (f && next !== null && next !== f.text) {
      this.changes[f.uri] = [whole(f.text, next)];
      this.after.set(f.uri, next);
    }
  }

  /** ファイルの編集適用後テキストを返す（未編集の場合は元のテキスト）。 */
  textOf(f: TextFile): string {
    return this.after.get(f.uri) ?? f.text;
  }

  /** JSON ファイルをパースし、mutate が新しい値を返した場合のみ書き換える（パース失敗時は変更しない）。 */
  json<T>(f: TextFile | undefined, mutate: (value: T) => T | null): void {
    if (!f) return;
    const raw = readJson<T>(f.text);
    if (raw === null) return;
    const next = mutate(raw);
    if (next !== null) this.put(f, `${JSON.stringify(next, null, jsonIndent(f.text))}${f.text.endsWith("\n") ? "\n" : ""}`);
  }

  edit(): WorkspaceEdit {
    if (this.renames.length === 0) return { changes: this.changes };
    // ファイル自体のリネームが含まれる場合は documentChanges を使う（リネーム前の URI に対するテキスト編集を先に並べ、ファイル名変更を後に配置する）
    return {
      documentChanges: [
        ...Object.entries(this.changes).map(([uri, edits]) => ({ textDocument: { uri, version: null }, edits })),
        ...this.renames.map((r) => ({ kind: "rename" as const, oldUri: r.oldUri, newUri: r.newUri, options: { ignoreIfExists: true } })),
      ],
    };
  }
}

/** 全シナリオを書き換え、本文が変わった行に紐づく翻訳キーと voice-lock.json のキーを追従更新する（rewrite は翻訳文自体の書き換え関数）。 */
function rewriteScripts(project: LimProject, b: EditBuilder, files: NameRenameFiles, change: (text: string, script: Script, name: string) => ScriptRewrite, rewrite: ((text: string) => string) | null): MovedLine[] {
  const scripts = project.scripts();
  const after = new Map(scripts);
  const moved: MovedLine[] = [];
  for (const [name, script] of scripts) {
    const source = project.input.files.get(name)!;
    const r = change(source.text, script, name);
    if (r.changed.length === 0) continue;
    b.script(source.uri, source.text, r);
    after.set(name, parse(r.text, name, { speakers: project.input.speakers }));
    const old = source.text.split("\n");
    const next = r.text.split("\n");
    moved.push(...r.changed.map((line) => ({ file: name, line, before: old[line - 1] ?? "", after: next[line - 1] ?? "" })));
  }
  if (rewrite) {
    const moves = translationMoves(scripts, after);
    for (const f of files.translations ?? []) b.json<TranslationFile>(f, (t) => moveTranslationEntries(t, moves, rewrite));
    b.json<VoiceLock>(files.voiceLock, (lock) => moveVoiceLock(lock, voiceLockMoves(scripts, after)));
  }
  // 書き換えた行に紐づくレビューコメントスレッドの追従更新
  const reviews = (files.reviews ?? []).flatMap((f) => {
    const raw = readJson<ReviewThread>(f.text);
    return raw && typeof raw.id === "string" && typeof raw.file === "string" && typeof raw.line === "number" && typeof raw.text === "string" ? [{ f, raw }] : [];
  });
  for (const next of moveReviewThreads(reviews.map((r) => r.raw), moved)) b.put(reviews.find((r) => r.raw.id === next.id)!.f, json(next));
  return moved;
}

/** プラグインがスキーマを宣言したプロジェクトデータ内のシンボル参照を書き換える。 */
function renameData(b: EditBuilder, files: NameRenameFiles, change: Parameters<typeof renameInData>[2]): void {
  for (const { decl, file: f } of files.data ?? []) {
    const raw = readJson<unknown>(f.text);
    if (raw === null) continue;
    const r = renameInData(decl, raw, change);
    if (r.count > 0) b.put(f, `${JSON.stringify(r.value, null, jsonIndent(f.text))}${f.text.endsWith("\n") ? "\n" : ""}`);
  }
}

/**
 * カーソル位置のシンボルを to にリネームする WorkspaceEdit を生成する（Studio のリネームおよび lim rename と同じ書き換え規則。シーンは renameLabelEdit に委譲）。
 * シナリオは変更行のみを置換し、liminalia.json・cast.json・翻訳・voice-lock.json・レビュー・Studio 用メタデータ・プロジェクトデータはファイル全体を書き換え、
 * シナリオファイル名やアセットのリネーム時は実ファイル名も変更する。アセットはカスタム CSS も書き換え、自動更新できなかった箇所を left に返す。
 */
export function renameEdit(project: LimProject, file: string, pos: Position, to: string, lang: Lang, files: NameRenameFiles = {}): { edit: WorkspaceEdit; left?: AssetUse[] } | { error: string } {
  const at = nameAt(project, file, pos);
  if (!at) return { error: T.nothing[lang] };
  if (at.kind === "label") return renameLabelEdit(project, file, pos, to, lang, files);
  const b = new EditBuilder();
  if (to === at.name) return { edit: b.edit() };
  const from = at.name;
  const config = <T extends Record<string, unknown>>(mutate: (raw: T) => boolean) => b.json<T>(files.config, (raw) => (mutate(raw) ? raw : null));
  const studioState = (mutate: (st: StudioState) => StudioState | null) => b.json<StudioState>(files.studioState, mutate);
  switch (at.kind) {
    case "variable": {
      if (!isVariablePath(to)) return { error: T.badVariable[lang](to) };
      const used = new Set([...project.scripts().values()].flatMap((s) => variableUses(s, project.registry).map((u) => u.path)));
      const initial = project.input.config?.variables;
      if (used.has(to) || (initial && typeof initial === "object" && to in initial)) return { error: T.variableTaken[lang](to) };
      rewriteScripts(project, b, files, (text, script) => rewriteVariableInScript(text, script, project.registry, from, to), (t) => renameVariableInLine(t, from, to));
      config((raw) => rewriteConfigVariable(raw, from, to));
      studioState((st) => renameStateVariable(st, from, to));
      renameData(b, files, { kind: "variable", from, to });
      return { edit: b.edit() };
    }
    case "cast": {
      if (castNameProblem(to)) return { error: T.badName[lang](to) };
      if (to in project.input.cast) return { error: T.castTaken[lang](to) };
      if (!(from in project.input.cast)) return { error: T.castMissing[lang](from) };
      rewriteScripts(project, b, files, (text, script) => rewriteCastInScript(text, script, projectSpecs(project), from, to), (t) => t);
      b.json<{ speakers?: string[]; cast?: Cast }>(files.cast, (raw) => {
        const file = { speakers: [...(raw.speakers ?? [])] };
        const cast = structuredClone(raw.cast ?? {});
        renameInCast(cast, file, "cast", from, to);
        return { ...raw, cast };
      });
      studioState((st) => renameStateCast(st, from, to));
      config((raw) => rewriteConfigCast(raw, from, to));
      renameData(b, files, { kind: "cast", from, to });
      return { edit: b.edit() };
    }
    case "speaker": {
      if (castNameProblem(to)) return { error: T.badName[lang](to) };
      if (project.input.speakers.includes(to)) return { error: T.speakerTaken[lang](to) };
      const scripts = project.scripts();
      const after = new Map(scripts);
      rewriteScripts(
        project,
        b,
        files,
        (text, script, name) => {
          const r = rewriteSpeakerInScript(text, script, from, to);
          if (r.changed.length > 0) after.set(name, parse(r.text, name, { speakers: project.input.speakers.map((s) => (s === from ? to : s)) }));
          return r;
        },
        null,
      );
      b.json<{ speakers?: string[]; cast?: Cast }>(files.cast, (raw) => {
        const file = { speakers: [...(raw.speakers ?? [])] };
        const cast = structuredClone(raw.cast ?? {});
        renameInCast(cast, file, "speaker", from, to);
        return { ...raw, speakers: file.speakers, cast };
      });
      for (const f of files.translations ?? []) b.json<TranslationFile>(f, (t) => renameTranslationSpeaker(t, from, to));
      // セリフのキーは話者名と原文テキストから生成されるため、voice-lock.json の番号を新キーへ移し替えた上で話者名フィールドも更新する
      b.json<VoiceLock>(files.voiceLock, (lock) => renameVoiceLockSpeaker(moveVoiceLock(lock, voiceLockMoves(scripts, after)) ?? lock, from, to));
      return { edit: b.edit() };
    }
    case "macro": {
      const problem = macroNameProblem(to, project.registry);
      if (problem) return { error: lang === "en" ? englishMacroProblem(to, project.registry) : problem };
      const defines = [...project.input.files.keys()].flatMap((f) => project.defines(f).filter((d) => d.name === from));
      if (defines.length > 1) return { error: T.macroTwice[lang](from) };
      if (project.findDefine(to)) return { error: T.macroTaken[lang](to) };
      const esc = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      rewriteScripts(project, b, files, (text, script) => rewriteMacroInScript(text, script, from, to), (t) => t.replace(new RegExp(`\\{@${esc}(?=[\\s}])`, "g"), `{@${to}`));
      config((raw) => rewriteConfigMacro(raw, from, to));
      return { edit: b.edit() };
    }
    case "file": {
      const name = to.replace(/\\/g, "/").replace(/\.lim$/, "");
      if (name === "" || name.split("/").some((p) => p === "" || p === "." || p === ".." || p.startsWith(".")) || /[\0:*?"<>|]/.test(name)) return { error: T.badFile[lang](to) };
      if (project.input.files.has(name)) return { error: T.fileTaken[lang](name) };
      const specs = projectSpecs(project);
      rewriteScripts(project, b, files, (text, script) => rewriteFileInScript(text, script, specs, from, name), null);
      const variables = targetVariables(project.scripts().values());
      config((raw) => rewriteConfigFile(raw, from, name, variables).length > 0);
      for (const f of files.translations ?? []) b.json<TranslationFile>(f, (t) => renameTranslationFileKeys(t, from, name));
      b.json<VoiceLock>(files.voiceLock, (lock) => renameVoiceLockFileKeys(lock, from, name));
      for (const f of files.reviews ?? []) b.json<ReviewThread>(f, (t) => (t.file === from ? { ...t, file: name } : null));
      studioState((st) => renameStateFile(st, from, name));
      renameData(b, files, { kind: "file", from, to: name });
      if (files.scenarioUri) b.renames.push({ oldUri: files.scenarioUri(from), newUri: files.scenarioUri(name) });
      if (files.history?.has(from) && !files.history.has(name)) b.renames.push({ oldUri: files.history.uri(from), newUri: files.history.uri(name) });
      if (files.baselines) {
        for (const l of project.labels(from)) {
          for (const [a, c] of baselineRenames(files.baselines.names, { file: from, from: l.name, to: l.name, toFile: name })) {
            b.renames.push({ oldUri: `${files.baselines.folder}/${encodeURIComponent(a)}`, newUri: `${files.baselines.folder}/${encodeURIComponent(c)}` });
          }
        }
      }
      return { edit: b.edit() };
    }
    case "asset":
      return renameAssetEdit(project, at.folder, at.name, to, lang, files);
  }
}

/**
 * アセット folder/from を to（同一アセット種別フォルダ内の相対パス、先頭の folder/ は省略可）にリネームする WorkspaceEdit を生成する（lim rename asset および Studio と共通）。
 * left には自動書き換えできなかった残存参照（手動修正が必要な箇所）を返す。
 */
export function renameAssetEdit(project: LimProject, folder: string, from: string, to: string, lang: Lang, files: NameRenameFiles = {}): { edit: WorkspaceEdit; left: AssetUse[] } | { error: string } {
  const b = new EditBuilder();
  const config = <T extends Record<string, unknown>>(mutate: (raw: T) => boolean) => b.json<T>(files.config, (raw) => (mutate(raw) ? raw : null));
  const studioState = (mutate: (st: StudioState) => StudioState | null) => b.json<StudioState>(files.studioState, mutate);
  const next = to.startsWith(`${folder}/`) ? to.slice(folder.length + 1) : to;
  if (next === from) return { edit: b.edit(), left: [] };
  const ext = (p: string) => /\.[^./]*$/.exec(p)?.[0]?.toLowerCase() ?? "";
  if (next === "" || next.split("/").some((p) => p === "" || p === "." || p === ".." || p.startsWith(".")) || /[\\\0:*?"<>|]/.test(next) || ext(next) !== ext(from)) return { error: T.badAsset[lang](to) };
  if (files.assetExists && !files.assetExists(folder, from)) return { error: T.assetMissing[lang](`${folder}/${from}`) };
  if (files.assetExists?.(folder, next)) return { error: T.assetTaken[lang](`${folder}/${next}`) };
  const moves = new Map([[from, next]]);
  // シナリオ内ではマクロ（@define）のアセット型パラメータも対象とし、翻訳文内のインラインコマンドおよび {img …} も書き換える（lim rename asset と共通）
  const macros = projectMacros(project.scripts());
  const scriptLeft: { file: string; line: number }[] = [];
  const scenarios = new Map([...project.scripts()].map(([file, script]) => [file, { file, text: project.input.files.get(file)!.text, script }]));
  rewriteScripts(
    project,
    b,
    files,
    (text, script, name) => {
      const r = rewriteAssetInScript(text, script, project.registry, folder, moves, macros);
      for (const line of r.left) scriptLeft.push({ file: name, line });
      if (r.changed.length > 0) scenarios.set(name, { file: name, text: r.text, script: parse(r.text, name, { speakers: project.input.speakers }) });
      return r;
    },
    (t) => rewriteInlineAssets(t, project.registry, folder, moves, macros) ?? t,
  );
  if (folder === "characters") {
    b.json<{ cast?: Cast }>(files.cast, (raw) => {
      const cast = structuredClone(raw.cast ?? {});
      return moveCastImages(cast, moves) ? { ...raw, cast } : null;
    });
    studioState((st) => renameStateAssets(st, moves));
  }
  config((raw) => rewriteConfigAssets(raw, folder, moves).length > 0);
  renameData(b, files, { kind: "asset", folder, from, to: next });
  // プロジェクトのカスタム CSS（ui.css と同ディレクトリ配下の CSS）内の url() と @import を書き換える
  const kindDir = `${files.assetsDir ?? "assets"}/${folder}`;
  const assetTexts = files.assetTexts?.() ?? [];
  for (const t of assetTexts) if (isRenamedCss(t.source, t.rel)) b.put(t.file, renameCssAssets(t.file.text, t.rel, kindDir, moves));
  // 自動書き換え後に残った手動修正箇所を更新後テキストから検出する
  const left = assetRenameLeft(
    {
      scenarios: [...scenarios.values()],
      scriptLeft,
      config: (files.config && readJson<Record<string, unknown>>(b.textOf(files.config))) || {},
      texts: assetTexts.map((t) => ({ where: t.where, text: b.textOf(t.file), source: t.source })),
    },
    project.registry,
    folder,
    moves,
  );
  if (files.assetUri) b.renames.push({ oldUri: files.assetUri(folder, from), newUri: files.assetUri(folder, next) });
  return { edit: b.edit(), left };
}

/** マクロ名が不正または衝突している場合の英語エラーメッセージを返す。 */
function englishMacroProblem(name: string, commands: { has(name: string): boolean }): string {
  if (!/^[a-z][a-z0-9-]*$/.test(name)) return `Macro names can use only lowercase letters, digits and - (starting with a lowercase letter): ${name}`;
  if (commands.has(name)) return `@${name} has the same name as a built-in or plugin command`;
  return `@${name} is a keyword of the script syntax, so it can't be a macro name`;
}
