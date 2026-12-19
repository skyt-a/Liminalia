/**
 * ブラウザプレイグラウンド（src/pages/try.astro、src/pages/en/try.astro）のエディタ・構文チェック・プレイヤー連携処理。
 * scripts/prepare-try.mjs が esbuild で public/try/editor.js にバンドルし、ページから読み込む。
 *
 * - エディタは Studio と同じ CodeMirror 6 と .lim 用シンタックスハイライト（packages/studio/src/client/editor/language.ts）を使用する。
 * - 構文チェックは @liminalia/lang をブラウザ上で直接実行する。キャラクターとアセット定義はデフォルトテンプレート（templates/default）の内容（try:kit）を参照する。
 * - プレイヤーはビルド済みの public/try/play/ を iframe で読み込み、window.__limTry.source 経由でシナリオを渡す（try/bridge.js）。
 * - 共有リンクはシナリオ文字列を deflate-raw で圧縮して URL フラグメント（#lim=...）に格納する（サーバー送信なし）。
 * - 「プロジェクトとして保存」はテンプレート一式（public/try/kit/、scripts/prepare-try.mjs が生成）に編集中のシナリオを scenario/start.lim として追加した ZIP を生成する。
 * - 英語版（/en/try/、<html lang="en">）では UI 文言と診断メッセージを英語化し、初期サンプルにはページ埋め込みの #try-sample（try/sample.en.lim）を使用する。
 *   localStorage の下書きは言語別に分離し、プレイヤーにも ?lang= パラメータでページの言語を渡す。
 */
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { linter, type Diagnostic as CmDiagnostic } from "@codemirror/lint";
import { ChangeSet, EditorSelection, EditorState, Prec, RangeSet, StateEffect, StateField, type ChangeDesc, type Text } from "@codemirror/state";
import { Decoration, drawSelection, EditorView, GutterMarker, gutterLineClass, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, type DecorationSet } from "@codemirror/view";
import { appearanceKey, applyFix, applyLinesFix, checkProject, migrateSource, CORE_COMMANDS, createRegistry, englishDiagnostic, missingAssets, parse, type Diagnostic, type DiagnosticFix } from "@liminalia/lang";
import { currentValues, formatValue, rewriteCommandLine } from "@liminalia/editor/rewrite";
import { combinePlugins } from "@liminalia/plugin-host";
import std from "@liminalia/std/commands";
import { limHighlight, limLanguage } from "../../packages/studio/src/client/editor/language.ts";
import { KIT } from "try:kit";
import BUNDLED_SAMPLE from "./sample.lim";
import { zipEntries, type ZipEntry } from "./zip.ts";

/** 現在のページが英語版（/en/try/）かどうか。 */
const EN = document.documentElement.lang === "en";
/** エディタ周辺の UI 文言（日本語は Studio と同一）。 */
const T = EN
  ? {
      severity: { error: "Error", warning: "Warning", info: "Note" } as Record<string, string>,
      hint: (h: string) => `How to fix: ${h}`,
      deleteLine: "→ Delete this line",
      replaceWith: (w: string) => `→ Change to ${w}`,
      ok: "No problems",
      errors: (n: number) => `${n} ${n === 1 ? "error" : "errors"}`,
      warnings: (n: number) => `${n} ${n === 1 ? "warning" : "warnings"}`,
      line: (n: number) => `Line ${n}`,
      reset: "Reset to the sample. Undo brings back what you were writing",
      copied: "Copied the share link",
      copyFailed: "Couldn't copy. Copy the link below",
      badShare: "Couldn't load the contents of the share link",
      editor: "Scenario",
      saved: "Saved the project. Unzip it and open the folder with Open Project in Studio, or run lim dev on it",
      saveFailed: "Couldn't save the project",
    }
  : {
      severity: { error: "エラー", warning: "警告", info: "情報" } as Record<string, string>,
      hint: (h: string) => `修正案: ${h}`,
      deleteLine: "→ この行を削除",
      replaceWith: (w: string) => `→ ${w} に直す`,
      ok: "問題なし",
      errors: (n: number) => `エラー ${n} 件`,
      warnings: (n: number) => `警告 ${n} 件`,
      line: (n: number) => `${n} 行目`,
      reset: "見本に戻しました。元に戻す操作で、書いていた内容に戻せます",
      copied: "共有リンクをコピーしました",
      copyFailed: "コピーできませんでした。下のリンクをコピーしてください",
      badShare: "共有リンクの内容を読み込めませんでした",
      editor: "シナリオ",
      saved: "プロジェクトを保存しました。展開したフォルダを Studio の「プロジェクトを開く」か lim dev で開けます",
      saveFailed: "プロジェクトを保存できませんでした",
    };
