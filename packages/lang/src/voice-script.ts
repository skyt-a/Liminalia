import type { Inline, Script, Statement } from "./ast.ts";
import { stripBom } from "./encoding.ts";
import { speechLine } from "./speech.ts";
import { autoVoicedLines, packCombinations, voiceAutoSettings, voiceFile, voiceLines, type VoiceLock } from "./voice-lock.ts";

/**
 * ボイス収録用の台本データ生成（音声収録対象の台詞一覧）。
 * 各台詞について、再生する音声ファイル名、話者、台詞テキスト（ルビは `漢字《かんじ》` 形式）、演技指定メモ（台詞直上の `//!` 行。通常の `//` コメントは除外）、
 * 直前の行（掛け合い相手の台詞や地の文）、シーン識別子（直前のラベル）、およびファイル・行番号を抽出する。
 * 音声ファイル名は台詞直前の `@voice`、または `voice-lock.json` の固定番号と `@voice-auto` の `pattern` から解決する（未確定時は空文字）。
 */
export interface VoiceScriptRow {
  /** 再生する音声ファイルパス（`folder` からの相対パス、未確定時は `""`）。 */
  voice: string;
  /** 音声ファイルを読み込むアセットフォルダ名（`"voice"` または `"sound"`、`@voice` / `@voice-auto` の `folder=` 指定）。 */
  folder: string;
  /** 音声ファイルの決定方法（`"voice"`: 台詞直前の明示 `@voice`、`"auto"`: `@voice-auto`＋番号ロック、`"none"`: 未割り当て）。 */
  how: "voice" | "auto" | "none";
  /** この台詞に適用される `@voice` コマンドの行番号（明示 `@voice` がない場合は `null`。式指定で `voice` が空文字の場合も行番号は記録される）。 */
  voiceLine: number | null;
  speaker: string;
  text: string;
  note: string;
  previous: string;
  /** シーン位置（`"ファイル#ラベル"`、最初のラベルより前は `"ファイル"`）。 */
  scene: string;
  file: string;
  line: number;
  /**
   * ボイスが再生されない理由（再生される場合は `undefined`）。
   * - `"no-auto"`: 明示 `@voice` がなく、その地点で話者の `@voice-auto` も有効になっていない台詞。
   * - `"unlocked"`: `@voice-auto` は有効だが `voice-lock.json` にこの台詞の番号が未登録（ロックファイルが存在するプロジェクトでは未登録台詞は再生されない。ロック未導入プロジェクトでは実行順に鳴るため `undefined`）。
   */
  silent?: "no-auto" | "unlocked";
  /** 原文変更前の台詞から番号を引き継いだ要再収録の台詞か（`voice-lock.json` の `rerecord` フラグ）。 */
  rerecord?: true;
  /**
   * 同一台詞に対して同時再生される追加ボイス行（2 つ目以降の `@voice` で `who=` による別話者や `channel=` による別チャンネルが指定されたもの）であることを示すフラグ。
   * `speaker` にはその追加ボイスの話者（`who=`、未指定時は台詞の話者）が入り、元の台詞側の話者は異なる場合のみ `speakerOfLine` に記録される。
   */
  also?: true;
  /** `also: true` の追加ボイス行において、元の台詞行の話者名（`speaker` と異なる場合のみ設定）。 */
  speakerOfLine?: string;
  /** 拡張パック（`packs/<フォルダ>`）内の台詞である場合のパックディレクトリ名（`file` はパック内 `scenario` からの相対名、本体台詞では `undefined`）。 */
  pack?: string;
}

/** 行の一意識別キーを返す（1 つの台詞に同時再生ボイス `also` がある場合は `@voice` の行番号も組み合わせる）。 */
export function voiceRowKey(r: Pick<VoiceScriptRow, "file" | "line" | "voiceLine" | "also">): string {
  return r.also ? `${r.file}:${r.line}@${r.voiceLine}` : `${r.file}:${r.line}`;
}

