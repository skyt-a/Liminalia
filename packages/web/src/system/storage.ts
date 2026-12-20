import { SaveCache } from "./save-cache.ts";
import { saveProblem, type SaveData, type Value } from "@liminalia/runtime";
import type { DesktopWriteResult } from "../plugin.ts";
import type { LogEntry } from "./backlog.ts";
import { ReadSet } from "./read-set.ts";
import { openBrowserIndexedStore, type IndexedStore } from "./idb-store.ts";
import { normalizeSettings, type Settings } from "./settings.ts";

// ブラウザ専用の配布物だけ、ファイル保存とアプリ版の移行コードを除く。
const NATIVE_SAVES = typeof __LIMINALIA_BROWSER_ONLY__ === "undefined" || !__LIMINALIA_BROWSER_ONLY__;

/**
 * 標準システム画面のセーブ・進行データ永続化管理。すべてのキーに "liminalia:<プロジェクトID>:" 接頭辞を付けてプロジェクト単位で分離する。
 * - slot:<番号> / slot:quick / slot:quick:<番号> / slot:auto:<番号> … セーブスロット（SlotRecord）。クイックセーブおよびオートセーブは最古枠を循環上書きする
 * - system … 全セーブ共通のシステム変数（Runtime.system）
 * - read … 既読ページ集合（ReadSet）
 * - config … 環境設定（Settings）
 * - last-slot … 直近に保存した通常スロット番号（セーブ画面の初期表示ページ決定用）
 *
 * 保存バックエンドは Web ブラウザ版が IndexedDB（idb-store.ts、非対応時は localStorage フォールバック）、
 * デスクトップ版がファイル、モバイルアプリ版がネイティブファイル（window.LiminaliaSaves）となり、テスト時は KeyValueStore を注入できる。
 *
 * セーブ保護設定（liminalia.json の saves.protect）が有効な場合、保存値を難読化＋チェックサム付き形式で書き込み、
 * チェックサム不一致や平文への改ざんデータは読み込み時に破損（未保存）扱いとする（平文の直接編集を防ぐための簡易保護）。
 */
export interface SlotRecord {
  version: 1;
  save: SaveData;
  /** 保存日時（ISO 8601 文字列）。 */
  date: string;
  /** スロット一覧に表示する見出しテキスト（保存時点の表示ページ冒頭など）。 */
  title: string;
  /** スロット一覧用のステージ縮小サムネイル（Data URL。取得不可時は省略または空文字）。 */
  thumb?: string;
  /** 保存時点の直近バックログ（ロード時にバックログへ復元する）。 */
  log?: LogEntry[];
  /** プロジェクト固有のスロットメタデータ（章情報や作中日付など。WebPlugin.slotMeta および saveTo の meta）。 */
  meta?: Record<string, Value>;
  /** 「前の選択肢へ」用の選択肢スナップショット配列（古い順。log は同梱 log 配列内での出現位置）。 */
  choices?: ChoicePoint[];
  /** プレイヤーが入力したスロットメモ。 */
  memo?: string;
  /** セーブ一覧表示用のチャプター名（旧バージョンのセーブには存在しない）。 */
  chapter?: string;
  /** 通算プレイ時間（ミリ秒。旧バージョンのセーブには存在しない）。 */
  playTime?: number;
  /** スロット保護ロック（有効時は上書き・削除・移動先にできない）。 */
  locked?: boolean;
}

/** 選択肢表示時点のスナップショット（SaveData・バックログ位置・シナリオ上の位置）。 */
export interface ChoicePoint {
  save: SaveData;
  log: number;
  at: string;
  /** 選択された選択肢のインデックス（ロールバック後に同じ選択肢へ再到達した際の選択固定や分岐変更判定に使用）。 */
  chosen?: number;
}

/** オートセーブのスロット ID（0 始まりの連番）。 */
export type AutoSlotId = `auto:${number}`;
/** クイックセーブのスロット ID（先頭枠は旧バージョンの単一枠と互換の "quick"、2枠目以降は "quick:<番号>"）。 */
export type QuickSlotId = "quick" | `quick:${number}`;
export type SlotId = QuickSlotId | number | AutoSlotId;

/** クイックセーブ枠の ID か判定する型ガード。 */
export function isQuickSlot(slot: SlotId): slot is QuickSlotId {
  return slot === "quick" || (typeof slot === "string" && slot.startsWith("quick:"));
}

/** 指定個数のクイックセーブ枠 ID 配列を生成する（先頭は "quick"）。 */
export function quickSlotIds(count: number): QuickSlotId[] {
  return ["quick", ...Array.from({ length: Math.max(0, count - 1) }, (_, i) => `quick:${i + 1}` as const)];
}

/** オートセーブ枠の ID か判定する型ガード。 */
export function isAutoSlot(slot: SlotId): slot is AutoSlotId {
  return typeof slot === "string" && slot.startsWith("auto:");
}

/** 指定個数のオートセーブ枠 ID 配列を生成する。 */
export function autoSlotIds(count: number): AutoSlotId[] {
  return Array.from({ length: Math.max(0, count) }, (_, i) => `auto:${i}` as const);
}

/** Web Storage（localStorage）互換の同期 KVS インターフェース（length と key は全セーブ一括エクスポート時に使用）。 */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  readonly length?: number;
  key?(index: number): string | null;
  /** 指定した保存値が表示時から変わっていない場合のみ全件反映。null は未存在または削除。 */
  commit?(expected: SaveValues, changes: SaveValues): Promise<boolean>;
}

type SaveValues = Record<string, string | null>;

/** 同期ストアでは追加・上書きを先行し、失敗時は更新済みキーだけを逆順で戻す。 */
function commitSaves(store: KeyValueStore, expected: SaveValues, changes: SaveValues): boolean | Promise<boolean> {
  if (store.commit) return store.commit(expected, changes).catch((e) => {
    console.warn("セーブを確定できません", e);
    return false;
  });
  const touched: string[] = [];
  const apply = (k: string, v: string | null) => v === null ? store.removeItem(k) : store.setItem(k, v);
  try {
    if (Object.entries(expected).some(([k, v]) => store.getItem(k) !== v)) return false;
    for (const remove of [false, true]) {
      for (const [k, v] of Object.entries(changes)) {
        if ((v === null) !== remove || expected[k] === v) continue;
        apply(k, v);
        touched.push(k);
      }
    }
    return true;
  } catch (e) {
    for (const k of touched.reverse()) {
      try {
        apply(k, expected[k]!);
      } catch (restoreError) {
        console.warn("元のセーブに戻せません", restoreError);
      }
    }
    console.warn("セーブを確定できません", e);
    return false;
  }
}

