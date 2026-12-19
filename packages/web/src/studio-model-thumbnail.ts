import "./sdk-host.ts";
import type { DevOrigins, ModelThumbnail, ModelThumbnailAsset, ModelThumbnailReply, ModelThumbnailRequest } from "@liminalia/studio/protocol";
import { project, webPlugins } from "virtual:liminalia/project";
import { withActiveTheme } from "./plugin.ts";
import { spriteAssetKind, type SpritePartContext, type SpritePartFactory } from "./sprite-face.ts";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** モデル描画キャンバスから立ち絵の基準フレーム領域のみを切り出して PNG data URL に変換する（揺れ等で拡張された外周余白は DOM 座標比から算出）。 */
function snapshot(el: HTMLElement): string | null {
  const source = el.querySelector("canvas");
  if (!source?.width || !source.height) return null;
  const frame = el.getBoundingClientRect();
  const rect = source.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const dx = source.width / rect.width;
  const dy = source.height / rect.height;
  const image = document.createElement("canvas");
  image.width = Math.round(frame.width);
  image.height = Math.round(frame.height);
  const ctx = image.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(source, (frame.x - rect.x) * dx, (frame.y - rect.y) * dy, frame.width * dx, frame.height * dy, 0, 0, image.width, image.height);
  const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
  return pixels.some((alpha, i) => i % 4 === 3 && alpha > 0) ? image.toDataURL("image/png") : null;
}

async function render(target: ModelThumbnailRequest, factory: SpritePartFactory, asset: SpritePartContext["asset"]): Promise<ModelThumbnail | null> {
  const { who, appearance, name, variant } = target;
  const assets = new Map<string, ModelThumbnailAsset>();
  const el = document.createElement("div");
  const frame = variant.frame;
  let width = frame?.width ?? 0;
  let height = frame?.height ?? 0;
  // `frame` 未指定の差分はゲーム本編と同様にベース静止画の実寸を基準サイズとする
  if (!(width > 0 && height > 0)) {
    const image = new Image();
    if (variant.image) {
      assets.set(`characters/${variant.image}`, { kind: "characters", path: variant.image });
      image.src = asset("characters", variant.image);
      await Promise.race([image.decode().catch(() => {
        // ベース静止画のサイズを取得できなかった場合は 1:1 のフォールバック比率で描画する
      }), wait(2000)]);
    }
    width = image.naturalWidth || 1;
    height = image.naturalHeight || 1;
  }
  const scale = target.size / Math.max(width, height);
  Object.assign(el.style, { position: "absolute", width: `${Math.max(1, Math.round(width * scale))}px`, height: `${Math.max(1, Math.round(height * scale))}px` });
  document.body.append(el);
  let holding = false;
  let part: ReturnType<SpritePartFactory> | undefined;
  try {
    part = factory({
      who, appearance, name, variant, el,
      asset(folder, path) {
        const kind = spriteAssetKind(folder);
        assets.set(`${kind}/${path}`, { kind, path });
        return asset(kind, path);
      },
      skipping: () => true,
      holdShot() {
        holding = true;
        return () => (holding = false);
      },
    });
    const deadline = performance.now() + 6500;
    let readyAt: number | undefined;
    do {
      const now = performance.now();
      part.tick?.(now, 0);
      if (!holding && (part.coversImage || el.classList.contains("sprite-covered"))) {
        readyAt ??= now;
        // 非同期ロードされるモーションや表情遷移が馴染むよう数フレーム進めてからキャプチャする
        if (now - readyAt >= 320) {
          const png = snapshot(el);
          if (png) return { png, assets: [...assets.values()] };
        }
      } else if (!holding) return null;
      await wait(32);
    } while (performance.now() < deadline);
    return null;
  } finally {
    part?.dispose();
    el.remove();
  }
}

/** ゲーム本編と同じアセット解決のみを行い、システム画面起動・画面スクリプト実行・セーブ読み書きは行わずに Studio からのサムネイル生成要求を処理する。 */
function connectModelThumbnails(origin: string): void {
  const parent = window.parent;
  if (parent === window || origin === location.origin) return;
  const parts: Record<string, SpritePartFactory> = Object.assign(
    {}, ...webPlugins.map((p) => withActiveTheme(p, project.ui?.system?.preset).extensions?.spriteParts ?? {}),
  );
  const asset: SpritePartContext["asset"] = (kind, path) => `/assets/${kind}/${path.split("/").map(encodeURIComponent).join("/")}`;
  const reply = (message: ModelThumbnailReply) => parent.postMessage(message, origin);
  let busy = false;
  window.addEventListener("message", (event: MessageEvent<ModelThumbnailRequest>) => {
    const request = event.data;
    if (event.source !== parent || event.origin !== origin || request?.type !== "liminalia:model-thumbnail" || busy) return;
    const type = request.variant?.model?.type;
    const factory = type && Object.hasOwn(parts, type) ? parts[type] : undefined;
    if (!factory || !Number.isInteger(request.size) || request.size < 1 || request.size > 512) return reply({ type: "liminalia:model-thumbnail-result", id: request.id, thumbnail: null });
    busy = true;
    void render(request, factory, asset).catch(() => {
      // WebGL 初期化やモデル読み込みに失敗した差分は `null` を返し、Studio 側で静止画プレビューにフォールバックさせる
      return null;
    }).then((thumbnail) => {
      busy = false;
      reply({ type: "liminalia:model-thumbnail-result", id: request.id, thumbnail });
    });
  });
  reply({ type: "liminalia:model-thumbnail-ready" });
}

const origins = JSON.parse(document.querySelector<HTMLMetaElement>('meta[name="liminalia-origins"]')?.content ?? "null") as DevOrigins | null;
if (origins && location.port === String(origins.game) && Number.isInteger(origins.studio)) {
  connectModelThumbnails(`${location.protocol}//${location.hostname}:${origins.studio}`);
}
