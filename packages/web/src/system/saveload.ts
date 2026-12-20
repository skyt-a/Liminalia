import { autoSlotIds, isAutoSlot, isQuickSlot, quickSlotIds, type SlotId, type SlotRecord, type Storage } from "./storage.ts";
import { formatDate, TEXT } from "./strings.ts";
import type { ScreenTemplates, TemplateItem } from "./template.ts";

/** スロット一覧の構成定数。1ページあたり PAGE_SIZE 枠 × ページ数（既定は PAGE_COUNT ページ、liminalia.json の ui.saveSlots で変更可能）。 */
export const PAGE_SIZE = 8;
export const PAGE_COUNT = 6;
export const SLOT_COUNT = PAGE_SIZE * PAGE_COUNT;

/** 確認ダイアログ等に表示するスロットの人間向け名称を返す。 */
export function slotName(slot: SlotId): string {
  if (isAutoSlot(slot)) return TEXT.saveload.autoName;
  if (slot === "quick") return TEXT.saveload.quickName;
  if (isQuickSlot(slot)) return TEXT.saveload.quickSlot(Number(slot.slice(6)) + 1);
  return TEXT.saveload.slot(slot + 1);
}

/** 表示中のページ識別子（ロードモードでは番号ページのほかに "quick" と "auto" ページも選択可能）。 */
type Page = "quick" | "auto" | number;

export interface SaveLoadOptions {
  mode: "save" | "load";
  storage: Storage;
  /** セーブ実行コールバック。指定スロットへの保存に成功したら true を返す。 */
  save(slot: number, expected: string | null): boolean | Promise<boolean>;
  /** ロード実行コールバック。指定スロットからプレイを再開する（画面のクローズは呼び出し側で行う）。 */
  load(slot: SlotId): void;
  /** ロード実行前に確認ダイアログを表示するか（ゲーム本編中は現在の未保存進行が失われるため true）。 */
  confirmLoad: boolean;
  /** 通常セーブスロットの総数（PAGE_SIZE の倍数。既定値: SLOT_COUNT）。 */
  slots?: number;
  /** オートセーブ枠の数（ロード画面でのみ専用ページを表示。0 の場合は非表示）。 */
  autoSlots?: number;
  /** クイックセーブ枠の数（ロード画面の「Q」ページに更新日時の新しい順で並べる。既定値: 1）。 */
  quickSlots?: number;
  ask(message: string, kind?: string): Promise<boolean>;
  notify(message: string): void;
  close(): void;
  /**
   * 画面内でセーブモードとロードモードを切り替えるコールバック（data-role="mode-save" / "mode-load" ボタンを有効化）。
   * 未指定の場合はモード切り替えボタンを非表示にする（タイトル画面からロードを開いた場合など）。
   */
  switchMode?: ((mode: "save" | "load") => void) | undefined;
}

/**
 * セーブ／ロード画面を画面テンプレート（標準または ui.templates.saveload）から生成する。
 * ページ切り替え（ロード時はオートセーブ・クイックセーブタブを含む）と、サムネイル・日時・冒頭本文・メモ付きのスロット一覧を表示する。
 * 既存データの上書きセーブおよびゲーム中のロード時は確認ダイアログを表示する。
 * 保存済みの番号付きスロットにはメモ編集・ロック保護・コピー・移動・削除ボタンを提供し、保護中のスロットは上書き・削除・移動先にできない。
 * コピー・移動選択時はページをまたいで移動先スロットを選択でき、更新時はリスト内の同一インデックスにフォーカスを維持したまま再描画する。
 * カスタムスクリプト（ui/screens/saveload/saveload.js）があれば実行し、クローズ時は dispose() で破棄する。
 */
