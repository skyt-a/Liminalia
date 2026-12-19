import type { SaveData } from "@liminalia/runtime";
import type { PlayFrom } from "@liminalia/studio/protocol";

/**
 * Studio の「ここからテストプレイ」（`/?play=1&from=<id>`、開発サーバー専用）。
 * 同一オリジン環境で Studio が `localStorage` に一時保存したセーブデータから `id` が一致するエントリを読み取る（存在しないか読み取り失敗時は `null`）。
 * ストレージキーは `@liminalia/studio` の `PLAY_FROM_KEY` と同一（ビルド成果物に Studio パッケージを含めないようリテラル定義）。
 */
const PLAY_FROM_KEY = "liminalia.studio.playFrom";

export function readPlayFrom(id: string | null, storage: Pick<Storage, "getItem"> | null = typeof localStorage === "undefined" ? null : localStorage): SaveData | null {
  if (!id || !storage) return null;
  try {
    const v = JSON.parse(storage.getItem(PLAY_FROM_KEY) ?? "null") as Partial<PlayFrom> | null;
    return v && v.id === id && v.save && typeof v.save === "object" ? v.save : null;
  } catch {
    return null;
  }
}

/** 開発サーバー上で一時保存セーブデータを取得する API パス（`@liminalia/studio` の `STUDIO_API + PLAY_FROM_SAVE_ROUTE` と同一）。 */
const PLAY_FROM_SAVE = "/__liminalia/studio/api/play-from/save";

/**
 * 「ここからテストプレイ」用のセーブデータを取得する。Studio とゲーム画面のオリジンが分離された構成では `localStorage` を共有できないため、
 * まず開発サーバーの API から `id` 指定で取得し、失敗時は同一オリジンの `localStorage` にフォールバックする。
 */
export async function fetchPlayFrom(id: string | null, fetcher: (url: string) => Promise<Response> = (url) => fetch(url, { cache: "no-store" })): Promise<SaveData | null> {
  if (!id) return null;
  try {
    const r = await fetcher(`${PLAY_FROM_SAVE}?id=${encodeURIComponent(id)}`);
    if (r.ok) {
      const v = (await r.json()) as { save?: unknown };
      if (v.save && typeof v.save === "object") return v.save as SaveData;
    }
  } catch {
    // 開発サーバー API から取得できない場合は `localStorage` からの読み取りにフォールバックする
  }
  return readPlayFrom(id);
}
