export interface DownloadStats {
  prepare(sql: string): { bind(...values: (string | number)[]): { run(): Promise<unknown> } };
}

// 計測用の固定値だけを受け取り、同じ分の同じ操作をまとめる。
const route = /^\/_metrics\/studio\/(\d{1,3}\.\d{1,3}\.\d{1,3})\/(ja|en)\/(view|mac-arm64|mac-x64|windows-x64)(\/repeat)?$/;
const increment = `
  INSERT INTO download_stats (minute_utc, version, lang, action, total, first_clicks)
  VALUES (strftime('%Y-%m-%d %H:%M', 'now'), ?, ?, ?, 1, ?)
  ON CONFLICT (minute_utc, version, lang, action) DO UPDATE SET
    total = total + 1, first_clicks = first_clicks + excluded.first_clicks`;

export async function recordDownload(request: Request, url: URL, db?: DownloadStats): Promise<Response> {
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  if (request.headers.get("Origin") !== url.origin) return new Response(null, { status: 403 });
  const match = route.exec(url.pathname);
  if (!match || url.search || (match[3] === "view" && match[4])) return new Response(null, { status: 400 });
  if (!db) return new Response(null, { status: 503 });
  const first = match[3] !== "view" && !match[4] ? 1 : 0;
  await db.prepare(increment).bind(match[1]!, match[2]!, match[3]!, first).run();
  return new Response(null, { status: 204 });
}