function validSnapshot(value: unknown): boolean {
  if (saveProblem(value) !== null) return false;
  const s = value as SaveData;
  return Number.isInteger(s.position.index) && s.callStack.every((frame) =>
    typeof frame?.return?.unit === "string" && Number.isInteger(frame.return.index) && isPlainRecord(frame.locals),
  );
}

/** エクスポートの各キーに対応する型を、既存セーブに手を触れる前に全件検証する。 */
function validEntry(key: string, value: unknown): boolean {
  if (/^slot:(?:\d+|quick|(?:quick|auto):\d+)$/.test(key)) {
    if (!isPlainRecord(value)) return false;
    const slot = value as unknown as Partial<SlotRecord>;
    return slot.version === 1 && typeof slot.date === "string" && typeof slot.title === "string" && validSnapshot(slot.save)
      && [slot.memo, slot.chapter, slot.thumb].every((x) => x === undefined || typeof x === "string")
      && (slot.locked === undefined || typeof slot.locked === "boolean")
      && (slot.playTime === undefined || Number.isFinite(slot.playTime))
      && (slot.log === undefined || (Array.isArray(slot.log) && slot.log.every(isPlainRecord)))
      && (slot.meta === undefined || isPlainRecord(slot.meta))
      && (slot.choices === undefined || (Array.isArray(slot.choices) && slot.choices.every((c) =>
        typeof c?.at === "string" && Number.isInteger(c.log) && validSnapshot(c.save))));
  }
  if (/^(chapter|scene):.+$/.test(key)) return validSnapshot(value);
  switch (key) {
    case "config":
    case "system": return isPlainRecord(value);
    case "read": {
      const valid = (o: unknown, check: (x: unknown) => boolean) =>
        isPlainRecord(o) && Object.values(o).every((list) => Array.isArray(list) && list.every(check));
      return isPlainRecord(value) && value.version === 2
        ? valid(value.pages, (x) => typeof x === "string") && (value.lines === undefined || valid(value.lines, Number.isInteger))
        : valid(value, Number.isInteger);
    }
    case "last-slot": return typeof value === "number" && Number.isInteger(value) && value >= 0;
    case "resume": return typeof value === "string" && /^auto:\d+$/.test(value);
    case "seed-applied": return Array.isArray(value) && value.every((x) => typeof x === "string");
    case "carry-asked": return typeof value === "boolean";
    case "warning-ack":
    case "update-declined": return typeof value === "string";
    default: return false;
  }
}

/** セーブデータ一括エクスポートファイルの JSON スキーマ。 */
export interface SaveBackup {
  format: "liminalia-saves";
  version: 1;
  /** 出力元プロジェクトの ID（異なるプロジェクトのデータは原則インポート不可）。 */
  project: string;
  /** エクスポート実行日時（ISO 8601 文字列）。 */
  date: string;
  /** 保存エントリのマップ（"slot:*" / "system" / "read" / "config" / "last-slot" → 保存 JSON 文字列）。 */
  entries: Record<string, string>;
}

export interface StorageOptions {
  /** 保存データを難読化＋チェックサム保護し、改ざんデータを拒否するか（liminalia.json の saves.protect）。 */
  protect?: boolean;
  /**
   * この端末固有の識別子（デスクトップ版は saves/.device-id から渡す）。
   * 指定すると read と system を端末別シャード（read@<id>、system@<id>）にも書き、
   * Steam Auto-Cloud などのファイル単位クラウド同期で他端末と競合上書きされても和集合で復元する。
   */
  deviceId?: string;
}

export interface ImportAllOptions {
  /** true の場合、既存の既読（read）と解放・実績記録（system）を消去せず和集合でマージする（体験版引き継ぎや複数端末マージ用）。 */
  mergeProgress?: boolean;
}

export class Storage {
  private readonly store: KeyValueStore | null;
  private readonly protect: boolean;
  private readonly deviceId: string | null;

  constructor(
    private readonly projectId: string,
    store?: KeyValueStore | null,
    options: StorageOptions = {},
  ) {
    this.store = store === undefined ? defaultStore() : store;
    this.protect = options.protect ?? false;
    const rawDevice =
      options.deviceId ??
      (store === undefined && typeof window !== "undefined" ? window.liminaliaDesktop?.storage?.deviceId : undefined);
    this.deviceId = normalizeDeviceId(rawDevice);
  }

  private key(name: string): string {
    return `liminalia:${this.projectId}:${name}`;
  }

  /** JSON 文字列を保存形式へエンコードする（protect 有効時は署名付き難読化を施す）。 */
  private encode(json: string): string {
    return this.protect ? seal(json, this.projectId) : json;
  }

  /**
   * 保存文字列を JSON へデコードする。保護形式（lm1:）のデータは復号してチェックサムを検証し、不一致なら null を返す。
   * protect 有効時は未保護の平文データ（直接書き換えられた値）も null として拒否し、protect 無効化後は過去の保護データも復号して読み込む。
   */
  private decode(raw: string): string | null {
    if (raw.startsWith(SEALED)) return unseal(raw, this.projectId);
    return this.protect ? null : raw;
  }

  read<T>(name: string): T | null {
    try {
      const raw = this.store?.getItem(this.key(name)) ?? null;
      const json = raw === null ? null : this.decode(raw);
      return json === null ? null : (JSON.parse(json) as T);
    } catch (e) {
      // 破損または改ざんされたエントリは未保存（null）として扱い、原因をコンソールへ警告出力する
      console.warn(`保存したデータ ${name} を読めません（壊れています）`, e);
      return null;
    }
  }

  write(name: string, value: unknown): boolean {
    if (!this.store) return false;
    try {
      this.store.setItem(this.key(name), this.encode(JSON.stringify(value)));
      return true;
    } catch (e) {
      console.warn(`保存できません: ${name}`, e);
      return false;
    }
  }

  remove(name: string): void {
    try {
      this.store?.removeItem(this.key(name));
    } catch {
      // ストレージからの削除失敗はゲーム進行を妨げないため無視する
    }
  }

  // ---- セーブスロット操作 ----

  loadSlot(slot: SlotId): SlotRecord | null {
    const r = this.read<SlotRecord>(`slot:${slot}`);
    return r && r.version === 1 && r.save && typeof r.date === "string" ? r : null;
  }

