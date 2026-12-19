declare module "yazl" {
  /** UTF-8 フラグ付きで ZIP アーカイブを生成する yazl の最小型定義。 */
  export class ZipFile {
    addFile(realPath: string, metadataPath: string, options?: { mtime?: Date; mode?: number }): void;
    addEmptyDirectory(metadataPath: string, options?: { mtime?: Date; mode?: number }): void;
    end(): void;
    outputStream: NodeJS.ReadableStream;
  }
  const yazl: { ZipFile: typeof ZipFile };
  export default yazl;
}
