import { MODEL_THUMBNAIL_PAGE, MODEL_THUMBNAIL_SIZE, isModelThumbnailPng, type ModelThumbnailReply, type ModelThumbnailRequest, type ModelThumbnailTarget } from "../../model-thumbnail.ts";
import type { Api } from "../api.ts";
import { fromGame, gameOrigin, gameUrl } from "../game-origin.ts";

async function hash(value: unknown): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value)));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function awaitReply<T extends ModelThumbnailReply>(
  frame: HTMLIFrameElement, signal: AbortSignal, timeout: number, matches: (message: ModelThumbnailReply) => message is T,
): Promise<T> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const cleanup = () => {
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      signal.removeEventListener("abort", stop);
    };
    const stop = () => { cleanup(); reject(signal.reason); };
    const onMessage = (event: MessageEvent<ModelThumbnailReply>) => {
      if (!fromGame(event, frame.contentWindow) || !event.data || !matches(event.data)) return;
      cleanup();
      resolve(event.data);
    };
    const timer = setTimeout(() => { cleanup(); reject(new Error("Model thumbnail timed out")); }, timeout);
    signal.addEventListener("abort", stop, { once: true });
    window.addEventListener("message", onMessage);
  });
}

/** 公開ゲームと同一のランタイム描画を別オリジンの隠し `iframe` 内で1件ずつ実行し、モデルのサムネイル画像を生成する。 */
export async function modelThumbnails(
  api: Api, targets: readonly ModelThumbnailTarget[], receive: (name: string, png: string) => void, signal: AbortSignal,
): Promise<void> {
  if (gameOrigin() === location.origin || !crypto.subtle) return;
  let frame: HTMLIFrameElement | undefined;
  let runtime = "";
  let id = 0;
  try {
    for (const target of targets) {
      signal.throwIfAborted();
      const [slot, signature] = await Promise.all([
        hash([target.who, target.appearance, target.name]),
        hash(target.variant),
      ]);
      const key = new URLSearchParams({ slot, signature });
      const cached = await api.modelThumbnail(key, signal).catch(() => {
        // ディスク書き込み不可の環境でも、画面表示用のサムネイルはその場で生成して返す
        return null;
      });
      signal.throwIfAborted();
      if (isModelThumbnailPng(cached?.png)) {
        receive(target.name, cached.png);
        continue;
      }
      const model = target.variant.model;
      const nextRuntime = JSON.stringify([model?.type, model?.core, model?.runtime]);
      if (!frame || nextRuntime !== runtime) {
        frame?.remove();
        // 非表示のサムネイル描画用 iframe。ランタイム種別が切り替わる際は古い iframe ごと破棄して作り直す
        frame = document.createElement("iframe");
        frame.title = "Model thumbnail";
        frame.tabIndex = -1;
        frame.setAttribute("aria-hidden", "true");
        Object.assign(frame.style, { position: "fixed", left: "-400px", top: "0", width: "360px", height: "360px", opacity: "0", pointerEvents: "none" });
        const ready = awaitReply(frame, signal, 18000, (m): m is Extract<ModelThumbnailReply, { type: "liminalia:model-thumbnail-ready" }> => m.type === "liminalia:model-thumbnail-ready");
        frame.src = gameUrl(MODEL_THUMBNAIL_PAGE);
        document.body.append(frame);
        await ready;
        runtime = nextRuntime;
      }
      const request: ModelThumbnailRequest = { ...target, type: "liminalia:model-thumbnail", id: ++id, size: MODEL_THUMBNAIL_SIZE };
      const result = awaitReply(frame, signal, 10000, (m): m is Extract<ModelThumbnailReply, { type: "liminalia:model-thumbnail-result" }> => m.type === "liminalia:model-thumbnail-result" && m.id === request.id);
      frame.contentWindow?.postMessage(request, gameOrigin());
      const { thumbnail } = await result;
      if (!thumbnail || !isModelThumbnailPng(thumbnail.png) || signal.aborted) continue;
      receive(target.name, thumbnail.png);
      if (cached) await api.saveModelThumbnail(key, cached.started, thumbnail, signal).catch(() => {
        // キャッシュ保存に失敗しても、生成済み画像は呼び出し元へ引き渡し済みのため続行する
      });
    }
  } catch {
    // ランタイムやモデル素材の読み込みに失敗した項目があっても、登録済みの静止画にフォールバックして処理を続ける
  } finally {
    frame?.remove();
  }
}
