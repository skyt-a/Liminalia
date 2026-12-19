import { existsSync, readFileSync, writeFileSync } from "node:fs";

// サイト運用専用の公開識別子。配布用ソースやフォークでは未設定のままビルドできる。
export function siteIds(file = process.env.LIMINALIA_SITE_IDS || new URL("../operations/website.json", import.meta.url)) {
  if (!existsSync(file)) return {};
  const { analytics, indexNow, bing } = JSON.parse(readFileSync(file, "utf8"));
  for (const id of [analytics, indexNow, bing]) {
    if (typeof id !== "string" || !/^[a-zA-Z0-9-]{8,128}$/.test(id)) throw new Error("サイトの識別子の形式が正しくありません");
  }
  return { analytics, indexNow, bing };
}

export function writeVerificationFiles(dir, { indexNow, bing }) {
  if (indexNow) writeFileSync(new URL(`${indexNow}.txt`, dir), indexNow + "\n");
  if (bing) writeFileSync(new URL("BingSiteAuth.xml", dir), `<?xml version="1.0"?>\n<users>\n\t<user>${bing}</user>\n</users>\n`);
}
