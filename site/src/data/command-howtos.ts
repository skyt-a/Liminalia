/**
 * コマンドリファレンス内の逆引きリンク「このコマンドを使う手順」を生成する。
 * やりたいこと別ガイド（src/content/howto/）の本文を走査し、`@コマンド名`（単語境界で一致させ、`@bg` と `@bgm` / `@bg-place` は区別する）を含む記事を定義順で返す。
 */
import { howtos, type Howto } from "./howto";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

let all: Howto[] | null = null;

/** 指定したコマンドが本文中で使われている How-to 記事一覧を表示順で返す。 */
export async function howtosUsing(name: string): Promise<Howto[]> {
  all ??= await howtos();
  const command = new RegExp(`(?<![\\w@])@${esc(name)}(?![\\w-])`);
  return all.filter((h) => command.test(h.entry.body ?? ""));
}