export interface VoiceScriptInput {
  /** シナリオ名 → パース済み AST と元テキスト（演技メモの `//!` 行抽出用）のマップ（キー順に処理）。 */
  scripts: ReadonlyMap<string, { script: Script; text: string }>;
  lock: VoiceLock | null;
  /** 話者名 → `@voice-auto` のファイル名パターン（ロック番号からファイル名を展開するために使用）。 */
  patterns: ReadonlyMap<string, string>;
  /** 話者名 → `@voice-auto` の対象フォルダ（省略時は `"voice"`）。 */
  folders?: ReadonlyMap<string, string>;
  /** ファイル名と行番号から `voice-lock.json` 照合用の台詞キー（`voiceLines` の `key`）を引く関数。 */
  keyAt(file: string, line: number): string | undefined;
  /** 演技指定メモとして抽出するコメント形式。デフォルト（`"marked"`）は `//!` 行のみ、`"comments"` はすべての `//` 行（旧挙動、liminalia.json の `voiceScript.notes`）。 */
  notes?: VoiceNoteStyle | undefined;
  /** `@voice-auto` が有効になり得る台詞位置（`"ファイル:行"`、`autoVoicedLines` の結果）。渡された場合は非再生理由 `silent` を判定して付与する。 */
  voiced?: ReadonlySet<string> | undefined;
}

/** 演技指定メモの抽出モード（`"marked"`: `//!` 行のみ、`"comments"`: すべての `//` 行）。 */
export type VoiceNoteStyle = "marked" | "comments";

/** 台詞直前に置かれた明示 `@voice` の情報（ファイル名が式指定の場合は `file: null`）。 */
interface ExplicitVoice {
  file: string | null;
  line: number;
  folder: string;
  who: string | null;
  channel: number;
}

/** シナリオ群から収録用の台本の行リストを生成する。同時再生される 2 つ目以降の `@voice` は個別の追加行（`also: true`）として展開する。 */
export function voiceScript(input: VoiceScriptInput): VoiceScriptRow[] {
  const rows: VoiceScriptRow[] = [];
  for (const [file, { script, text }] of input.scripts) {
    const lines = text.split("\n");
    let scene = file;
    let previous = "";
    /** 次の台詞で再生待機中の明示 `@voice` キュー（ランタイムの `stage.voice.next` / `also` と同じスロット規則）。 */
    let explicit: ExplicitVoice[] = [];
    const visit = (body: Statement[]) => {
      for (const s of body) {
        if (s.kind === "label") scene = `${file}#${s.name}`;
        else if (s.kind === "command" && s.name === "voice") {
          const arg = s.args.find((a) => a.key === "file") ?? s.args.find((a) => a.key === null);
          const folder = s.args.find((a) => a.key === "folder");
          const who = s.args.find((a) => a.key === "who");
          const channel = s.args.find((a) => a.key === "channel");
          const cue: ExplicitVoice = {
            file: arg?.value.kind === "string" ? arg.value.value : null,
            line: s.line,
            folder: folder?.value.kind === "string" ? folder.value.value : "voice",
            who: who?.value.kind === "string" && who.value.value !== "" ? who.value.value : null,
            channel: channel?.value.kind === "number" ? channel.value.value : 1,
          };
          // ランタイム（stage.voice.next / also）と同じ規則: 同一チャンネルかつ同一話者の指定は上書きし、異なるものは同時再生用に残す
          const slot = (x: ExplicitVoice) => `${x.channel} ${x.who ?? ""}`;
          const at = explicit.findIndex((x) => slot(x) === slot(cue));
          if (at >= 0) explicit[at] = cue;
          else explicit.push(cue);
        } else if (s.kind === "say") {
          const key = input.keyAt(file, s.line);
          const locked = key ? input.lock?.lines[key] : undefined;
          const pattern = input.patterns.get(s.speaker);
          const auto = locked && pattern ? voiceFile(pattern, locked.n) : "";
          const line = readable(s.content);
          const skip = new Set(explicit.map((x) => x.line));
          const note = noteAbove(lines, s.line, skip, input.notes ?? "marked");
          const at = { text: line, note, previous, scene, file, line: s.line };
          if (explicit.length === 0) {
            const how = auto ? "auto" : "none";
            // ボイスが鳴らない理由を判定する（明示 @voice があれば再生される。連番は @voice-auto 無効なら "no-auto"、ロック導入済みで番号未登録なら "unlocked"）
            const silent = how !== "none" || !input.voiced ? undefined : !input.voiced.has(`${file}:${s.line}`) ? "no-auto" : input.lock ? "unlocked" : undefined;
            rows.push({
              voice: auto,
              folder: input.folders?.get(s.speaker) ?? "voice",
              how,
              voiceLine: null,
              speaker: s.speaker,
              ...at,
              ...(silent ? { silent } : {}),
              ...(how === "auto" && locked?.rerecord ? { rerecord: true as const } : {}),
            });
          } else {
            explicit.forEach((x, i) => {
              const speaker = x.who ?? s.speaker;
              rows.push({
                voice: x.file ?? "",
                folder: x.folder,
                how: "voice",
                voiceLine: x.line,
                speaker,
                ...at,
                ...(i > 0 ? { also: true as const } : {}),
                ...(i > 0 && speaker !== s.speaker ? { speakerOfLine: s.speaker } : {}),
              });
            });
          }
          explicit = [];
          previous = speechLine(s.speaker, line);
        } else if (s.kind === "prose") {
          previous = readable(s.content);
          explicit = [];
        } else if (s.kind === "if") for (const b of s.branches) visit(b.body);
        // @define 内の台詞も @with 経由で呼び出されれば再生される（台詞キーは定義行番号から生成され、収録は定義行ごとに 1 回）。
        // マクロ本体は定義位置ではなく呼び出し位置で実行されるため、定義直前の @voice を内部へ持ち込まず、内部で未消費の @voice も外部へ漏らさない
        else if (s.kind === "define") {
          const outer = explicit;
          explicit = [];
          visit(s.body);
          explicit = outer;
        }
      }
    };
    visit(script.body);
  }
  return rows;
}

