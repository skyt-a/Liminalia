import { PLAY_FROM_KEY, type PlayFrom, type PlayFromOffer } from "../protocol.ts";

/**
 * 開発サーバー外部（VS Code 拡張機能など）で構築された「ここからテストプレイ」用の一時セーブデータを受け取り、ブラウザ上のプレイヤーへ引き渡すストア
 * （`protocol.ts` の `PLAY_FROM_ROUTE`）。外部プロセスからブラウザの `localStorage` へ直接書き込めないため、開発サーバーの中継 HTML ページでセットしてから
 * プレイヤーへリダイレクトする。データはメモリ上のみに保持し（ディスク非保存）、上限を超えたら古いものから破棄する。
 */

/** メモリ上に保持する一時セーブデータの最大件数。 */
const KEEP = 8;

export class PlayFromStore {
  private readonly entries = new Map<string, PlayFrom>();

  /** 一時セーブデータを検証して登録し、発行した ID を返す（スキーマ不正時は null）。 */
  put(offer: unknown): string | null {
    const o = offer as Partial<PlayFromOffer> | null;
    if (!o || typeof o !== "object" || !o.save || typeof o.save !== "object" || typeof o.file !== "string" || !Number.isInteger(o.line)) return null;
    const id = Math.random().toString(36).slice(2, 10);
    this.entries.set(id, { id, save: o.save, file: o.file, line: o.line! });
    while (this.entries.size > KEEP) this.entries.delete(this.entries.keys().next().value!);
    return id;
  }

  get(id: string | null): PlayFrom | null {
    return (id && this.entries.get(id)) || null;
  }
}

/** `<script>` タグ内に安全にインライン埋め込みできる JSON 文字列へエスケープする（`</script>` 誤終了を防ぐため `<` と行区切り文字をエスケープ）。 */
const scriptJson = (value: unknown) =>
  JSON.stringify(value)
    .replace(/[<\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

/**
 * 一時セーブを `localStorage` に書き込んでプレイヤーへ遷移する中継 HTML を返す。`entry` が見つからない場合はシーン先頭から `skip` ページ目まで早送りする URL へフォールバックする。
 * `start` は開始シーン（`ファイル#ラベル`）。
 */
export function playFromPage(entry: PlayFrom | null, start: string | null, skip: string | null): string {
  const q = new URLSearchParams();
  if (entry) {
    q.set("play", "1");
    q.set("from", entry.id);
    q.set("start", start ?? entry.file);
  } else if (start) {
    q.set("start", start);
    if (skip && /^\d+$/.test(skip)) q.set("skip", skip);
  }
  const query = q.toString();
  const target = `/${query ? `?${query}` : ""}`;
  const put = entry ? `try { localStorage.setItem(${scriptJson(PLAY_FROM_KEY)}, ${scriptJson(JSON.stringify(entry))}); } catch {}\n` : "";
  return `<!doctype html>\n<meta charset="utf-8">\n<title>Liminalia</title>\n<script>\n${put}location.replace(${scriptJson(target)});\n</script>\n`;
}