export function createSaveLoad(templates: ScreenTemplates, o: SaveLoadOptions): { el: HTMLElement; dispose(): void } {
  const isSave = o.mode === "save";
  const T = TEXT.saveload;

  // ロードモードでは "auto"（オートセーブ）と "quick"（クイックセーブ）のタブを先頭に配置する
  const slotCount = o.slots ?? SLOT_COUNT;
  const autoCount = isSave ? 0 : (o.autoSlots ?? 0);
  const quickCount = Math.max(1, o.quickSlots ?? 1);
  const pages: Page[] = [...(autoCount > 0 ? ["auto" as const] : []), ...(isSave ? [] : ["quick" as const]), ...Array.from({ length: Math.ceil(slotCount / PAGE_SIZE) }, (_, i) => i)];
  let page: Page = initialPage();
  let busy = false;
  /** コピーまたは移動の対象先スロット選択モードの状態（選択中でなければ null）。 */
  let picking: { from: number; move: boolean; source: string | null } | null = null;

  function initialPage(): Page {
    const slot = isSave ? o.storage.lastSlot() : o.storage.latestSlot(slotCount, autoCount, quickCount);
    if (slot !== null && isQuickSlot(slot)) return "quick";
    if (slot !== null && isAutoSlot(slot)) return "auto";
    return slot !== null && slot < slotCount ? Math.floor(slot / PAGE_SIZE) : 0;
  }

  /** オートセーブ・クイックセーブのスロット ID 配列を更新日時の新しい順にソートする（空スロットは末尾）。 */
  function newestFirst(ids: SlotId[]): SlotId[] {
    const time = (id: SlotId) => {
      const r = o.storage.loadSlot(id);
      return r ? Date.parse(r.date) || 0 : -Infinity;
    };
    return ids.sort((a, b) => time(b) - time(a));
  }

  const tabs = (): TemplateItem[] =>
    pages.map((p) => ({
      fields: { label: p === "quick" ? T.quickTab : p === "auto" ? T.autoTab : T.page(p + 1), current: String(p === page), spoken: p === "auto" ? T.autoName : undefined },
      roles: {
        page: () => {
          page = p;
          render();
        },
      },
      state: { current: p === page },
    }));

  const banner = (): TemplateItem[] =>
    picking
      ? [
          {
            fields: { message: picking.move ? T.pickMove(slotName(picking.from)) : T.pickCopy(slotName(picking.from)) },
            roles: {
              cancel: () => {
                picking = null;
                render();
              },
            },
          },
        ]
      : [];

  const slots = (): SlotId[] => (page === "quick" ? newestFirst(quickSlotIds(quickCount)) : page === "auto" ? newestFirst(autoSlotIds(autoCount)) : Array.from({ length: PAGE_SIZE }, (_, i) => (page as number) * PAGE_SIZE + i));

  /** 単一スロット分のテンプレート描画データとアクションハンドラを生成する。 */
  function card(slot: SlotId): TemplateItem {
    const version = o.storage.slotVersion(slot);
    const record = o.storage.loadSlot(slot);
    const numbered = typeof slot === "number";
    const locked = !!record?.locked;
    const tool = (run: () => void | Promise<void>) => () => {
      if (!busy) void run();
    };
    return {
      fields: {
        name: slotName(slot),
        date: record ? formatDate(record.date) : "",
        chapter: record?.chapter ?? "",
        time: record?.playTime !== undefined ? T.playTime(record.playTime) : "",
        text: record ? record.title || T.noText : T.empty,
        memo: record?.memo ?? "",
        thumb: record?.thumb ?? "",
        protect: locked ? T.unlock : T.lock,
      },
      // チャプター名とプレイ時間（旧バージョンのセーブデータには存在しない場合がある）
      show: { sub: !!record && (!!record.chapter || record.playTime !== undefined), locked, tools: !!record && !picking },
      roles: {
        pick: () => void (picking ? place(slot as number, record, version) : choose(slot, record, version)),
        memo: numbered ? tool(() => editMemo(slot, record!, version)) : null,
        protect: numbered
          ? tool(async () => {
              if (!record) return;
              const next = { ...record };
              if (locked) delete next.locked;
              else next.locked = true;
              await edit(slot, version, next);
            })
          : null,
        copy: numbered
          ? tool(() => {
              picking = { from: slot, source: version, move: false };
              render();
            })
          : null,
        move: numbered
          ? tool(() => {
              picking = { from: slot, source: version, move: true };
              render();
            })
          : null,
        delete: tool(async () => {
          busy = true;
          try {
            if (!(await o.ask(TEXT.confirm.delete(slotName(slot)), "delete"))) return;
            const removed = await o.storage.commitSlot(slot, version, null, "delete");
            o.notify(removed ? TEXT.toast.deleted : TEXT.toast.saveFailed);
            render();
          } finally {
            busy = false;
          }
        }),
      },
      // コピー・移動先選択中は、移動元自身とロック保護中スロット以外のすべての番号スロット（空きスロットを含む）を選択可能にする
      disabled: { pick: picking ? !numbered || slot === picking.from || locked : !isSave && !record, delete: locked },
      state: { empty: !record, protected: locked, source: !!picking && picking.from === slot },
    };
  }

  const view = templates.screen("saveload", {
    fields: { heading: isSave ? T.save : T.load },
    roles: {
      close: o.close,
      // 現在選択中のモードボタンは何もしない（アクティブ状態スタイルはルート要素の lm-save / lm-load クラスから適用される）
      "mode-save": o.switchMode ? () => (isSave ? undefined : o.switchMode!("save")) : null,
      "mode-load": o.switchMode ? () => (isSave ? o.switchMode!("load") : undefined) : null,
    },
    lists: { pages: tabs(), banner: banner(), slots: slots().map(card) },
  });
  const root = view.el;
  root.classList.add(`lm-${o.mode}`);
  let ids = slots();
  mark();

  /** 既存 CSS との互換性のため各スロットボタンに状態クラス（lm-empty / is-locked / is-source）を付与する。 */
  function mark(): void {
    view.items("slots").forEach((row, i) => {
      const record = o.storage.loadSlot(ids[i]!);
      const b = row.matches("[data-role=pick]") ? row : row.querySelector<HTMLElement>("[data-role=pick]");
      if (!b) return;
      b.classList.toggle("lm-empty", !record);
      b.classList.toggle("is-locked", !!record?.locked);
      b.classList.toggle("is-source", !!picking && picking.from === ids[i]);
    });
  }

  function render(): void {
    ids = slots();
    view.list("pages", tabs());
    view.list("banner", banner());
    view.list("slots", ids.map(card));
    mark();
  }

  async function edit(slot: SlotId, version: string | null, next: SlotRecord): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      if (!(await o.storage.commitSlot(slot, version, next, "edit"))) o.notify(TEXT.toast.saveFailed);
      render();
    } finally {
      busy = false;
    }
  }

  /** スロットのメモ編集欄をインライン表示する（Enter で保存、Esc でキャンセル）。 */
  function editMemo(slot: number, record: SlotRecord, version: string | null): void {
    const row = view.items("slots")[ids.indexOf(slot)];
    if (!row) return;
    const made = templates.render("saveload", "memo", { fields: { memo: record.memo ?? "", placeholder: T.memoPlaceholder, label: T.memo } }).el;
    const input = made instanceof HTMLInputElement ? made : made.querySelector("input");
    if (!input) return;
    // 入力欄でのクリックやキー入力が親スロットの選択やモーダルショートカットへ伝播しないよう遮断する
    for (const type of ["click", "pointerdown", "keydown", "keyup"]) input.addEventListener(type, (e) => e.stopPropagation());
    let done = false;
    const finish = (save: boolean) => {
      if (done) return;
      done = true;
      if (!save) return render();
      const next: SlotRecord = { ...record, memo: input.value.trim() };
      if (!next.memo) delete next.memo;
      void edit(slot, version, next);
    };
    input.addEventListener("keydown", (e) => {
      // 確定時にスロット一覧を再描画して該当スロットへフォーカスを戻すため、同じ Enter キーでスロット決定が発火しないよう preventDefault する
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        finish(true);
      }
      if (e.key === "Escape") finish(false);
    });
    input.addEventListener("blur", () => finish(true));
    (row.querySelector("[data-if=tools]") ?? row.querySelector("[data-role=memo]"))?.replaceWith(made);
    input.focus();
  }

  /** コピー・移動先スロットが選択された際の処理。保存済みスロットへの上書き時は確認ダイアログを表示する。 */
  async function place(to: number, record: SlotRecord | null, version: string | null): Promise<void> {
    if (!picking || busy) return;
    const { from, move, source } = picking;
    busy = true;
    try {
      if (record && !(await o.ask(TEXT.confirm.overwrite(slotName(to)), "overwrite"))) return;
      const r = await o.storage.copySlot(from, to, move, source, version);
      o.notify(r === "ok" ? (move ? TEXT.toast.moved : TEXT.toast.copied) : r === "locked" ? TEXT.toast.lockedSlot : TEXT.toast.saveFailed);
      picking = null;
      render();
    } finally {
      busy = false;
    }
  }

  async function choose(slot: SlotId, record: SlotRecord | null, version: string | null): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      if (isSave) {
        if (typeof slot !== "number") return;
        if (record?.locked) {
          o.notify(TEXT.toast.lockedSlot);
          return;
        }
        if (record && !(await o.ask(TEXT.confirm.overwrite(slotName(slot)), "overwrite"))) return;
        o.notify((await o.save(slot, version)) ? TEXT.toast.saved : TEXT.toast.saveFailed);
        render();
        return;
      }
      if (!record) return;
      if (o.confirmLoad && !(await o.ask(TEXT.confirm.load(slotName(slot)), "load"))) return;
      o.load(slot);
    } finally {
      busy = false;
    }
  }

  return { el: root, dispose: view.dispose };
}