/**
 * パース済みシナリオ群と `voice-lock.json` から収録用の台本行リストを一括生成する（`@voice-auto` のパターン解決と台詞キー対応付けを含む）。
 * `lim voice-script` と Studio のボイス管理画面で共通使用し、音声ファイル名の解決規則を一元化する。
 * `packs` が渡された場合はパック内の台詞も本体行の後ろに追加し（`pack` にディレクトリ名を記録）、パターンは本体＋該当パックの構成で解決する。
 * パック台詞の連番有効判定は、そのパックを含むいずれかの組み合わせ（`packCombinations`、`updateVoiceLock` と同一基準）で再生され得るかに基づく。
 */
export function voiceScriptRows(
  scripts: ReadonlyMap<string, { script: Script; text: string }>,
  lock: VoiceLock | null,
  o: { notes?: VoiceNoteStyle | undefined; entry?: string | undefined; packs?: readonly { dir: string; scripts: ReadonlyMap<string, { script: Script; text: string }> }[] } = {},
): VoiceScriptRow[] {
  /** シナリオ構成 `set` の設定を用いて、出力対象 `shown` に含まれる各シナリオの収録用の台本行を生成する（`voiced` 省略時は `set` から算出）。 */
  const rowsOf = (shown: ReadonlyMap<string, { script: Script; text: string }>, set: ReadonlyMap<string, Script>, voiced?: Set<string>): VoiceScriptRow[] => {
    const settings = [...voiceAutoSettings(set)];
    const keys = new Map<string, string>();
    for (const [file, script] of shown) for (const l of voiceLines(script.script)) keys.set(`${file}:${l.line}`, l.key);
    return voiceScript({
      scripts: shown,
      lock,
      patterns: new Map(settings.map(([speaker, list]) => [speaker, list[0]!.pattern])),
      folders: new Map(settings.map(([speaker, list]) => [speaker, list[0]!.folder])),
      keyAt: (file, line) => keys.get(`${file}:${line}`),
      notes: o.notes,
      voiced: voiced ?? autoVoicedLines(set, { entry: o.entry }),
    });
  };
  const plain = new Map([...scripts].map(([name, s]) => [name, s.script]));
  const rows = rowsOf(scripts, plain);
  const packs = (o.packs ?? []).map((p) => new Map([...p.scripts].map(([name, s]) => [name, s.script] as const)));
  const used = packs.filter((p) => p.size > 0);
  const combos = packCombinations(used.length).map((c) => c.map((i) => used[i]!));
  (o.packs ?? []).forEach((pack, i) => {
    const own = packs[i]!;
    const set = new Map([...plain, ...own]);
    // 該当パックを含むいずれかの組み合わせで、そのパック内シナリオの台詞に @voice-auto が適用され得るかを集計する
    const voiced = new Set<string>();
    for (const chosen of combos) {
      if (!chosen.includes(own)) continue;
      const overlay = new Map([...plain, ...chosen.flatMap((p) => [...p])]);
      for (const at of autoVoicedLines(overlay, { entry: o.entry })) if (overlay.get(at.slice(0, at.lastIndexOf(":"))) === own.get(at.slice(0, at.lastIndexOf(":")))) voiced.add(at);
    }
    rows.push(...rowsOf(pack.scripts, set, voiced).map((r) => ({ ...r, pack: pack.dir })));
  });
  return rows;
}

