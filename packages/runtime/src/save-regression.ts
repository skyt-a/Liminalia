import type { Diagnostic } from "@liminalia/lang";
import { explore, walk, type Walk } from "./route.ts";
import type { RunResult, RuntimeOptions } from "./runtime.ts";
import type { TestFailure } from "./scenario-test.ts";
import { toSaveData, type SaveData } from "./state.ts";

/**
 * 旧バージョンセーブ互換の回帰テスト用フィクスチャ生成と一括検証（Node でもブラウザでも動く純粋ランタイム層）。
 *
 * - collectSaveFixtures: entry から選択肢を広げて探索し、各ファイル・ラベルの先頭ページ、@call / マクロの呼び出し中ページ、
 *   すべての @choice 到達時点の実セーブデータ（dialogue / choice / callStack / anchor つき）を一括採取する
 * - extractSaveFixtureEntries: 生成した SaveFixture、スロットの SlotRecord、丸ごと書き出した SaveBackup、生の SaveData の
 *   いずれの JSON からも検証対象のセーブを取り出す
 * - verifySaveFixture: 今のシナリオと saves.migrations 設定でセーブをロードして maxPages ページ先まで流し、
 *   版移行・位置補正・変数参照・実行時エラーが無いかを自動検証する
 */

export interface SaveFixture {
  format: "liminalia-save-fixture";
  version: 1;
  /** 採取時点のプロジェクトバージョン（liminalia.json の version、未設定時は `""`）。 */
  gameVersion: string;
  /** フィクスチャの識別名（例: "start#night"、"start#menu@choice-58"）。 */
  id: string;
  /** 採取した箇所の種類（クリック待ちの本文ページか、選択肢）。 */
  kind: "page" | "choice";
  /** 採取したシナリオの位置。 */
  at: { file: string; line: number; label?: string };
  /** 採取地点へ至るまでに選んだ選択肢の経路。 */
  route: { file: string; line: number; picked: number; text: string }[];
  /** セーブデータ本体（.limtest の from-state でもそのまま読み込める）。 */
  save: SaveData;
}

export interface CollectSaveFixturesOptions {
  /** 開始位置（liminalia.json の entry）。 */
  entry: string;
  loadSource(file: string): Promise<string>;
  runtime?: Omit<RuntimeOptions, "onAssign" | "onStep">;
  /** 探索するルート数の上限（既定 16）。 */
  runs?: number;
  /** 乱数の種の並び（既定 [1]）。 */
  seeds?: readonly number[];
  /** 採取するフィクスチャ数の上限（既定 200）。 */
  maxFixtures?: number;
  signal?: AbortSignal;
}

export interface SaveFixtureEntry {
  id: string;
  save: SaveData;
}

export interface VerifySaveOptions {
  loadSource(file: string): Promise<string>;
  runtime?: Omit<RuntimeOptions, "onAssign" | "onStep">;
  /** ロード後に先へ進めて検証する最大ページ数（既定は 50）。 */
  maxPages?: number;
  signal?: AbortSignal;
}

export interface SaveCompatibilityResult {
  id: string;
  fromVersion: string;
  toVersion: string;
  ok: boolean;
  /** シナリオ編集や saves.migrations.scenes により再開位置の補正（save-relocated）が発生したか。 */
  relocated: boolean;
  relocations: Diagnostic[];
  failures: TestFailure[];
  pages: number;
  end: RunResult["reason"];
}

export const DEFAULT_SAVE_FIXTURE_RUNS = 16;
export const DEFAULT_SAVE_CHECK_PAGES = 50;

function unitFile(unitId: string): string {
  const sep = unitId.indexOf("::");
  return sep < 0 ? unitId : unitId.slice(0, sep);
}

function cleanSnapshot(w: Walk): SaveData {
  const snap = toSaveData(w.runtime.save());
  const { system: _system, ...rest } = snap;
  return rest;
}

/**
 * シナリオを探索し、主要な再開地点（各シーン先頭ページ、呼び出し中のページ、すべての選択肢）のセーブフィクスチャを一括生成する。
 */