/** 診断メッセージとヒント文（英語版ページでは英語に変換する）。 */
const words = (d: Diagnostic): { message: string; hint?: string } => (EN ? englishDiagnostic(d) : { message: d.message, ...(d.hint ? { hint: d.hint } : {}) });

/** 初期サンプルシナリオ。ページ内の #try-sample（JSON 文字列）があればそれを使い、無ければ try/sample.lim にフォールバックする。 */
const SAMPLE: string = (() => {
  const given = document.getElementById("try-sample")?.textContent;
  try {
    return given ? (JSON.parse(given) as string) : BUNDLED_SAMPLE;
  } catch {
    return BUNDLED_SAMPLE;
  }
})();

/** プレイヤーが読み込むエントリシナリオ名（テンプレートプロジェクトの entry）。 */
const FILE = "start";
const PLAYER = new URL("/try/play/index.html", location.href);
const DRAFT_KEY = EN ? "liminalia-try-draft-en" : "liminalia-try-draft";
/** 共有リンクから展開するデータの最大サイズ（UTF-8 バイト数）。 */
const MAX_BYTES = 256 * 1024;

declare global {
  interface Window {
    __limTry?: { source(name: string): string | null };
  }
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const editorBox = $<HTMLDivElement>("try-editor");
const summary = $<HTMLParagraphElement>("try-summary");
const list = $<HTMLUListElement>("try-diags");
const frame = $<HTMLIFrameElement>("try-player");
const restartButton = $<HTMLButtonElement>("try-restart");
const shareButton = $<HTMLButtonElement>("try-share");
const downloadButton = $<HTMLButtonElement>("try-download");
const resetButton = $<HTMLButtonElement>("try-reset");
const note = $<HTMLParagraphElement>("try-note");
const shareField = $<HTMLInputElement>("try-share-url");

// ---- 構文チェック ----

const registry = createRegistry(CORE_COMMANDS, combinePlugins([std]).specs);
const castNames = new Set(Object.keys(KIT.cast));
const assetKeys = new Set(Object.entries(KIT.assets).flatMap(([folder, files]) => files.map((f) => `${folder}/${f}`)));
const SEVERITY_ORDER: Record<string, number> = { error: 0, warning: 1, info: 2 };

interface RichDiagnostic {
  diagnostic: Diagnostic;
  message: string;
  hint?: string;
  fixes: DiagnosticFix[];
}

/** 行がコマンド行ならコマンド名を返す（無ければ null）。 */
const commandNameOf = (line: string): string | null => /^\s*@([a-z][a-z0-9-]*)(?:\s|$)/.exec(line)?.[1] ?? null;

/** 指定行より前の時点でステージ上に登場しているキャラクター一覧を返す（直近に登場した順）。 */
function stageCastBefore(lines: readonly string[], beforeLine: number): string[] {
  const onStage: string[] = [];
  const upto = Math.min(lines.length, Math.max(0, beforeLine - 1));
  for (let i = 0; i < upto; i++) {
    const cmdName = commandNameOf(lines[i]!);
    if (!cmdName) continue;
    if (cmdName === "scene-change") {
      onStage.length = 0;
      continue;
    }
    const spec = registry.get(cmdName);
    if (!spec || (cmdName !== "chara" && cmdName !== "chara-hide")) continue;
    const who = currentValues(lines[i]!.trim().replace(/^@/, ""), spec).get("who")?.text;
    if (!who || !castNames.has(who)) continue;
    const idx = onStage.indexOf(who);
    if (idx >= 0) onStage.splice(idx, 1);
    if (cmdName === "chara") onStage.push(who);
  }
  return onStage.reverse();
}

/** missing-param などの診断結果に対し、サンプルプロジェクト（KIT）内のキャラクターやアセットを使ったクイックフィックス候補を補完する。 */
function enrichDiagnostic(lines: readonly string[], d: Diagnostic): RichDiagnostic {
  const base = words(d);
  const fixes: DiagnosticFix[] = d.fix ? [d.fix] : [];
  let hint = base.hint;
  if (d.code === "missing-param" && d.line >= 1 && d.line <= lines.length) {
    const lineText = lines[d.line - 1]!;
    const cmdName = commandNameOf(lineText);
    const spec = cmdName ? registry.get(cmdName) : undefined;
    if (cmdName && spec) {
      const values = currentValues(lineText.trim().replace(/^@/, ""), spec);
      const order = [...spec.positional, ...Object.keys(spec.params).filter((n) => !spec.positional.includes(n))];
      const missing = order.find((n) => spec.params[n]?.required && !(values.get(n)?.text ?? ""));
      if (missing) {
        const paramSpec = spec.params[missing]!;
        const t = paramSpec.type;
        let candidates: string[] = [];
        if (t.kind === "cast") {
          const staged = cmdName === "chara-hide" ? stageCastBefore(lines, d.line) : [];
          candidates = [...staged, ...Object.keys(KIT.cast).filter((c) => !staged.includes(c))];
        } else if (t.kind === "variant") {
          const who = values.get("who")?.text || Object.keys(KIT.cast)[0] || "";
          const entry = KIT.cast[who];
          if (entry) candidates = Object.keys(entry.appearances[appearanceKey(entry)]?.variants ?? {});
        } else if (t.kind === "asset") {
          const folder = values.get("folder")?.text || t.folder;
          candidates = [...(KIT.assets[folder] ?? [])];
        } else if (t.kind === "target") {
          candidates = lines.flatMap((l) => {
            const m = /^\s*#\s*([A-Za-z0-9_-]+)/.exec(l);
            return m ? [`#${m[1]!}`] : [];
          });
        } else if (t.kind === "duration") {
          candidates = [paramSpec.default ?? "500ms"];
        } else if (t.kind === "number" || t.kind === "int") {
          candidates = [paramSpec.default ?? "1"];
        } else if (t.kind === "enum") {
          candidates = [...t.values];
        }
        const built = candidates
          .slice(0, 3)
          .map((cand) => {
            const formatted = formatValue(t, cand);
            if (!formatted) return null;
            const next = rewriteCommandLine(lineText, spec, { [missing]: formatted });
            return next !== lineText ? ({ kind: "replace", target: lineText, with: next } satisfies DiagnosticFix) : null;
          })
          .filter((f): f is DiagnosticFix => f !== null);
        if (built.length > 0) {
          fixes.splice(0, fixes.length, ...built);
          const sampleCmd = built[0]!.with.trim();
          hint = EN ? `Add ${missing}: ${sampleCmd}` : `${missing} を追加します: ${sampleCmd}`;
        }
      }
    }
  }
  return { diagnostic: d, message: base.message, ...(hint ? { hint } : {}), fixes };
}

/** lim check と同等の構文チェックのうち、単一シナリオファイルで検証可能な項目（構文、コマンド・パラメータ、ジャンプ先、キャラクター、アセット参照）を実行する。 */
function diagnose(text: string): Diagnostic[] {
  const script = parse(text, FILE, { speakers: KIT.speakers });
  const scripts = new Map([[FILE, script]]);
  const found = [
    ...checkProject(scripts, { registry, cast: castNames, castEntries: KIT.cast, speakers: KIT.speakers }),
    // キャラクター定義（cast.json）はテンプレート固定のため除外し、シナリオ内のアセット参照のみ検証する
    ...missingAssets({ scripts, registry, cast: {}, castFile: "cast.json", exists: (folder, path) => assetKeys.has(`${folder}/${path}`), files: (folder) => KIT.assets[folder] }),
  ];
  return found.filter((d) => d.file === FILE).sort((a, b) => a.line - b.line || (SEVERITY_ORDER[a.severity] ?? 3) - (SEVERITY_ORDER[b.severity] ?? 3));
}

/** 診断結果を CodeMirror の文字範囲に変換する（Studio の editor/lint.tsx と共通。column 指定があればそのトークン末尾まで、無ければ行全体）。 */
function toCm(doc: Text, rich: RichDiagnostic): CmDiagnostic {
  const d = rich.diagnostic;
  const line = doc.line(Math.min(Math.max(d.line, 1), doc.lines));
  let from = line.from;
  let to = line.to;
  if (d.column !== undefined) {
    from = Math.min(line.from + d.column - 1, line.to);
    const word = /^\S+/.exec(line.text.slice(from - line.from))?.[0].length ?? 0;
    to = Math.min(from + Math.max(word, 1), line.to);
  }
  if (from === to && to < line.to) to++;
  const actions = rich.fixes.map((fix) => ({
    name: fixLabel(fix),
    apply: (view: EditorView, at: number) => {
      applyFixAt(view, view.state.doc.lineAt(at).number, fix, d.column);
    },
  }));
  return {
    from,
    to,
    severity: d.severity,
    message: rich.message,
    ...(actions.length > 0 ? { actions } : {}),
    renderMessage: () => {
      const el = document.createElement("div");
      el.textContent = rich.message;
      if (rich.hint) {
        const hint = document.createElement("div");
        hint.className = "try-tip-hint";
        hint.textContent = T.hint(rich.hint);
        el.append(hint);
      }
      return el;
    },
  };
}

/** クイックフィックスボタンの表示ラベル（「→ ◯◯ に直す」。複数行置換の場合は置換後の文字列）。 */
function fixLabel(fix: DiagnosticFix): string {
  return fix.kind === "delete-line" ? T.deleteLine : T.replaceWith(fix.with.trim());
}

/** 指定行にクイックフィックスを適用する（Undo 可能）。編集により対象箇所が一致しなくなっている場合は何もしない。 */
function applyFixAt(view: EditorView, lineNumber: number, fix: DiagnosticFix, column: number | undefined): boolean {
  const doc = view.state.doc;
  if (lineNumber < 1 || lineNumber > doc.lines) return false;
  const row = doc.line(lineNumber);
  // 複数行を置換するクイックフィックス（Studio の editor/lint.tsx と同じ適用ロジック）
  if (fix.kind === "replace-lines") {
    const rows: string[] = [];
    for (let n = row.number; n <= Math.min(doc.lines, row.number + fix.lines.length - 1); n++) rows.push(doc.line(n).text);
    const m = applyLinesFix(rows, 0, fix);
    if (!m) return false;
    view.dispatch({ changes: { from: row.from, to: doc.line(row.number + m.count - 1).to, insert: m.text } });
    return true;
  }
  const r = applyFix(row.text, fix, column);
  if (!r) return false;
  if (!r.remove) {
    view.dispatch({ changes: { from: row.from + r.at, to: row.from + r.at + r.length, insert: fix.kind === "replace" ? fix.with : "" } });
    return true;
  }
  const last = row.number === doc.lines;
  view.dispatch({ changes: { from: last && row.number > 1 ? row.from - 1 : row.from, to: last ? row.to : row.to + 1 } });
  return true;
}

/** エディタ下部の診断リストを描画する。項目クリックで該当行へジャンプする。 */
function renderList(items: RichDiagnostic[]): void {
  const count = (s: string) => items.filter((r) => r.diagnostic.severity === s).length;
  const errors = count("error");
  const warnings = count("warning");
  // サマリーバッジにはエラー・警告件数のみ簡潔に表示し（info のみなら問題なし扱い）、詳細は下部リストに出す
  summary.textContent = errors + warnings === 0 ? T.ok : [errors > 0 ? T.errors(errors) : "", warnings > 0 ? T.warnings(warnings) : ""].filter(Boolean).join(EN ? ", " : "、");
  summary.dataset.state = errors > 0 ? "error" : warnings > 0 ? "warning" : "ok";
  list.replaceChildren(
    ...items.map((rich) => {
      const d = rich.diagnostic;
      const li = document.createElement("li");
      li.className = "try-diag";
      li.dataset.severity = d.severity;
      const go = document.createElement("button");
      go.type = "button";
      go.className = "try-diag-go";
      const where = document.createElement("span");
      where.className = "try-diag-line";
      where.textContent = T.line(d.line);
      const severity = document.createElement("span");
      severity.className = "try-diag-severity";
      // lim check と同じ書式（例: error [unknown-command]）
      severity.textContent = `${d.severity} [${d.code}]`;
      severity.title = T.severity[d.severity] ?? d.severity;
      const message = document.createElement("span");
      message.className = "try-diag-message";
      message.textContent = rich.message;
      go.append(where, severity, message);
      if (rich.hint) {
        const hint = document.createElement("span");
        hint.className = "try-diag-hint";
        hint.textContent = T.hint(rich.hint);
        go.append(hint);
      }
      go.addEventListener("click", () => moveTo(d.line, d.column));
      li.append(go);
      for (const fix of rich.fixes) {
        const apply = document.createElement("button");
        apply.type = "button";
        apply.className = "try-diag-fix";
        apply.textContent = fixLabel(fix);
        apply.addEventListener("click", () => {
          if (applyFixAt(view, d.line, fix, d.column)) view.focus();
        });
        li.append(apply);
      }
      return li;
    }),
  );
}

/** 指定した行・列にカーソルを移動し、エディタ中央付近にスクロールする。 */
function moveTo(lineNumber: number, column?: number): void {
  const doc = view.state.doc;
  const line = doc.line(Math.min(Math.max(lineNumber, 1), doc.lines));
  const at = column !== undefined ? Math.min(line.from + column - 1, line.to) : line.from;
  view.dispatch({ selection: EditorSelection.cursor(at), effects: EditorView.scrollIntoView(at, { y: "center" }) });
  view.focus();
}

// ---- プレイヤーの現在実行行のハイライト ----

/** プレイヤー実行開始時点のドキュメントスナップショットと、そこから現在のエディタ内容までの変更履歴（ChangeDesc）。 */
let played: Text;
let sincePlayed: ChangeDesc;
const setPlaying = StateEffect.define<number | null>();
const playingField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(setPlaying)) return e.value === null ? Decoration.none : Decoration.set([Decoration.line({ class: "try-playing" }).range(tr.state.doc.lineAt(e.value).from)]);
    }
    return tr.docChanged ? value.map(tr.changes) : value;
  },
  provide: (f) => EditorView.decorations.from(f),
});
let playingAt: number | null = null;

