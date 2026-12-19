/** File は Blob のまま、編集中のデータは要求範囲だけを Response に渡す。 */
export function mediaResponse(request: Request, data: Blob | Uint8Array, headers: Headers): Response {
  const size = data instanceof Uint8Array ? data.byteLength : data.size;
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") ?? "");
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
    headers.set("Content-Length", String(end - start + 1));
    const part = data instanceof Uint8Array ? data.subarray(start, end + 1) : data.slice(start, end + 1);
    return new Response(part as BodyInit, { status: 206, headers });
  }
  headers.set("Content-Length", String(size));
  return new Response(data as BodyInit, { status: 200, headers });
}