  /** スロットへ保存する。ストレージ容量超過時はロールバック差分・選択肢履歴・バックログ・サムネイルの順に段階的に省略して再試行する。 */
  saveSlot(slot: SlotId, record: SlotRecord): boolean {
    // 容量不足時のフォールバック候補を組み立てる（ロールバック差分 → 選択肢履歴 → バックログ → サムネイルの順に削減）
    const attempts: SlotRecord[] = [record];
    if (record.log?.some((e) => e.rewind)) attempts.push({ ...record, log: record.log.map(({ rewind: _, ...e }) => e) });
    const { choices: _, ...lean } = record;
    if (record.choices?.length) attempts.push({ ...lean, ...(attempts.at(-1)!.log ? { log: attempts.at(-1)!.log } : {}) });
    if (record.log?.length) attempts.push({ ...lean, log: [] });
    if (record.thumb) attempts.push({ ...lean, log: [], thumb: "" });
    for (const r of attempts) {
      if (this.write(`slot:${slot}`, r)) {
        if (typeof slot === "number") this.write("last-slot", slot);
        return true;
      }
    }
    return false;
  }

  /** 一覧表示時の生データを比較用に保持する。日時が同じでもメモ変更やロックを検知できる。 */
  slotVersion(slot: SlotId): string | null {
    try {
      return this.store?.getItem(this.key(`slot:${slot}`)) ?? null;
    } catch (e) {
      console.warn("セーブの比較元を読めません", e);
      return null;
    }
  }

  /** 表示時の版を条件に手動操作を確定し、永続化の結果を UI へ返す。 */
  async commitSlot(slot: SlotId, expected: string | null, next: SlotRecord | null, kind: "save" | "edit" | "delete"): Promise<boolean> {
    if (!this.store || this.slotVersion(slot) !== expected) return false;
    if (kind !== "edit" && this.loadSlot(slot)?.locked) return false;
    const key = this.key(`slot:${slot}`);
    const raw = next === null ? null : this.encode(JSON.stringify(next));
    if (!(await commitSaves(this.store, { [key]: expected }, { [key]: raw }))) return false;
    if (kind === "save" && typeof slot === "number") this.write("last-slot", slot);
    return true;
  }

  deleteSlot(slot: SlotId): void {
    this.remove(`slot:${slot}`);
  }

  /** スロットのメモまたは保護ロック状態を更新する（対象スロットが空の場合は false）。 */
  updateSlot(slot: SlotId, patch: { memo?: string; locked?: boolean }): boolean {
    const r = this.loadSlot(slot);
    if (!r) return false;
    const next: SlotRecord = { ...r };
    if (patch.memo !== undefined) {
      if (patch.memo === "") delete next.memo;
      else next.memo = patch.memo;
    }
    if (patch.locked !== undefined) {
      if (patch.locked) next.locked = true;
      else delete next.locked;
    }
    return this.write(`slot:${slot}`, next);
  }

  /**
   * スロットを別スロットへコピーまたは移動（move: true で元スロットを削除）する。移動先がロック保護中の場合は拒否する。
   * 戻り値: "ok" | "locked"（移動先が保護中）| "empty"（コピー元が空）| "failed"（書き込み失敗）。
   */
  async copySlot(
    from: SlotId, to: SlotId, move = false,
    source = this.slotVersion(from), destination = this.slotVersion(to),
  ): Promise<"ok" | "locked" | "empty" | "failed"> {
    const r = this.loadSlot(from);
    if (!r) return "empty";
    if (from === to) return "ok";
    if (this.loadSlot(to)?.locked) return "locked";
    if (!this.store || source !== this.slotVersion(from) || destination !== this.slotVersion(to)) return "failed";
    const copy: SlotRecord = { ...r };
    if (!move) delete copy.locked;
    const fromKey = this.key(`slot:${from}`);
    const toKey = this.key(`slot:${to}`);
    const changes: SaveValues = { [toKey]: this.encode(JSON.stringify(copy)) };
    if (move) changes[fromKey] = null;
    if (!(await commitSaves(this.store, { [fromKey]: source, [toKey]: destination }, changes))) return "failed";
    if (typeof to === "number") this.write("last-slot", to);
    return "ok";
  }

  /** 直近に保存した通常スロット番号を返す（未記録時は null）。 */
  lastSlot(): number | null {
    const n = this.read<number>("last-slot");
    return typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : null;
  }

  /** 通常スロット（0〜count-1）・クイックセーブ（quickCount 枠）・オートセーブ（autoCount 枠）の中で最も新しいスロット ID を返す（無ければ null）。 */
  latestSlot(count: number, autoCount = 0, quickCount = 1): SlotId | null {
    let best: SlotId | null = null;
    let bestTime = -Infinity;
    for (const slot of [...Array.from({ length: count }, (_, i) => i), ...quickSlotIds(quickCount), ...autoSlotIds(autoCount)]) {
      const r = this.loadSlot(slot);
      if (!r) continue;
      const t = Date.parse(r.date) || 0;
      if (best === null || t > bestTime) {
        best = slot;
        bestTime = t;
      }
    }
    return best;
  }

  /**
   * オートセーブを保存する（count 枠を循環使用）。最新のオートセーブと同一シナリオ位置であればその枠を上書きし
   * （バックグラウンド移行の繰り返し等で同一場面が全枠を埋め尽くすのを防ぐため）、異なれば空き枠または最古枠へ書き込む。
   * 保存したスロット ID を返す（枠数 0 または書き込み失敗時は null）。
   */
  saveAuto(count: number, record: SlotRecord): AutoSlotId | null {
    const ids = autoSlotIds(count);
    if (ids.length === 0) return null;
    const found = ids.map((id) => ({ id, r: this.loadSlot(id) }));
    const time = (r: SlotRecord | null) => (r ? Date.parse(r.date) || 0 : -Infinity);
    const newest = found.reduce((a, b) => (time(b.r) > time(a.r) ? b : a));
    let target: AutoSlotId;
    if (newest.r && samePosition(newest.r.save, record.save)) target = newest.id;
    else target = (found.find((f) => !f.r) ?? found.reduce((a, b) => (time(b.r) < time(a.r) ? b : a))).id;
    return this.saveSlot(target, record) ? target : null;
  }

  /** 最新のオートセーブ枠 ID を返す（存在しない場合は null）。 */
  latestAuto(count: number): AutoSlotId | null {
    return this.newest(autoSlotIds(count));
  }

