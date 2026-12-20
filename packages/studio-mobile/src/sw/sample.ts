import type { ShippedFiles } from "./integrity.ts";

export const sampleNames = { "sample-ja": "星を待つ丘", "sample-en": "Waiting for Stars" };
export type SampleId = keyof typeof sampleNames;

export async function sampleDirectory(id: SampleId, create = false): Promise<FileSystemDirectoryHandle> {
  return (await navigator.storage.getDirectory()).getDirectoryHandle(sampleNames[id], { create });
}

/** 初回だけブラウザ専用の領域にコピーする。途中で失敗したら次回再試行できるよう、設定を最後に書く。 */
export async function prepareSample(id: SampleId, shipped: ShippedFiles, keys: string[]): Promise<FileSystemDirectoryHandle> {
  const root = await sampleDirectory(id, true);
  const config = "liminalia.json";
  try {
    if ((await (await root.getFileHandle(config)).getFile()).size > 0) return root;
  } catch (error) {
    if ((error as DOMException).name !== "NotFoundError") throw error;
  }
  const common = "/template/shared/";
  const language = `/template/${id}/`;
  const files = keys.filter((key) => key.startsWith(common) || key.startsWith(language));
  const contents = await Promise.all(files.map(async (key) => {
    const file = await shipped.get(key);
    if (!file.ok) throw new Error(id === "sample-en" ? "Couldn't load the sample. Please reconnect and try again." : "サンプルを読み込めませんでした。通信環境を確認してもう一度お試しください。");
    return { path: key.slice(key.startsWith(common) ? common.length : language.length), data: await file.response.blob() };
  }));
  contents.sort((a, b) => Number(a.path === config) - Number(b.path === config));
  for (const { path, data } of contents) {
    const parts = path.split("/");
    const name = parts.pop()!;
    let dir = root;
    for (const part of parts) dir = await dir.getDirectoryHandle(part, { create: true });
    const stream = await (await dir.getFileHandle(name, { create: true })).createWritable();
    try {
      await stream.write(data);
      await stream.close();
    } catch (error) {
      // close 後の abort も失敗しうるので、元の書き込みエラーを優先する。
      await stream.abort().catch(() => undefined);
      throw error;
    }
  }
  return root;
}
