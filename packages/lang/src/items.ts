import type { Diagnostic, Script } from "./ast.ts";

/**
 * アイテム定義（liminalia.json の items）。アイテム ID から表示名、画像パス（image フォルダ）、説明文へのマップ。
 * 所持数はゲーム変数のうち式から直接書き換えられない予約キー ITEMS_KEY に保持する（セーブ、ロード、巻き戻しで自動的に復元される）。
 */
export interface ItemDef {
  name: string;
  image?: string;
  description?: string;
}

export type ItemsConfig = Record<string, ItemDef>;

/** アイテム所持数を格納するゲーム変数の内部キー（式の識別子に使えない `@` を含むためプロジェクト側の変数名と衝突しない）。 */
export const ITEMS_KEY = "@items";

const FILE = "liminalia.json";

/** liminalia.json の items 定義のスキーマと、シナリオ内でのアイテム ID 参照（`@item-add`、`@item-remove`、式の `item("…")`）を検証する。 */
export function checkItems(raw: unknown, scripts: ReadonlyMap<string, Script>): Diagnostic[] {
  const out: Diagnostic[] = [];
  const bad = (message: string) => out.push({ severity: "error", code: "bad-items", message, file: FILE, line: 1 });
  let items: ItemsConfig = {};
  if (raw !== undefined) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) bad("items は名前 → { name, image, description } の組で書きます");
    else {
      for (const [key, v] of Object.entries(raw as Record<string, unknown>)) {
        const d = v as Partial<ItemDef> | null;
        if (!d || typeof d !== "object" || typeof d.name !== "string" || d.name === "") bad(`items.${key} に name（表示する名前）がありません`);
        else if ((d.image !== undefined && typeof d.image !== "string") || (d.description !== undefined && typeof d.description !== "string")) bad(`items.${key} の image と description は文字列で書きます`);
      }
      items = raw as ItemsConfig;
    }
  }
  const keys = Object.keys(items);
  const unknown = (file: string, line: number, key: string, column?: number) => {
    if (Object.hasOwn(items, key)) return;
    out.push({ severity: "error", code: "unknown-item", message: `持ち物 ${key} は liminalia.json の items にありません`, file, line, ...(column ? { column } : {}), ...(keys.length ? { hint: keys.join(" / ") } : { hint: `"items": { "${key}": { "name": "…" } }` }) });
  };
  for (const [file, script] of scripts) {
    // 文と式の AST を再帰走査する（行番号は直近の Statement の行を引き継ぐ）
    const walk = (node: unknown, line: number): void => {
      if (Array.isArray(node)) {
        for (const n of node) walk(n, line);
        return;
      }
      if (!node || typeof node !== "object") return;
      const n = node as Record<string, unknown>;
      const at = typeof n.line === "number" ? n.line : line;
      if (n.kind === "command" && (n.name === "item-add" || n.name === "item-remove")) {
        const args = n.args as { key: string | null; value: { kind: string; value?: unknown }; column: number }[];
        const a = args.find((x) => x.key === "item") ?? args.find((x) => x.key === null);
        if (a?.value.kind === "string") unknown(file, at, String(a.value.value), a.column);
      }
      if (n.kind === "call" && n.callee === "item") {
        const first = (n.args as { kind: string; value?: unknown }[] | undefined)?.[0];
        if (first?.kind === "literal" && typeof first.value === "string") unknown(file, at, first.value);
      }
      for (const v of Object.values(n)) if (v && typeof v === "object") walk(v, at);
    };
    walk(script.body, 1);
  }
  return out;
}

/** items 定義から参照されている画像素材（images フォルダ）の一覧を抽出する。 */
export function itemAssetReferences(raw: unknown): { folder: string; path: string; where: string }[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  return Object.entries(raw as Record<string, Partial<ItemDef>>).flatMap(([key, d]) => (typeof d?.image === "string" && d.image !== "" ? [{ folder: "images", path: d.image, where: `items.${key}.image` }] : []));
}