  /**
   * クイックセーブを保存する（count 枠を循環使用）。空き枠またはロック保護されていない最古枠へ書き込む。
   * 保存したスロット ID を返す（書き込み失敗時は null）。
   */
  saveQuick(count: number, record: SlotRecord): QuickSlotId | null {
    const found = quickSlotIds(count).map((id) => ({ id, r: this.loadSlot(id) }));
    const time = (r: SlotRecord | null) => (r ? Date.parse(r.date) || 0 : -Infinity);
    const open = found.filter((f) => !f.r?.locked);
    if (open.length === 0) return null;
    const target = (open.find((f) => !f.r) ?? open.reduce((a, b) => (time(b.r) < time(a.r) ? b : a))).id;
    return this.saveSlot(target, record) ? target : null;
  }

  /** 最新のクイックセーブ枠 ID を返す（存在しない場合は null）。 */
  latestQuick(count: number): QuickSlotId | null {
    return this.newest(quickSlotIds(count));
  }

  /** 指定スロット ID 群の中で保存日時が最も新しいスロット ID を返す。 */
  private newest<T extends SlotId>(ids: readonly T[]): T | null {
    let best: T | null = null;
    let bestTime = -Infinity;
    for (const id of ids) {
      const r = this.loadSlot(id);
      const t = r ? Date.parse(r.date) || 0 : -Infinity;
      if (r && (best === null || t > bestTime)) {
        best = id;
        bestTime = t;
      }
    }
    return best;
  }

  // ---- 一括エクスポート・インポート（バックアップおよび端末間移行） ----

  /** 対象プロジェクトに属するストレージ内の生エントリ（プロジェクト接頭辞を除いたキー名 → 保存文字列）をすべて取得する。 */
  private rawProjectEntries(projectId = this.projectId): Record<string, string> {
    const entries: Record<string, string> = {};
    const prefix = `liminalia:${projectId}:`;
    const store = this.store;
    if (store?.key && typeof store.length === "number") {
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        const v = k?.startsWith(prefix) ? store.getItem(k) : null;
        if (k && v !== null) entries[k.slice(prefix.length)] = v;
      }
    }
    return entries;
  }

  /** 指定接頭辞（"read@" または "system@"）を持つ端末別シャードキーの一覧を返す。 */
  private shardNames(prefix: "read@" | "system@"): string[] {
    return Object.keys(this.rawProjectEntries()).filter((name) => name.startsWith(prefix) && name.length > prefix.length);
  }

  /** 現プロジェクトの全保存データをエクスポート形式にまとめる（端末別シャードは read / system 本体へマージしたうえで出力から除外する）。 */
  exportAll(): SaveBackup {
    const raw = this.rawProjectEntries();
    const entries: Record<string, string> = {};
    let hasReadShard = false;
    let hasSystemShard = false;
    for (const [k, v] of Object.entries(raw)) {
      if (k.startsWith("read@")) {
        hasReadShard = true;
        continue;
      }
      if (k.startsWith("system@")) {
        hasSystemShard = true;
        continue;
      }
      entries[k] = v;
    }
    if (hasReadShard) {
      const mergedRead = this.collectMergedRead();
      if (mergedRead.size > 0 || entries.read !== undefined) entries.read = this.encode(JSON.stringify(mergedRead));
    }
    if (hasSystemShard) {
      const mergedSys = this.collectMergedSystem().merged;
      if (Object.keys(mergedSys).length > 0 || entries.system !== undefined) entries.system = this.encode(JSON.stringify(mergedSys));
    }
    return { format: "liminalia-saves", version: 1, project: this.projectId, date: new Date().toISOString(), entries };
  }

  /** 同一ブラウザストレージ内にある別プロジェクト（体験版など）の保存データをエクスポート形式で取得する（存在しない場合は null）。 */
  foreign(projectId: string): SaveBackup | null {
    const entries = Object.fromEntries(
      Object.entries(this.rawProjectEntries(projectId)).filter(([k]) => !k.startsWith("read@") && !k.startsWith("system@")),
    );
    return Object.keys(entries).some((k) => k.startsWith("slot:")) ? { format: "liminalia-saves", version: 1, project: projectId, date: new Date().toISOString(), entries } : null;
  }

  /**
   * エクスポートされたバックアップデータをインポートする（既定では既存のセーブ・既読・設定を上書きし、options.mergeProgress 指定時は既読と解放記録を和集合マージする）。
   * フォーマット不正や対象外プロジェクトの場合はエラー理由コードを返して変更しない。
   * carryFrom に許可された別プロジェクト（体験版等）のデータは元プロジェクト ID で復号し、現プロジェクト形式で再エンコードして保存する。成功時は null を返す。
   */
  importAll(data: unknown, carryFrom: readonly string[] = [], options: ImportAllOptions = {}): string | null | Promise<string | null> {
    const b = data as Partial<SaveBackup> | null;
    if (!b || b.format !== "liminalia-saves" || b.version !== 1 || !b.entries || typeof b.entries !== "object" || Array.isArray(b.entries)) return "invalid";
    const from = b.project ?? "";
    if (from !== this.projectId && !carryFrom.includes(from)) return "other-project";
    const decodedJson: Record<string, unknown> = {};
    const entries: Record<string, string> = {};
    for (const [k, v] of Object.entries(b.entries)) {
      if (typeof v !== "string") return "invalid";
      if (k.startsWith("read@") || k.startsWith("system@")) continue;
      try {
        // 別プロジェクトからの引き継ぎ時は移行元 ID で保護を解除し、現プロジェクトの保護設定に合わせて再エンコードする
        const json = from === this.projectId ? this.decode(v) : v.startsWith(SEALED) ? unseal(v, from) : v;
        if (json === null) return "invalid";
        const value: unknown = JSON.parse(json);
        if (!validEntry(k, value)) return "invalid";
        decodedJson[k] = value;
        entries[k] = from === this.projectId ? v : this.encode(json);
      } catch {
        // 1件でも復号または JSON パースに失敗したエントリがあればインポート全体を拒否する
        return "invalid";
      }
    }
    if (!Object.keys(entries).length) return "invalid";
    if (!this.store?.key || typeof this.store.length !== "number") return "full";
    if (options.mergeProgress) {
      const mergedRead = this.collectMergedRead();
      if (decodedJson.read !== undefined) mergedRead.union(ReadSet.from(decodedJson.read));
      if (mergedRead.size > 0 || entries.read !== undefined) {
        decodedJson.read = mergedRead.toJSON();
        entries.read = this.encode(JSON.stringify(mergedRead));
      }
      const currentSys = this.collectMergedSystem().merged;
      const importedSys = isPlainRecord(decodedJson.system) ? decodedJson.system : {};
      const mergedSys = mergeSystemVariables(currentSys, importedSys, { preserveMissingCustomKeys: true });
      if (Object.keys(mergedSys).length > 0 || entries.system !== undefined) {
        decodedJson.system = mergedSys;
        entries.system = this.encode(JSON.stringify(mergedSys));
      }
    }
    if (this.deviceId) {
      if (decodedJson.read !== undefined && entries.read !== undefined) {
        entries[`read@${this.deviceId}`] = entries.read;
      }
      if (isPlainRecord(decodedJson.system)) {
        const shard: SystemShard = { __liminaliaShard: 1, updatedAt: Date.now(), system: decodedJson.system };
        entries[`system@${this.deviceId}`] = this.encode(JSON.stringify(shard));
      }
    }
    const before = this.rawProjectEntries();
    const expected: SaveValues = {};
    const changes: SaveValues = {};
    for (const name of new Set([...Object.keys(before), ...Object.keys(entries)])) {
      const key = this.key(name);
      expected[key] = Object.hasOwn(before, name) ? before[name]! : null;
      const next = Object.hasOwn(entries, name) ? entries[name]! : null;
      if (next !== expected[key]) changes[key] = next;
    }
    const result = commitSaves(this.store, expected, changes);
    const problem = (ok: boolean) => ok ? null : "full";
    return typeof result === "boolean" ? problem(result) : result.then(problem);
  }

  // ---- 全セーブ共通（複数端末・複数タブ同期での単調増加マージ保護） ----

  /** 保存されている system と全端末シャード（system@*）を時系列＋単調増加和集合で統合する。 */
  private collectMergedSystem(): { primary: Record<string, Value>; merged: Record<string, Value>; shardNames: string[] } {
    const rawPrimary = this.read<Record<string, Value>>("system");
    const primary = isPlainRecord(rawPrimary) ? rawPrimary : {};
    const shardNames = this.shardNames("system@");
    if (shardNames.length === 0) return { primary, merged: structuredClone(primary), shardNames };
    const shards = shardNames
      .map((name) => {
        const raw = this.read<unknown>(name);
        return parseSystemShard(raw);
      })
      .filter((s): s is { updatedAt: number; system: Record<string, Value> } => s !== null)
      .sort((a, b) => a.updatedAt - b.updatedAt);
    let merged = structuredClone(primary);
    for (const s of shards) {
      merged = mergeSystemVariables(merged, s.system, { preserveMissingCustomKeys: true });
    }
    return { primary, merged, shardNames };
  }

  /** 保存されている read と全端末シャード（read@*）を和集合で統合する。 */
  private collectMergedRead(): ReadSet {
    const merged = ReadSet.from(this.read("read"));
    for (const name of this.shardNames("read@")) {
      merged.union(ReadSet.from(this.read(name)));
    }
    merged.dirty = false;
    return merged;
  }

  loadSystemVariables(): Record<string, Value> {
    const { primary, merged, shardNames } = this.collectMergedSystem();
    if (shardNames.length > 0 && JSON.stringify(primary) !== JSON.stringify(merged)) {
      this.write("system", merged);
      if (this.deviceId) {
        const shard: SystemShard = { __liminaliaShard: 1, updatedAt: Date.now(), system: merged };
        this.write(`system@${this.deviceId}`, shard);
      }
    }
    return merged;
  }

  saveSystemVariables(system: Record<string, Value>): void {
    const stored = this.collectMergedSystem().merged;
    const merged = mergeSystemVariables(stored, system, { preserveMissingCustomKeys: false });
    // 別タブやクラウド同期で増えていた単調増加の解放・実績をメモリ上の system にも反映する
    for (const key of ALL_MONOTONIC_SYSTEM_KEYS) {
      if (Object.hasOwn(merged, key)) {
        system[key] = structuredClone(merged[key]!);
      }
    }
    this.write("system", merged);
    if (this.deviceId) {
      const shard: SystemShard = { __liminaliaShard: 1, updatedAt: Date.now(), system: merged };
      this.write(`system@${this.deviceId}`, shard);
    }
  }

  loadReadSet(): ReadSet {
    const primary = ReadSet.from(this.read("read"));
    const shardNames = this.shardNames("read@");
    if (shardNames.length === 0) return primary;
    const merged = ReadSet.from(primary.toJSON());
    for (const name of shardNames) {
      merged.union(ReadSet.from(this.read(name)));
    }
    if (!primary.containsAll(merged)) {
      this.write("read", merged);
      if (this.deviceId) this.write(`read@${this.deviceId}`, merged);
    }
    merged.dirty = false;
    return merged;
  }

  saveReadSet(set: ReadSet): void {
    const stored = this.collectMergedRead();
    set.union(stored, true);
    const ok = this.write("read", set);
    if (this.deviceId) this.write(`read@${this.deviceId}`, set);
    if (ok) set.dirty = false;
  }

  /** 環境設定を読み込む（未保存時はプロジェクト初期設定 base にフォールバック）。 */
  loadSettings(base?: Settings): Settings {
    return normalizeSettings(this.read("config"), base);
  }

  saveSettings(settings: Settings): void {
    this.write("config", settings);
  }
}

