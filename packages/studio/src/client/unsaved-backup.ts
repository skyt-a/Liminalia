/**
 * 保存失敗時の未保存シナリオ退避バックアップ（`localStorage`）。開発サーバー切断や書き込みエラー時に
 * 未保存テキストをブラウザストレージへ退避し、次回同じプロジェクトを開いた際に復元できるようにする（正常保存された時点で消去）。
 */

export interface UnsavedBackup {
  text: string;
  /** 保存試行時点でのディスク上ファイルのベースハッシュ（再起動時に外部でファイルが書き換わっていないか判定するために使用）。 */
  baseHash: string;
  /** バックアップを記録した時刻（エポックミリ秒）。 */
  at: number;
  /**
   * ページ離脱確認ダイアログ表示後に退避されたバックアップか（ユーザーが「保存せずに閉じる / 移動する」を選択したケース）。
   * このフラグがある場合は再起動時に自動復元せず、通知トーストのボタンから任意で復元できるようにする。
   */
  left?: true;
}

const PREFIX = "liminalia.studio.unsaved:";
const FOLDER_PREFIX = "liminalia.studio.folder-unsaved:";
type BackupStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

function availableStorage(): BackupStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    // ストレージを無効にしたブラウザでもエディタのメモリ上の編集は続けられる。
    return null;
  }
}

function read(raw: string | null): UnsavedBackup | null {
  if (!raw) return null;
  const v = JSON.parse(raw) as Partial<UnsavedBackup>;
  return typeof v.text === "string" && typeof v.baseHash === "string" ? { text: v.text, baseHash: v.baseHash, at: typeof v.at === "number" ? v.at : 0, ...(v.left === true ? { left: true as const } : {}) } : null;
}

/** 入口でのみ使う。キーの一覧だけを調べ、本文は本人が控えの確認を選んだ後に読み取る。 */
export function draftKeys(storage = availableStorage()): string[] {
  const out: string[] = [];
  if (!storage) return out;
  try {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith(PREFIX) || key?.startsWith(FOLDER_PREFIX)) out.push(key);
    }
  } catch {
    // 読み取り制限がある場合は一覧から省く。元のデータは消さない。
  }
  return out;
}

/** 保存先の候補を推測したり、選択中の作品へ適用したりせず、確認用にそのまま返す。 */
export function savedDrafts(storage = availableStorage()): { label: string; text: string; at: number; legacy: boolean }[] {
  if (!storage) return [];
  return draftKeys(storage).flatMap((key) => {
    try {
      const saved = read(storage.getItem(key));
      if (!saved) return [];
      const legacy = key.startsWith(PREFIX);
      const label = legacy ? key.slice(PREFIX.length) : key.slice(FOLDER_PREFIX.length).replace(/^[^:]+:/, "");
      return [{ label, text: saved.text, at: saved.at, legacy }];
    } catch {
      // 壊れた控えがあっても他の控えは表示する。確認画面からの書き込み・削除は行わない。
      return [];
    }
  }).sort((a, b) => b.at - a.at);
}

export class UnsavedBackups {
  private readonly head: string;

  constructor(
    project: string,
    private readonly storage: BackupStorage | null = availableStorage(),
    folderScope?: string,
  ) {
    this.head = folderScope ? `${FOLDER_PREFIX}${folderScope}:${project}:` : `${PREFIX}${project}:`;
  }

  private key(file: string): string {
    return this.head + file;
  }

  save(file: string, text: string, baseHash: string, left = false): void {
    try {
      this.storage?.setItem(this.key(file), JSON.stringify({ text, baseHash, at: Date.now(), ...(left ? { left: true as const } : {}) } satisfies UnsavedBackup));
    } catch {
      // 容量上限やプライベートブラウズ等でストレージ書き込みに失敗した場合は現在のメモリ保持のみとする
    }
  }

  load(file: string): UnsavedBackup | null {
    try {
      return read(this.storage?.getItem(this.key(file)) ?? null);
    } catch {
      return null;
    }
  }

  clear(file: string): void {
    try {
      this.storage?.removeItem(this.key(file));
    } catch {
      // ストレージ読み取り不可または破損データの環境ではバックアップなしとして扱う
    }
  }

  /** このプロジェクトに属する退避バックアップが存在するファイル名一覧を昇順で返す。 */
  files(): string[] {
    const out: string[] = [];
    const head = this.head;
    try {
      const s = this.storage;
      if (!s) return out;
      for (let i = 0; i < s.length; i++) {
        const k = s.key(i);
        if (k?.startsWith(head)) out.push(k.slice(head.length));
      }
    } catch {
      // ストレージ走査が利用できない環境では空配列を返す
    }
    return out.sort();
  }
}