export async function collectSaveFixtures(o: CollectSaveFixturesOptions): Promise<SaveFixture[]> {
  const runs = Math.max(1, o.runs ?? DEFAULT_SAVE_FIXTURE_RUNS);
  const seeds = o.seeds && o.seeds.length > 0 ? o.seeds : [1];
  const maxFixtures = Math.max(1, o.maxFixtures ?? 200);
  const fixtures: SaveFixture[] = [];
  const seenSites = new Set<string>();
  const usedIds = new Set<string>();

  const uniqueId = (base: string, line: number): string => {
    if (!usedIds.has(base)) {
      usedIds.add(base);
      return base;
    }
    let candidate = `${base}-${line}`;
    let n = 2;
    while (usedIds.has(candidate)) candidate = `${base}-${line}-${n++}`;
    usedIds.add(candidate);
    return candidate;
  };

  for (const seed of seeds) {
    if (fixtures.length >= maxFixtures || o.signal?.aborted) break;
    await explore({
      start: o.entry,
      runs,
      ...(o.signal ? { signal: o.signal } : {}),
      loadSource: (file) => o.loadSource(file),
      runtime: {
        ...o.runtime,
        fastHeadless: false,
        seed,
        onError: "continue",
        maxSteps: 400_000,
      },
      waitClick: (w) => {
        if (fixtures.length >= maxFixtures) return;
        const save = cleanSnapshot(w);
        const file = unitFile(save.position.unit);
        const label = save.position.anchor?.label ?? "";
        const line = save.position.anchor?.line ?? save.dialogue?.header.at.line ?? 1;
        const callSig = save.callStack.map((f) => `${f.return.unit}:${f.return.anchor?.line ?? f.return.index}`).join(">");
        const siteKey = save.callStack.length > 0 ? `call:${save.position.unit}#${label}@${callSig}` : `page:${file}#${label}`;
        if (seenSites.has(siteKey)) return;
        seenSites.add(siteKey);
        const target = label ? `${file}#${label}` : file;
        const baseId = save.callStack.length > 0 ? `${target}@call` : target;
        fixtures.push({
          format: "liminalia-save-fixture",
          version: 1,
          gameVersion: save.gameVersion ?? o.runtime?.gameVersion ?? "",
          id: uniqueId(baseId, line),
          kind: "page",
          at: { file, line, ...(label ? { label } : {}) },
          route: w.choices.map((c) => ({ file: c.file, line: c.line, picked: c.picked, text: c.text })),
          save,
        });
      },
      choice: (at, _options, w) => {
        if (fixtures.length >= maxFixtures) return false;
        const siteKey = `choice:${at.file}:${at.line}`;
        if (seenSites.has(siteKey)) return false;
        seenSites.add(siteKey);
        const save = cleanSnapshot(w);
        const label = save.position.anchor?.label ?? "";
        const target = label ? `${at.file}#${label}` : at.file;
        fixtures.push({
          format: "liminalia-save-fixture",
          version: 1,
          gameVersion: save.gameVersion ?? o.runtime?.gameVersion ?? "",
          id: uniqueId(`${target}@choice-${at.line}`, at.line),
          kind: "choice",
          at: { file: at.file, line: at.line, ...(label ? { label } : {}) },
          route: w.choices.map((c) => ({ file: c.file, line: c.line, picked: c.picked, text: c.text })),
          save,
        });
        return false;
      },
    });
  }
  return fixtures;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function looksLikeSaveData(v: unknown): v is SaveData {
  return isObject(v) && isObject(v.position) && typeof v.position.unit === "string" && typeof v.version === "number";
}

function cyrb53(text: string, salt: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (const s of [salt, "\u0000", text]) {
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 2654435761);
      h2 = Math.imul(h2 ^ c, 1597334677);
    }
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** `saves.protect`（`lm1:`）形式で難読化・署名された文字列を projectId で復号・検証する（不一致時は null）。 */
export function unsealSaveText(raw: string, projectId: string): string | null {
  if (!raw.startsWith("lm1:") || !projectId) return null;
  const rest = raw.slice(4);
  const at = rest.indexOf(":");
  if (at <= 0) return null;
  try {
    const bin = atob(rest.slice(at + 1));
    const out = new Uint8Array(bin.length);
    let x = Number.parseInt(cyrb53(projectId, "liminalia").slice(0, 8), 36) >>> 0 || 0x9e3779b9;
    for (let i = 0; i < bin.length; i++) {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      x >>>= 0;
      out[i] = bin.charCodeAt(i) ^ (x & 0xff);
    }
    const json = new TextDecoder().decode(out);
    return cyrb53(json, projectId) === rest.slice(0, at) ? json : null;
  } catch {
    // フォーマットが破損している場合は null を返し、呼び出し側でエラーとして報告する
    return null;
  }
}

/**
 * JSON オブジェクト（SaveFixture、SlotRecord、SaveBackup、生の SaveData）からセーブデータの並びを取り出す。
 * saves.protect で封をされた SaveBackup（lm1:...）の各スロットも projectId から復号して取り出せる。
 */
export function extractSaveFixtureEntries(
  raw: unknown,
  sourceName: string,
  decodeEntry: (encoded: string, projectId: string) => string | null = unsealSaveText,
): SaveFixtureEntry[] {
  if (!isObject(raw)) throw new Error("セーブデータの形ではありません");
  if (raw.format === "liminalia-save-fixture" && looksLikeSaveData(raw.save)) {
    const id = typeof raw.id === "string" && raw.id !== "" ? raw.id : sourceName;
    return [{ id, save: structuredClone(raw.save) }];
  }
  if (raw.format === "liminalia-saves" && isObject(raw.entries)) {
    const projectId = typeof raw.project === "string" ? raw.project : "";
    const out: SaveFixtureEntry[] = [];
    for (const [k, v] of Object.entries(raw.entries)) {
      if (!k.startsWith("slot:") || typeof v !== "string") continue;
      const json = v.startsWith("lm1:") ? (decodeEntry ? decodeEntry(v, projectId) : null) : v;
      if (json === null) throw new Error(`保護されたセーブスロット ${k} を復号できません`);
      const parsed = JSON.parse(json) as unknown;
      const inner = isObject(parsed) && looksLikeSaveData(parsed.save) ? parsed.save : looksLikeSaveData(parsed) ? parsed : null;
      if (!inner) throw new Error(`スロット ${k} がセーブデータの形ではありません`);
      out.push({ id: `${sourceName}#${k}`, save: structuredClone(inner) });
    }
    if (out.length === 0) throw new Error("バックアップ内にセーブスロット（slot:*）が含まれていません");
    return out;
  }
  if (looksLikeSaveData(raw.save)) {
    return [{ id: sourceName, save: structuredClone(raw.save) }];
  }
  if (looksLikeSaveData(raw)) {
    return [{ id: sourceName, save: structuredClone(raw) }];
  }
  throw new Error("セーブデータの形ではありません");
}

/**
 * 1 件のセーブデータを現在のシナリオ・マイグレーション設定でロードし、maxPages ページ先までエラーなく進むか検証する。
 */
export async function verifySaveFixture(entry: SaveFixtureEntry, o: VerifySaveOptions): Promise<SaveCompatibilityResult> {
  const maxPages = Math.max(1, o.maxPages ?? DEFAULT_SAVE_CHECK_PAGES);
  const fromVersion = typeof entry.save?.gameVersion === "string" ? entry.save.gameVersion : "";
  const toVersion = o.runtime?.gameVersion ?? "";
  const diagnostics: Diagnostic[] = [];
  const failures: TestFailure[] = [];
  let pages = 0;

  const { result } = await walk({
    start: { save: structuredClone(entry.save) },
    ...(o.signal ? { signal: o.signal } : {}),
    loadSource: (file) => o.loadSource(file),
    runtime: {
      ...o.runtime,
      fastHeadless: false,
      onError: "continue",
      maxSteps: 200_000,
    },
    page: () => {
      pages++;
      return pages >= maxPages;
    },
    onDiagnostic: (d) => diagnostics.push(d),
  });

  const relocations = diagnostics.filter((d) => d.code === "save-relocated");
  const errorDiags = diagnostics.filter((d) => d.severity === "error");
  for (const d of errorDiags) {
    const loc = d.file ? `${d.file}:${d.line}` : "load";
    failures.push({
      line: d.line || 1,
      ja: `セーブ読込・再開エラー（${loc}）: ${d.message}`,
      en: `Save load/resume error (${loc})`,
      diagnostic: d,
    });
  }
  if (result.reason === "error" && errorDiags.length === 0) {
    failures.push({
      line: 1,
      ja: `セーブデータのロードに失敗しました: ${result.message}`,
      en: "Failed to load save data",
    });
  }
  if (result.reason === "max-steps") {
    failures.push({
      line: 1,
      ja: "再開後に命令数の上限に達しました（無限ループの可能性があります）",
      en: "Reached the step limit after resuming from save (possible endless loop)",
    });
  }

  return {
    id: entry.id,
    fromVersion,
    toVersion,
    ok: failures.length === 0,
    relocated: relocations.length > 0,
    relocations,
    failures,
    pages,
    end: result.reason,
  };
}