/** 行番号ガターのマーカー: エラー行（アンバー）と現在実行中の行（サファイア）。 */
const errorNumber = new (class extends GutterMarker {
  override elementClass = "try-num-error";
})();
const playingNumber = new (class extends GutterMarker {
  override elementClass = "try-num-playing";
})();
const setErrorLines = StateEffect.define<number[]>();
const numberField = StateField.define<{ errors: RangeSet<GutterMarker>; playing: RangeSet<GutterMarker> }>({
  create: () => ({ errors: RangeSet.empty, playing: RangeSet.empty }),
  update(value, tr) {
    let { errors, playing } = tr.docChanged ? { errors: value.errors.map(tr.changes), playing: value.playing.map(tr.changes) } : value;
    for (const e of tr.effects) {
      if (e.is(setErrorLines)) errors = RangeSet.of(e.value.filter((n) => n >= 1 && n <= tr.state.doc.lines).map((n) => errorNumber.range(tr.state.doc.line(n).from)), true);
      if (e.is(setPlaying)) playing = e.value === null ? RangeSet.empty : RangeSet.of([playingNumber.range(tr.state.doc.lineAt(e.value).from)]);
    }
    return errors === value.errors && playing === value.playing ? value : { errors, playing };
  },
  provide: (f) => [gutterLineClass.from(f, (v) => v.errors), gutterLineClass.from(f, (v) => v.playing)],
});

