import { createHash } from "node:crypto";

/** Read the exact native tarball digest from pnpm's v9 packages section. Unknown formats fail closed. */
export function nativeIntegrity(lock: string, name: string, version: string): string {
  if (!/^(?:@[a-z0-9_-]+\/)?[a-z0-9_-]+$/.test(name) || !/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i.test(version)) {
    throw new Error(`Expected an exact native package version: ${name}@${version}`);
  }
  const ref = `${name}@${version}`;
  const lines = lock.split(/\r?\n/);
  const start = lines.indexOf("packages:") + 1;
  const end = lines.findIndex((line, i) => i >= start && /^\S/.test(line));
  const packageLines = start > 0 ? lines.slice(start, end < 0 ? undefined : end) : [];
  const matching = packageLines.flatMap((line, i) => line === `  '${ref}':` || line === `  ${ref}:` ? [i] : []);
  const resolution = matching.length === 1 ? packageLines[matching[0]! + 1] : undefined;
  const digest = /^    resolution: \{integrity: sha512-([A-Za-z0-9+/]{86}==)(?:, [^}]+)?\}$/.exec(resolution ?? "")?.[1];
  if (!digest) throw new Error(`Missing locked SHA-512 for ${ref}`);
  return digest;
}

export function assertNativeIntegrity(tarball: Uint8Array, digest: string, ref: string): void {
  if (createHash("sha512").update(tarball).digest("base64") !== digest) {
    throw new Error(`Native package SHA-512 does not match pnpm-lock.yaml: ${ref}`);
  }
}