/** 2つのセーブデータが同一の再開位置（ユニット・コマンド位置・コールスタック深さ）を指しているか判定する。 */
function samePosition(a: SaveData, b: SaveData): boolean {
  return a.position.unit === b.position.unit && a.position.index === b.position.index && a.callStack.length === b.callStack.length;
}

interface SystemShard {
  __liminaliaShard: 1;
  updatedAt: number;
  system: Record<string, Value>;
}

const FORBIDDEN_SYSTEM_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ENDINGS_SYSTEM_KEY = "@endings";
const MONOTONIC_TRUTHY_KEYS = new Set([
  "cg_unlocked",
  "replay_unlocked",
  "bgm_heard",
  "glossary_unlocked",
  "chapters_unlocked",
  "movies_seen",
  "movies_watched",
  "archive_unlocked",
  ENDINGS_SYSTEM_KEY,
]);
const ALL_MONOTONIC_SYSTEM_KEYS: readonly string[] = [
  ...MONOTONIC_TRUTHY_KEYS,
  "sprites_seen",
  "achievements",
  "achievement_progress",
];

function normalizeDeviceId(raw: string | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return /^[A-Za-z0-9_-]{1,64}$/.test(trimmed) ? trimmed : null;
}

function isPlainRecord(value: unknown): value is Record<string, Value> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseSystemShard(raw: unknown): { updatedAt: number; system: Record<string, Value> } | null {
  if (!isPlainRecord(raw)) return null;
  if (raw.__liminaliaShard === 1 && isPlainRecord(raw.system)) {
    const updatedAt = typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0;
    return { updatedAt, system: raw.system };
  }
  return { updatedAt: 0, system: raw };
}