/** プレイヤーのランタイムが現在実行している行番号を編集後の位置にマッピングし、エディタ上のハイライトを更新する。 */
function followPlayer(): void {
  let line: number | null = null;
  try {
    const at = (frame.contentWindow as (Window & { __liminalia?: { runtime(): { at: { file: string; line: number } | null } | null } }) | null)?.__liminalia?.runtime()?.at;
    if (at && at.file === FILE && at.line >= 1 && at.line <= played.lines) line = at.line;
  } catch {
    line = null;
  }
  const pos = line === null ? null : view.state.doc.lineAt(sincePlayed.mapPos(played.line(line).from, 1)).from;
  if (pos === playingAt) return;
  playingAt = pos;
  view.dispatch({ effects: setPlaying.of(pos) });
}

// ---- 共有リンク ----

const toBase64Url = (bytes: Uint8Array) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
};
const fromBase64Url = (text: string) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));

/** ReadableStream を最後まで読み取る（MAX_BYTES を超えた場合は中断してエラーにする）。 */
async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new Error("too large");
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** シナリオ文字列を URL フラグメント用にエンコードする（先頭 "z" は deflate-raw 圧縮、"u" は CompressionStream 非対応環境向けの非圧縮 Base64URL）。 */
async function pack(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  if (typeof CompressionStream === "undefined") return `u${toBase64Url(bytes)}`;
  const zipped = await readAll(new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw")));
  return `z${toBase64Url(zipped)}`;
}

async function unpack(data: string): Promise<string | null> {
  try {
    const kind = data[0];
    const bytes = fromBase64Url(data.slice(1));
    let raw: Uint8Array;
    if (kind === "u") raw = bytes;
    else if (kind === "z" && typeof DecompressionStream !== "undefined") raw = await readAll(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw")));
    else return null;
    if (raw.length > MAX_BYTES) return null;
    return new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch {
    return null;
  }
}

const SHARE_PREFIX = "#lim=";
/** URL フラグメント（#lim=...）から共有シナリオを復元する（フラグメント無しは null、復号失敗時は undefined）。 */
async function fromHash(): Promise<string | null | undefined> {
  if (!location.hash.startsWith(SHARE_PREFIX)) return null;
  return (await unpack(location.hash.slice(SHARE_PREFIX.length))) ?? undefined;
}

// ---- ローカル下書き保存（localStorage） ----

const readDraft = (): string | null => {
  try {
    return localStorage.getItem(DRAFT_KEY);
  } catch {
    return null;
  }
};
let draftTimer: ReturnType<typeof setTimeout> | undefined;
const saveDraft = (text: string) => {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    try {
      if (text === SAMPLE) localStorage.removeItem(DRAFT_KEY);
      else localStorage.setItem(DRAFT_KEY, text);
    } catch {
      // プライベートブラウジング等で localStorage に保存できなくても編集は継続する
    }
  }, 400);
};

// ---- ステータスメッセージ表示 ----

let noteTimer: ReturnType<typeof setTimeout> | undefined;
function tell(text: string, keep = false): void {
  clearTimeout(noteTimer);
  note.textContent = text;
  if (!keep) noteTimer = setTimeout(() => (note.textContent = ""), 4000);
}

// ---- エディタ初期化 ----

const shared = await fromHash();
/** 共有リンクから読み込んだ状態かどうか（編集が始まったら URL フラグメントをクリアする）。 */
let fromShare = typeof shared === "string";
// 下書きや古い共有リンクに旧書式（fade= など）が含まれる場合があるため、読み込み時に現行書式へマイグレーションする
const initial = migrateSource(typeof shared === "string" ? shared : (readDraft() ?? SAMPLE)).text;

/**
 * エディタはサイトのテーマによらずダーク配色固定（外枠背景は styles/try.css の --night）。
 * 本文 #f1f5f9、コマンド #93c5fd、補助文字 #94a3b8、行番号 #64748b とし、
 * 行番号ガター（numberField）でエラー行をアンバー（#fbbf24）、現在実行中の行をサファイア（#93c5fd）に強調する。
 */
const theme = EditorView.theme(
  {
    "&": { height: "100%", color: "#f1f5f9", backgroundColor: "transparent", fontSize: "14px" },
    "&.cm-focused": { outline: "none" },
    ".cm-scroller": { fontFamily: 'var(--mono), "Zen Kaku Spacing", "Zen Kaku Gothic New", "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic UI", Meiryo, monospace', lineHeight: "26px", overflow: "auto" },
    ".cm-content": { padding: "14px 0", caretColor: "#f1f5f9" },
    ".cm-line": { padding: "0 20px 0 0" },
    ".cm-gutters": { backgroundColor: "transparent", color: "#64748b", border: "0" },
    ".cm-lineNumbers .cm-gutterElement": { minWidth: "44px", padding: "0 12px 0 0", textAlign: "right", fontVariantNumeric: "tabular-nums" },
    ".cm-activeLine": { backgroundColor: "rgba(255, 255, 255, 0.04)" },
    ".cm-activeLineGutter": { backgroundColor: "transparent", color: "#94a3b8" },
    ".cm-gutterElement.try-num-playing": { color: "#93c5fd" },
    ".cm-gutterElement.try-num-error": { color: "#fbbf24" },
    ".cm-line.try-playing": { backgroundColor: "rgba(59, 130, 246, 0.16)" },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "#f1f5f9" },
    "& > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-content ::selection": { backgroundColor: "rgba(96, 165, 250, 0.30)" },
    // 構文チェックの診断下線（波線）
    ".cm-lintRange-error, .cm-lintRange-warning, .cm-lintRange-info, .cm-lintRange-hint": { backgroundImage: "none", textDecorationLine: "underline", textDecorationStyle: "wavy", textDecorationThickness: "1px", textUnderlineOffset: "5px", textDecorationSkipInk: "none" },
    ".cm-lintRange-error, .cm-lintRange-warning": { textDecorationColor: "#fbbf24" },
    ".cm-lintRange-info, .cm-lintRange-hint": { textDecorationColor: "#94a3b8" },
    ".cm-tooltip": { backgroundColor: "#111a30", color: "#f1f5f9", border: "1px solid rgba(226, 232, 240, 0.16)", borderRadius: "10px" },
    ".cm-tooltip-lint": { padding: "4px 0", fontFamily: "var(--font)", fontSize: "13px", lineHeight: "1.6", maxWidth: "min(480px, 90vw)" },
    ".cm-diagnostic, .cm-diagnostic-error, .cm-diagnostic-warning, .cm-diagnostic-info, .cm-diagnostic-hint": { padding: "6px 12px", borderLeft: "none", marginLeft: "0" },
    ".cm-diagnosticAction": { font: "12px/1.6 var(--mono)", backgroundColor: "transparent", color: "#2dd4bf", border: "1px solid #2dd4bf", borderRadius: "999px", padding: "1px 12px", margin: "6px 0 0", cursor: "pointer" },
    ".cm-diagnosticAction:hover": { backgroundColor: "#2dd4bf", color: "#060913" },
    ".try-tip-hint": { color: "#94a3b8", marginTop: "2px" },
    // .lim シンタックスハイライト（Studio の editor/language.ts が付与するトークンクラス）
    ".lim-t-command, .lim-t-cmdBg, .lim-t-cmdBgm, .lim-t-cmdSe, .lim-t-cmdCh, .lim-t-flow, .lim-t-option": { color: "#93c5fd" },
    ".lim-t-label, .lim-t-target": { color: "#2dd4bf" },
    ".lim-t-label": { fontWeight: "700" },
    ".lim-t-speaker": { fontWeight: "700" },
    ".lim-t-param, .lim-t-comment, .lim-t-script": { color: "#94a3b8" },
    ".lim-t-string, .lim-t-number, .lim-t-expr, .lim-t-inline, .lim-t-cue, .lim-t-ruby, .lim-t-escape": { color: "#38bdf8" },
  },
  { dark: true },
);