/** インライン要素列を収録用の台本テキストに整形する（ルビは `漢字《かんじ》`、改行は半角スペースに変換し、インラインコマンドやクリック待ちは除去）。 */
function readable(content: Inline[]): string {
  return content
    .map((n): string => {
      switch (n.kind) {
        case "text":
          return n.text;
        case "ruby":
          return `${n.base}《${n.reading}》`;
        case "br":
          return " ";
        case "value":
        case "click":
        case "noclick":
        case "command":
        case "image":
          return "";
        default:
          return readable(n.children);
      }
    })
    .join("")
    .trim();
}

const NOTE_LINE = /^\s*\/\/\s?(.*)$/;
/** 演技指定メモ行のプレフィックス正規表現（例: `//! 小声で`）。 */
const MARKED_NOTE = /^\s*\/\/!\s?(.*)$/;

/**
 * 台詞行の直上に連続する `//` コメントおよび対象 `@voice` 行を遡り、演技指定メモ（デフォルトは `//!` 行、`style: "comments"` なら全 `//` 行）を抽出する。
 * メモ行と `@voice` 行（同時再生の複数 `@voice` を含む）や通常の `//` コメントの順序が前後していてもすべて辿る（`@voice` 挿入時は `noteStart` でコメントブロックの上に配置する）。
 */
function noteAbove(lines: readonly string[], line: number, voiceLines: ReadonlySet<number>, style: VoiceNoteStyle): string {
  const notes: string[] = [];
  for (let i = line - 2; i >= 0; i--) {
    if (voiceLines.has(i + 1)) continue;
    const m = NOTE_LINE.exec(lines[i] ?? "");
    if (!m) break;
    if (style === "comments") notes.unshift(m[1]!.trim());
    else {
      const marked = MARKED_NOTE.exec(lines[i] ?? "");
      if (marked) notes.unshift(marked[1]!.trim());
    }
  }
  return notes.join(" ");
}

/** 台詞行の直上に連続する `//` コメントブロックの先頭行番号を返す（コメントがなければ台詞自身の行番号）。`@voice` を自動挿入する際はメモと台詞を分断しないようこの行の手前に挿入する。 */
export function noteStart(lines: readonly string[], line: number): number {
  let at = line;
  while (at > 1 && NOTE_LINE.test(lines[at - 2] ?? "")) at--;
  return at;
}

/** 2 次元配列を RFC 4180 準拠の CSV 文字列に変換する（カンマ、ダブルクォート、改行を含むセルはクォートで囲む。Excel 互換の UTF-8 BOM は書き出し側で付与する）。 */
export function toCsv(rows: readonly (readonly (string | number)[])[]): string {
  const cell = (v: string | number) => {
    const s = String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

/** CSV テキストをパースして 2 次元文字列配列に変換する（クォート囲みセル、`""` エスケープ、セル内改行に対応し、先頭 BOM は自動除去する）。 */
export function parseCsv(text: string): string[][] {
  const src = stripBom(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let line = 1;
  let quoteLine = 1;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === "\r" || (c === "\n" && src[i - 1] !== "\r")) line++;
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') {
      quoted = true;
      quoteLine = line;
    } else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (quoted) throw new Error(`CSV の ${quoteLine} 行目で始まる引用符が閉じられていません`);
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
