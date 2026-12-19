/**
 * プレイヤーへのファイル書き出し処理（スクリーンショットおよびセーブデータのエクスポート用）。
 * Web ブラウザでは <a download> で保存させる。モバイルアプリ版（lim build android / ios）の WebView では <a download> が動作しないため、
 * ネイティブ側のブリッジ API へ Base64 データを渡して OS の共有シートを開く（端末保存、ファイル保存、他アプリ連携）。
 * - Android: window.LiminaliaFiles.save(名前, MIME, base64) → 成功時 true（packages/cli の mobile/android.ts）
 * - iOS: window.webkit.messageHandlers.liminaliaFiles.postMessage(JSON)（mobile/ios.ts）
 */
interface FilesWindow {
  LiminaliaFiles?: { save(name: string, mime: string, base64: string): boolean };
  webkit?: { messageHandlers?: { liminaliaFiles?: { postMessage(message: string): void } } };
}

/** ネイティブアプリのファイル保存ブリッジが存在するかどうか（モバイルアプリ内の WebView か判定）。 */
export function nativeFiles(w: Window = window): boolean {
  const f = w as unknown as FilesWindow;
  return !!f.LiminaliaFiles || !!f.webkit?.messageHandlers?.liminaliaFiles;
}

/** Data URL または Blob から MIME タイプと Base64 文字列を抽出する。 */
export async function toBase64(data: Blob | string): Promise<{ mime: string; base64: string }> {
  const url = typeof data === "string" ? data : await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error ?? new Error("read"));
    r.readAsDataURL(data);
  });
  const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(url);
  if (!m) throw new Error("data URL ではありません");
  const mime = m[1] || (typeof data === "string" ? "application/octet-stream" : data.type || "application/octet-stream");
  const base64 = m[2] ? m[3]! : btoa(unescape(encodeURIComponent(decodeURIComponent(m[3]!))));
  return { mime, base64 };
}

/** 指定データをファイルとして保存または共有シートへ渡す（data は Data URL または Blob）。成功時は true を返す。 */
export async function saveFile(name: string, data: Blob | string, w: Window = window): Promise<boolean> {
  const f = w as unknown as FilesWindow;
  if (f.LiminaliaFiles || f.webkit?.messageHandlers?.liminaliaFiles) {
    try {
      const { mime, base64 } = await toBase64(data);
      if (f.LiminaliaFiles) return f.LiminaliaFiles.save(name, mime, base64) !== false;
      f.webkit!.messageHandlers!.liminaliaFiles!.postMessage(JSON.stringify({ name, mime, data: base64 }));
      return true;
    } catch (e) {
      console.warn("ファイルを渡せません", e);
      return false;
    }
  }
  const a = w.document.createElement("a");
  const url = typeof data === "string" ? data : URL.createObjectURL(data);
  a.href = url;
  a.download = name;
  a.click();
  if (typeof data !== "string") setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}