const view: EditorView = new EditorView({
  parent: editorBox,
  state: EditorState.create({
    doc: initial,
    selection: EditorSelection.cursor(initial.length),
    extensions: [
      lineNumbers(),
      highlightActiveLineGutter(),
      history(),
      drawSelection(),
      highlightActiveLine(),
      EditorView.lineWrapping,
      limLanguage(() => [...KIT.speakers].sort((a, b) => b.length - a.length)),
      limHighlight,
      theme,
      playingField,
      numberField,
      // 編集のたびにデバウンス付きで構文チェックを実行する
      linter(
        (v) => {
          const rawText = v.state.doc.toString();
          const lines = rawText.split("\n");
          const diagnostics = diagnose(rawText);
          const rich = diagnostics.map((d) => enrichDiagnostic(lines, d));
          renderList(rich);
          // エラー行のガターマーカーを更新（ドキュメントが未変更の場合のみ適用し、編集中なら次回の lint に任せる）
          const doc = v.state.doc;
          const errorLines = [...new Set(diagnostics.filter((d) => d.severity === "error").map((d) => d.line))];
          queueMicrotask(() => {
            if (view.state.doc === doc) view.dispatch({ effects: setErrorLines.of(errorLines) });
          });
          return rich.map((r) => toCm(v.state.doc, r));
        },
        { delay: 300 },
      ),
      Prec.highest(keymap.of([{ key: "Mod-Enter", run: () => (restart(true), true) }])),
      keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
      EditorView.contentAttributes.of({ "aria-label": T.editor, spellcheck: "false", autocapitalize: "off", autocorrect: "off" }),
      EditorView.updateListener.of((u) => {
        if (!u.docChanged) return;
        for (const tr of u.transactions) if (tr.docChanged) sincePlayed = sincePlayed.composeDesc(tr.changes.desc);
        saveDraft(u.state.doc.toString());
        if (fromShare) {
          fromShare = false;
          window.history.replaceState(null, "", location.pathname + location.search);
        }
      }),
    ],
  }),
});
// 初期表示用のフォールバック要素（共通スクリプトが .code-wrap でラップしている場合はラッパーごと）を除去する
const fallback = editorBox.querySelector(".try-fallback");
(fallback?.closest(".code-wrap") ?? fallback)?.remove();
editorBox.dataset.ready = "";
played = view.state.doc;
sincePlayed = ChangeSet.empty(played.length).desc;

