import { kvGet, kvSet } from "./db.ts";

const KEY = "editor-tabs";
interface Pages {
  session: string;
  ids: string[];
}

/**
 * 制作画面を返した時点で、そのドキュメントにだけ作業場を結び付ける。
 * 同じ URL の旧タブを新しい作品に付け替えない。SW 再起動後にも同じ紐付けを使う。
 * 同一オリジンのコードを隔離する仕組みではなく、保存先の取り違えを防ぐための照合。
 */
export class EditorTabs {
  private cached: Pages | null = null;
  private updating: Promise<void> = Promise.resolve();
  private readonly running = new Set<Promise<unknown>>();

  private async read(): Promise<Pages | null> {
    if (this.cached) return this.cached;
    const saved = await kvGet<Pages>(KEY);
    if (saved && typeof saved.session === "string" && Array.isArray(saved.ids)) this.cached ??= saved;
    return this.cached;
  }

  register(id: string, session: string): Promise<void> {
    if (!id) return Promise.resolve();
    const update = this.updating.then(async () => {
      const old = await this.read();
      const ids = old?.session === session ? old.ids.filter((v) => v !== id) : [];
      // 終了した画面の ID を無制限に記録しない。照合できなければ手元の編集を残して保存を止める。
      const next = { session, ids: [id, ...ids.slice(0, 127)] };
      await kvSet(KEY, next);
      this.cached = next;
    });
    this.updating = update.catch(() => {
      // 失敗した画面は登録しない。起動側で保存先の再選択を案内し、次の画面では再試行する。
    });
    return this.updating;
  }

  async matches(id: string, session: string): Promise<boolean> {
    if (!id) return false;
    await this.updating;
    const pages = await this.read();
    return pages?.session === session && pages.ids.includes(id);
  }

  /** dispatch はリクエスト本文の読込中にも中断する。受付後は flush まで同じ VFS で完了させる。 */
  async track<T>(run: () => Promise<T>): Promise<T> {
    const pending = run();
    this.running.add(pending);
    try {
      return await pending;
    } finally {
      this.running.delete(pending);
    }
  }

  /** 新規受付を止めてから呼ぶ。失敗した変更の書き出しは flushBeforeLeaving で再確認する。 */
  async drain(): Promise<void> {
    await Promise.allSettled(this.running);
  }
}