function mergeTruthyMap(a: Value | undefined, b: Value | undefined): Record<string, Value> {
  const out: Record<string, Value> = {};
  if (isPlainRecord(a)) {
    for (const [k, v] of Object.entries(a)) {
      if (!FORBIDDEN_SYSTEM_KEYS.has(k) && v) out[k] = structuredClone(v);
    }
  }
  if (isPlainRecord(b)) {
    for (const [k, v] of Object.entries(b)) {
      if (!FORBIDDEN_SYSTEM_KEYS.has(k) && v) out[k] = structuredClone(v);
    }
  }
  return out;
}

function mergeNestedTruthyRecords(a: Value | undefined, b: Value | undefined): Record<string, Value> {
  const out: Record<string, Value> = {};
  const ra = isPlainRecord(a) ? a : {};
  const rb = isPlainRecord(b) ? b : {};
  for (const k of new Set([...Object.keys(ra), ...Object.keys(rb)])) {
    if (FORBIDDEN_SYSTEM_KEYS.has(k)) continue;
    const va = Object.hasOwn(ra, k) ? ra[k] : undefined;
    const vb = Object.hasOwn(rb, k) ? rb[k] : undefined;
    if (isPlainRecord(va) || isPlainRecord(vb)) {
      out[k] = mergeNestedTruthyRecords(va, vb);
    } else if (vb) {
      out[k] = structuredClone(vb);
    } else if (va) {
      out[k] = structuredClone(va);
    }
  }
  return out;
}

function mergeAchievementsMap(a: Value | undefined, b: Value | undefined): Record<string, Value> {
  const out: Record<string, Value> = {};
  const ra = isPlainRecord(a) ? a : {};
  const rb = isPlainRecord(b) ? b : {};
  for (const k of new Set([...Object.keys(ra), ...Object.keys(rb)])) {
    if (FORBIDDEN_SYSTEM_KEYS.has(k)) continue;
    const va = Object.hasOwn(ra, k) ? ra[k] : undefined;
    const vb = Object.hasOwn(rb, k) ? rb[k] : undefined;
    if (!va && !vb) continue;
    if (typeof va === "string" && typeof vb === "string") {
      const ta = Date.parse(va);
      const tb = Date.parse(vb);
      if (!Number.isNaN(ta) && !Number.isNaN(tb)) {
        out[k] = ta <= tb ? va : vb;
        continue;
      }
    }
    if (typeof va === "string" && va !== "") out[k] = va;
    else if (typeof vb === "string" && vb !== "") out[k] = vb;
    else out[k] = structuredClone((vb || va)!);
  }
  return out;
}

function mergeProgressMap(a: Value | undefined, b: Value | undefined): Record<string, Value> {
  const out: Record<string, Value> = {};
  const ra = isPlainRecord(a) ? a : {};
  const rb = isPlainRecord(b) ? b : {};
  for (const k of new Set([...Object.keys(ra), ...Object.keys(rb)])) {
    if (FORBIDDEN_SYSTEM_KEYS.has(k)) continue;
    const va = Object.hasOwn(ra, k) ? ra[k] : undefined;
    const vb = Object.hasOwn(rb, k) ? rb[k] : undefined;
    const na = typeof va === "number" && Number.isFinite(va) ? va : null;
    const nb = typeof vb === "number" && Number.isFinite(vb) ? vb : null;
    if (na !== null && nb !== null) out[k] = Math.max(na, nb);
    else if (nb !== null) out[k] = nb;
    else if (na !== null) out[k] = na;
  }
  return out;
}

/**
 * 全セーブ共通の変数（system）をマージする。
 * CG・回想・BGM・用語集・章・動画・立ち絵差分・図鑑・結末（@endings）・実績は常に単調増加の和集合（進捗数は最大値、解除日時は早い方）で保護する。
 */
export function mergeSystemVariables(
  older: Record<string, Value>,
  newer: Record<string, Value>,
  options: { preserveMissingCustomKeys?: boolean } = {},
): Record<string, Value> {
  const preserveMissing = options.preserveMissingCustomKeys ?? true;
  const out: Record<string, Value> = {};
  if (preserveMissing) {
    for (const [k, v] of Object.entries(older)) {
      if (!FORBIDDEN_SYSTEM_KEYS.has(k) && !ALL_MONOTONIC_SYSTEM_KEYS.includes(k)) {
        out[k] = structuredClone(v);
      }
    }
  }
  for (const [k, v] of Object.entries(newer)) {
    if (!FORBIDDEN_SYSTEM_KEYS.has(k) && !ALL_MONOTONIC_SYSTEM_KEYS.includes(k)) {
      out[k] = structuredClone(v);
    }
  }
  for (const k of MONOTONIC_TRUTHY_KEYS) {
    if (Object.hasOwn(older, k) || Object.hasOwn(newer, k)) {
      out[k] = mergeTruthyMap(older[k], newer[k]);
    }
  }
  if (Object.hasOwn(older, "sprites_seen") || Object.hasOwn(newer, "sprites_seen")) {
    out.sprites_seen = mergeNestedTruthyRecords(older.sprites_seen, newer.sprites_seen);
  }
  if (Object.hasOwn(older, "achievements") || Object.hasOwn(newer, "achievements")) {
    out.achievements = mergeAchievementsMap(older.achievements, newer.achievements);
  }
  if (Object.hasOwn(older, "achievement_progress") || Object.hasOwn(newer, "achievement_progress")) {
    out.achievement_progress = mergeProgressMap(older.achievement_progress, newer.achievement_progress);
  }
  return out;
}

/** 保護データの先頭プレフィックス（"lm1:<チェックサム>:<Base64ペイロード>" 形式）。 */
const SEALED = "lm1:";

/** JSON 文字列をプロジェクト ID 由来のストリームで難読化して Base64 化し、元 JSON のチェックサムを付与する。 */
export function seal(json: string, projectId: string): string {
  const bytes = mix(new TextEncoder().encode(json), projectId);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `${SEALED}${checksum(json, projectId)}:${btoa(bin)}`;
}