window.__limTry = { source: (name) => (name === FILE ? played.toString() : null) };

/** 現在のエディタ内容でプレイヤーを最初から再起動する。auto=true の場合はユーザー操作直後なので開始ゲート（「クリックで開始」）を省略する。 */
function restart(auto: boolean): void {
  played = view.state.doc;
  sincePlayed = ChangeSet.empty(played.length).desc;
  playingAt = null;
  view.dispatch({ effects: setPlaying.of(null) });
  const url = new URL(PLAYER);
  url.searchParams.set("start", FILE);
  if (auto) url.searchParams.set("autostart", "1");
  // プレイヤー UI の言語をブラウザ設定ではなく現在のページ言語に合わせる
  url.searchParams.set("lang", EN ? "en" : "ja");
  // 再起動のたびにセッション履歴が増えないよう location.replace を使う（ブラウザの「戻る」を阻害しない）
  if (frame.contentWindow && frame.src) frame.contentWindow.location.replace(url.href);
  else frame.src = url.href;
}

restartButton.addEventListener("click", () => restart(true));
resetButton.addEventListener("click", () => {
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: SAMPLE }, selection: EditorSelection.cursor(0), effects: EditorView.scrollIntoView(0, { y: "start" }) });
  tell(T.reset);
});
shareButton.addEventListener("click", async () => {
  const url = `${location.origin}${location.pathname}${SHARE_PREFIX}${await pack(view.state.doc.toString())}`;
  shareField.value = url;
  try {
    await navigator.clipboard.writeText(url);
    shareField.hidden = true;
    tell(T.copied);
  } catch {
    shareField.hidden = false;
    shareField.select();
    tell(T.copyFailed, true);
  }
});

