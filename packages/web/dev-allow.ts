import { readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";

/**
 * Vite 開発サーバーの配信許可リスト（server.fs.allow）に追加する実パス一覧を収集する。
 *
 * Vite はシンボリックリンク解決後の実パスに対して fs.allow を検査するため、assets ディレクトリやその内部をプロジェクト外へのシンボリックリンクにしている場合
 * （大容量アセットを別ストレージに置く運用など）、プラグイン CSS の url() や import から参照されたアセットが `/@fs/<実パス>` で 403 になる
 * （/assets ルートの独自配信はリンクを辿れるため通常のゲーム素材読み込みでは顕在化しない）。
 *
 * 許可対象はプロジェクトルートの実パス（/tmp 配下など親がシンボリックリンクの場合を含む）、assets ディレクトリ自身の実パス、
 * および assets 配下のシンボリックリンク先の実パスのみに限定し、無関係なパスは公開しない。
 * リンク先ディレクトリ自体を許可リストへ追加するため、リンク先のさらに内部は再帰走査しない。大規模プロジェクトでも起動を遅延させないよう走査深さを depth で制限する。
 */
export function linkedAllowDirs(o: { root: string; assets: string; depth?: number }): string[] {
  const out = new Set<string>();
  const real = (path: string): string | null => {
    try {
      return realpathSync.native(path);
    } catch {
      // 存在しないパスや壊れたシンボリックリンクは無視する
      return null;
    }
  };
  const add = (path: string, real: string | null) => {
    if (real && real !== path) out.add(real);
  };
  add(o.root, real(o.root));
  add(o.assets, real(o.assets));
  const walk = (dir: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      // 読み取り権限のないディレクトリなどは走査をスキップする
      return;
    }
    for (const e of entries) {
      const path = join(dir, e.name);
      if (e.isSymbolicLink()) {
        const target = real(path);
        if (target) out.add(target);
      } else if (e.isDirectory() && depth > 0) walk(path, depth - 1);
    }
  };
  walk(o.assets, o.depth ?? 6);
  return [...out];
}
