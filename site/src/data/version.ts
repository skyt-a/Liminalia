/** ローカルプレビューでは公開済みバージョンを既定とし、デプロイ時は配布物を検証したバージョン（LIMINALIA_DOWNLOAD_VERSION）に合わせる。 */
export const studioVersion = (typeof process !== "undefined" && process.env.LIMINALIA_DOWNLOAD_VERSION) || "0.14.0";
if (!/^\d+\.\d+\.\d+$/.test(studioVersion)) throw new Error("Invalid Studio version");
export const RELEASES = "https://github.com/skyt-a/liminalia-releases";

export function studioDownload(name: string): string {
  return `${RELEASES}/releases/download/v${studioVersion}/Liminalia-Studio-${studioVersion}-${name}`;
}