// ---- プロジェクトとして保存 ----

/** テンプレート一式に編集中のシナリオ（scenario/start.lim）を組み込んだプロジェクト ZIP を生成する。英語版ページでは英語用の設定・キャスト定義を使用する。 */
async function projectZip(text: string): Promise<Uint8Array> {
  const kitUrl = new URL("/try/kit/", location.href);
  const listing = (await (await fetch(new URL("/try/kit.json", location.href))).json()) as { folder: string; entry: string; files: string[] };
  const fetchBytes = async (path: string) => {
    const res = await fetch(new URL(path.split("/").map(encodeURIComponent).join("/"), kitUrl));
    if (!res.ok) throw new Error(`${path}: ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  };
  // 英語版ページでは英語ローカライズ済みの liminalia.json と cast.json に差し替える
  const swap: Record<string, string> = EN ? { "liminalia.json": "liminalia.en.json", "cast.json": "cast.en.json" } : {};
  const entries: ZipEntry[] = await Promise.all(
    listing.files.map(async (path) => ({ path: `${listing.folder}/${path === "gitignore" ? ".gitignore" : path}`, data: await fetchBytes(swap[path] ?? path) })),
  );
  entries.push({ path: `${listing.folder}/scenario/${listing.entry}.lim`, data: new TextEncoder().encode(text.endsWith("\n") ? text : `${text}\n`) });
  return zipEntries(entries);
}

downloadButton.addEventListener("click", async () => {
  downloadButton.disabled = true;
  try {
    const zip = await projectZip(view.state.doc.toString());
    const url = URL.createObjectURL(new Blob([zip], { type: "application/zip" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "my-story.zip";
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    tell(T.saved, true);
  } catch {
    tell(T.saveFailed, true);
  } finally {
    downloadButton.disabled = false;
  }
});

// アセットやキャラクターのチップをクリックするとカーソル位置に挿入する
document.addEventListener("click", (e) => {
  const chip = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-insert]");
  if (!chip) return;
  const text = chip.dataset.insert ?? "";
  view.dispatch(view.state.replaceSelection(text), { scrollIntoView: true });
  view.focus();
});

// 同一タブ内で別の共有リンク（#lim=...）に遷移したときエディタ内容を更新する
addEventListener("hashchange", async () => {
  const got = await fromHash();
  if (typeof got !== "string") return;
  const next = migrateSource(got).text;
  fromShare = false;
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next }, selection: EditorSelection.cursor(next.length) });
  fromShare = true;
  restart(false);
});

if (shared === undefined) tell(T.badShare, true);
restart(false);
setInterval(followPlayer, 300);
