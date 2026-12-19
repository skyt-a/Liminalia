import { createWriteStream, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import yazl from "yazl";

/**
 * 指定ディレクトリ内のエントリ（dir/name）をルートフォルダ付きの ZIP に圧縮する。
 * ファイル名には UTF-8 フラグ（汎用目的ビットフラグの bit 11）を付与して書き出す。
 * macOS 標準の zip コマンドはこのフラグを付けないため日本語ファイル名が Windows エクスプローラーで文字化けするが、yazl により OS 非依存で生成する。
 */
export async function zipFolder(dir: string, name: string, zipPath: string): Promise<void> {
  await writeZip(dir, [name], zipPath);
}

/**
 * ディレクトリの中身を ZIP のルート直下に配置して圧縮する。
 * Web 版を itch.io 等にアップロードする際、index.html がアーカイブ直下に存在する必要があるため使用する。
 */
export async function zipContents(dir: string, zipPath: string): Promise<void> {
  await writeZip(dir, readdirSync(dir).sort(), zipPath);
}

async function writeZip(dir: string, top: string[], zipPath: string): Promise<void> {
  const zip = new yazl.ZipFile();
  const walk = (rel: string) => {
    const full = join(dir, rel);
    const stat = lstatSync(full);
    if (stat.isDirectory()) {
      zip.addEmptyDirectory(rel, { mtime: stat.mtime, mode: stat.mode });
      for (const child of readdirSync(full).sort()) walk(`${rel}/${child}`);
    } else if (stat.isFile()) {
      zip.addFile(full, rel, { mtime: stat.mtime, mode: stat.mode });
    }
  };
  for (const name of top) walk(name);
  zip.end();
  await new Promise<void>((resolve, reject) => {
    const out = createWriteStream(zipPath);
    out.on("close", () => resolve());
    out.on("error", reject);
    zip.outputStream.on("error", reject).pipe(out);
  });
}
