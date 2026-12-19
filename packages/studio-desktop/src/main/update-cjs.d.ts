/** ゲームランタイムと共有するアップデート共通モジュール（packages/desktop/update.cjs）の型宣言（esbuild でメインプロセスにバンドルされる）。 */
declare module "*/desktop/update.cjs" {
  export type Notes = string | Record<string, string>;
  export interface UpdateFile {
    url: string;
    sha256: string;
    size?: number;
  }
  export interface UpdateManifest {
    format: "liminalia-update";
    formatVersion: 1;
    app?: { version: string; page?: string; notes?: Notes; files?: Record<string, UpdateFile> };
    packs?: unknown[];
  }
  const update: {
    compareVersions(a: string, b: string): number;
    validateManifest(json: unknown, base?: string): { manifest: UpdateManifest | null; problems: string[] };
    planUpdate(manifest: UpdateManifest, o: { appVersion: string; platform: string; arch?: string; installed: Record<string, string> }): { app: { version: string; page?: string; notes?: Notes; file?: UpdateFile } | null; packs: unknown[] };
    pickNotes(notes: Notes | undefined, language: string): string;
    sha256File(file: string): string;
    download(fetchImpl: (url: string) => Promise<Response>, url: string, dest: string, expect: { sha256: string; size?: number }, onProgress?: (done: number, total: number) => void): Promise<string>;
    listZip(zip: string): { name: string; symlink: boolean }[];
    extractZip(zip: string, dir: string): number;
    safeEntryPath(name: string): string | null;
    publicKeyFrom(text: string): unknown;
    publicKeyOf(privateKeyPem: string): string;
    signManifest(manifest: UpdateManifest, privateKeyPem: string): UpdateManifest;
    verifyManifestSignature(json: unknown, publicKeys: string | string[] | undefined | null): { ok: boolean; problem: string | null };
  };
  export default update;
}
