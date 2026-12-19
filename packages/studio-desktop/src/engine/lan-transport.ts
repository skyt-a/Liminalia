import { createPrivateKey, X509Certificate } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { isAbsolute, relative, sep } from "node:path";

/** 証明書はホストの設定に限る。プロジェクトやブラウザから鍵の場所を指定させない。 */
export interface LanTlsPaths {
  cert?: string;
  key?: string;
  project?: string;
}

export interface LanTls {
  cert: Buffer;
  key: Buffer;
  fingerprint: string;
}

export class LanCertificateError extends Error {
  constructor() {
    super("LAN 共有用の証明書、秘密鍵、有効期間、ネットワークのアドレスを確認してください。");
  }
}

export function lanTls(paths: LanTlsPaths, address: string): LanTls | undefined {
  if (paths.cert === undefined && paths.key === undefined) return undefined;
  try {
    const read = (file: string | undefined) => {
      if (!file || !isAbsolute(file)) throw new LanCertificateError();
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.size > 1024 * 1024) throw new LanCertificateError();
      if (paths.project) {
        const rel = relative(realpathSync(paths.project), realpathSync(file));
        if (!isAbsolute(rel) && !rel.startsWith(`..${sep}`)) throw new LanCertificateError();
      }
      return readFileSync(file);
    };
    const cert = read(paths.cert);
    const key = read(paths.key);
    const leaf = new X509Certificate(cert);
    const now = Date.now();
    if (!leaf.checkIP(address) || !leaf.checkPrivateKey(createPrivateKey(key))
      || !(leaf.validFromDate.getTime() <= now && now < leaf.validToDate.getTime())) throw new LanCertificateError();
    return { cert, key, fingerprint: leaf.fingerprint256 };
  } catch {
    // 鍵のパスや OpenSSL の詳細を応答に含めず、設定不備時は HTTP に切り替えない。
    throw new LanCertificateError();
  }
}

export function lanServer(tls: LanTls | undefined, handler: RequestListener) {
  return tls ? createSecureServer({ cert: tls.cert, key: tls.key, minVersion: "TLSv1.2" }, handler) : createServer(handler);
}