/** 保護データを復号してチェックサムを検証する（形式不正またはチェックサム不一致時は null）。 */
export function unseal(raw: string, projectId: string): string | null {
  const rest = raw.slice(SEALED.length);
  const at = rest.indexOf(":");
  if (at < 0) return null;
  try {
    const bin = atob(rest.slice(at + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const json = new TextDecoder().decode(mix(bytes, projectId));
    return checksum(json, projectId) === rest.slice(0, at) ? json : null;
  } catch {
    // Base64 デコードや UTF-8 復元に失敗した場合は改ざん・破損データとして null を返す
    return null;
  }
}

/** プロジェクト ID から派生させた擬似乱数バイト列との XOR で難読化・復号を行う（対称変換）。 */
function mix(bytes: Uint8Array, projectId: string): Uint8Array {
  const out = new Uint8Array(bytes.length);
  // プロジェクト ID のチェックサムをシードとした xorshift32
  let x = Number.parseInt(checksum(projectId, "liminalia").slice(0, 8), 36) >>> 0 || 0x9e3779b9;
  for (let i = 0; i < bytes.length; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out[i] = bytes[i]! ^ (x & 0xff);
  }
  return out;
}

/** 文字列の非暗号学的チェックサム（cyrb53 ハッシュ）を 36 進文字列で算出する。 */
function checksum(text: string, salt: string): string {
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

/**
 * モバイルアプリ版が WebView に公開するネイティブファイル保存ブリッジ（packages/cli の mobile/android.ts・ios.ts）。
 * load() は全エントリの JSON 文字列を返し、set() は Android では失敗時に false を返す（iOS は非同期書き込み）。
 * previous は旧バージョンが使用していたストレージ種別（iOS の移行対象は "indexeddb"）。
 */
interface NativeSaves {
  load(): string;
  set(key: string, value: string): boolean | Promise<boolean>;
  remove(key: string): boolean | Promise<boolean>;
  replace?(expectedJson: string, changesJson: string): boolean | Promise<boolean>;
  refresh?(): Promise<void>;
  previous?: string;
}

/** 旧ストレージからネイティブファイルへの移行完了を示すマーカーキー（プロジェクト別の "liminalia:*" とは独立したストア管理キー）。 */
const CARRIED = "liminalia-store:carried";

function nativeSaves(): NativeSaves | null {
  return typeof window === "undefined" ? null : ((window as unknown as { LiminaliaSaves?: NativeSaves }).LiminaliaSaves ?? null);
}

/** アプリ起動時に prepareSaveStore() で初期化された IndexedDB ストアインスタンス。 */
let indexed: IndexedStore | null = null;
/** iOS の初期読込に失敗した場合、空のキャッシュで既存ファイルを上書きさせない。 */
let unavailableNative: NativeSaves | null = null;

/**
 * Studio の「ゲームの画面」プレビュー（開発サーバー専用の screen-preview/run.ts）が注入するインメモリストア。
 * 設定されている間はプレイヤーの実セーブ領域（IndexedDB / localStorage / ネイティブファイル）への読み書きを一切行わない。
 */
let memory: KeyValueStore | null = null;

/** 保存先をインメモリストアへ切り替える（prepareSaveStore およびシステム画面初期化より前に呼び出すこと）。 */
export function useMemorySaveStore(store: KeyValueStore): void {
  memory = store;
}

/** デスクトップ版またはモバイルアプリ版のネイティブ保存ブリッジが存在するか判定する（存在する場合は IndexedDB を使用しない）。 */
function hasNativeStore(): boolean {
  if (typeof window === "undefined") return false;
  return !!window.liminaliaDesktop?.storage || !!(window as unknown as { LiminaliaSaves?: NativeSaves }).LiminaliaSaves;
}

/**
 * Web ブラウザ版（および旧 iOS 版移行時）の IndexedDB セーブストアを初期化し、対象プロジェクト（および引き継ぎ元プロジェクト）のデータをプリロードする。
 * Storage インスタンス生成前に main.ts から1回呼び出す。ネイティブ保存先がある環境や IndexedDB 非対応環境では何もしない（localStorage 等を使用）。
 */
export async function prepareSaveStore(projectIds: readonly string[]): Promise<void> {
  if (indexed || memory) return;
  if (NATIVE_SAVES && hasNativeStore()) return carryIndexedToNative(projectIds);
  try {
    indexed = await openBrowserIndexedStore(projectIds.map((id) => `liminalia:${id}:`));
  } catch (e) {
    console.warn("IndexedDB を開けません。localStorage に保存します", e);
    indexed = null;
  }
}

/**
 * iOS アプリ版で保存先がネイティブファイルへ移行した後の初回起動時に、旧バージョンの WKWebView IndexedDB からデータを引き継ぐ。
 * 移行完了後に CARRIED マーカーを記録して2回目以降はスキップする（IndexedDB 側の元データは削除しない）。失敗時は次回起動時に再試行する。
 */
async function carryIndexedToNative(projectIds: readonly string[]): Promise<void> {
  const native = nativeSaves();
  if (native?.previous !== "indexeddb") return;
  let current: Record<string, string>;
  unavailableNative = native;
  try {
    await native.refresh?.();
    current = JSON.parse(native.load()) as Record<string, string>;
    if (!isPlainRecord(current) || Object.values(current).some((value) => typeof value !== "string")) return;
    unavailableNative = null;
  } catch (e) {
    console.warn("アプリのセーブを読めません。上書きを防ぐため保存を停止します", e);
    return;
  }
  if (current[CARRIED] !== undefined) return;
  try {
    const old = await openBrowserIndexedStore(projectIds.map((id) => `liminalia:${id}:`));
    if (!old) return;
    for (let i = 0; i < old.length; i++) {
      const k = old.key(i);
      const v = k === null ? null : old.getItem(k);
      if (k && v !== null && current[k] === undefined && (await native.set(k, v)) !== true) return;
    }
    if ((await native.set(CARRIED, new Date().toISOString())) !== true) return;
  } catch (e) {
    console.warn("以前のバージョンのセーブ（IndexedDB）を読めません。次の起動でもう一度移行します", e);
    return;
  }
}

/** 保留中の非同期セーブ書き込み（IndexedDB およびデスクトップ版のファイル書き込み）がすべて完了するまで待機する。 */
export function flushSaveStore(): Promise<void> {
  if (!indexed && fileWrites.size === 0) return Promise.resolve();
  return Promise.all([indexed?.flush(), ...fileWrites]).then(() => undefined);
}

/**
 * 非同期セーブ書き込み（IndexedDB の容量不足やデスクトップ版のファイル書き込み失敗など）のエラー通知リスナーを設定する。
 */
export function onSaveStoreError(listener: ((error: unknown) => void) | null): void {
  if (indexed) indexed.onError = listener;
  if (unavailableNative) listener?.(new Error("アプリのセーブを読み込めませんでした"));
  fileError = listener;
}

/** デスクトップ版で現在実行中のファイル書き込み Promise 集合。 */
const fileWrites = new Set<Promise<void>>();
/** デスクトップ版のファイル書き込み失敗時に呼び出すエラーリスナー（onSaveStoreError で登録）。 */
let fileError: ((error: unknown) => void) | null = null;
/** 直近にファイル書き込みエラーを通知した時刻（連続失敗時のトースト重複表示を抑止するため）。 */
let fileErrorAt = -Infinity;

/** デスクトップ版のメインプロセスから返された書き込み結果 Promise を監視し、失敗時にエラーリスナーへ通知する。 */
function trackFileWrite(result: unknown): void {
  if (!result || typeof (result as PromiseLike<unknown>).then !== "function") return;
  const fail = (error: unknown) => {
    const now = Date.now();
    if (now - fileErrorAt < 2000) return;
    fileErrorAt = now;
    console.warn("セーブのファイルを書けません", error);
    fileError?.(error);
  };
  const p: Promise<void> = Promise.resolve(result as PromiseLike<DesktopWriteResult | boolean | void>)
    .then(
      (r) => {
        if (r === false || (r && typeof r === "object" && r.ok === false)) fail(r);
      },
      fail,
    )
    .finally(() => fileWrites.delete(p));
  fileWrites.add(p);
}

/**
 * 現在のセーブストアを開発・自動テスト用フック（window.__liminalia.saves）から直接操作するためのデバッグ API を返す。
 * キーは "liminalia:<プロジェクトID>:..." のフルキー形式。ストレージ利用不可時は null。
 */
export function saveStoreTools(): { entries(prefix?: string): Record<string, string>; set(key: string, value: string): void; remove(key: string): void; clear(prefix?: string): void } | null {
  const store = defaultStore();
  if (!store) return null;
  const keys = (prefix: string) => {
    const out: string[] = [];
    for (let i = 0; store.key && i < (store.length ?? 0); i++) {
      const k = store.key(i);
      if (k?.startsWith(prefix)) out.push(k);
    }
    return out;
  };
  return {
    entries: (prefix = "liminalia:") => Object.fromEntries(keys(prefix).flatMap((k) => (store.getItem(k) === null ? [] : [[k, store.getItem(k)!]]))),
    set: (k, v) => store.setItem(k, v),
    remove: (k) => store.removeItem(k),
    clear: (prefix = "liminalia:") => {
      for (const k of keys(prefix)) store.removeItem(k);
    },
  };
}

function defaultStore(): KeyValueStore | null {
  if (memory) return memory;
  if (NATIVE_SAVES && hasNativeStore()) return nativeStore();
  if (indexed) return indexed;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    // ブラウザ設定でサイトデータ保存が禁止されている環境等では永続化なしで動作させる
    return null;
  }
}

function nativeStore(): KeyValueStore | null {
  const native = nativeSaves();
  if (native && native === unavailableNative) return null;
  const files =
    typeof window === "undefined"
      ? undefined
      : (window.liminaliaDesktop?.storage ??
        (native
          ? {
              load: () => {
                try {
                  return JSON.parse(native.load()) as Record<string, string>;
                } catch (e) {
                  // ネイティブセーブファイルの JSON が破損している場合は警告を出して空状態から開始する
                  console.warn("アプリのファイルのセーブを読めません（壊れています）", e);
                  return {};
                }
              },
              set: (k: string, v: string) => native.set(k, v),
              remove: (k: string) => native.remove(k),
              ...(native.replace ? { replace: (expected: SaveValues, changes: SaveValues) => native.replace!(JSON.stringify(expected), JSON.stringify(changes)) } : {}),
            }
          : undefined));
  return files ? fileStore(files) : null;
}

/** デスクトップ版およびモバイルアプリ版で共有するインメモリキャッシュ付きファイルストアインスタンス。 */
let shared: KeyValueStore | null = null;

/**
 * デスクトップ版（saves/ 配下の個別ファイル、Steam Auto-Cloud 対応）およびモバイルアプリ版（ネイティブファイル）用の KeyValueStore アダプタ。
 * 初回利用時に旧バージョンの localStorage データがあれば移行する。同期書き込みが false を返した場合は例外を送出して保存失敗を通知させる。
 */
function fileStore(files: {
  load(): Record<string, string>;
  set(key: string, value: string): boolean | void | PromiseLike<unknown>;
  remove(key: string): boolean | void | PromiseLike<unknown>;
  replace?(expected: SaveValues, changes: SaveValues): boolean | PromiseLike<boolean | DesktopWriteResult>;
}): KeyValueStore {
  if (shared) return shared;
  const map = new SaveCache(Object.entries(files.load()).filter(([k]) => k !== CARRIED));
  if (map.size === 0) {
    try {
      const ls = globalThis.localStorage;
      for (let i = 0; ls && i < ls.length; i++) {
        const k = ls.key(i);
        const v = k?.startsWith("liminalia:") ? ls.getItem(k) : null;
        if (k && v !== null) {
          map.set(k, v);
          trackFileWrite(files.set(k, v));
        }
      }
    } catch {
      // 旧 localStorage からの読み取りに失敗しても新規ストアとして継続する
    }
  }
  shared = {
    async commit(expected, changes) {
      // 未確認の旧シェルで破壊的操作はしない。先行する書き込みは IPC と同じ順序で直列化する。
      if (!files.replace) return false;
      await flushSaveStore();
      if (Object.entries(expected).some(([key, value]) => (map.get(key) ?? null) !== value)) return false;
      const result = Promise.resolve(files.replace(expected, changes));
      trackFileWrite(result);
      const ack = await result;
      if (ack !== true && (!ack || !ack.ok)) {
        if (ack && ack.code === "CONFLICT") {
          const current = files.load();
          for (const key of Object.keys(expected)) {
            if ((map.get(key) ?? null) === expected[key]) map.apply(key, current[key] ?? null);
          }
        }
        return false;
      }
      for (const [key, value] of Object.entries(changes)) {
        if ((map.get(key) ?? null) === expected[key]) map.apply(key, value);
      }
      return true;
    },
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      // モバイルアプリ（Android）は同期失敗時に false を返し、デスクトップ版は書き込み結果の Promise を返す（非同期失敗は trackFileWrite で通知）
      const written = files.set(k, v);
      if (written === false) throw new Error(`保存先に書けません: ${k}`);
      map.set(k, v);
      trackFileWrite(written);
    },
    removeItem: (k) => {
      const removed = files.remove(k);
      if (removed === false) throw new Error("セーブを削除できません");
      map.delete(k);
      trackFileWrite(removed);
    },
    get length() {
      return map.size;
    },
    key: (i) => map.key(i),
  };
  return shared;
}
