import type { CastVariant } from "@liminalia/lang";

export const MODEL_THUMBNAIL_ROUTE = "/model-thumbnail";
export const MODEL_THUMBNAIL_PAGE = "/model-thumbnail.html";
export const MODEL_THUMBNAIL_SIZE = 320;
export const MODEL_THUMBNAIL_LIMIT = 768 * 1024;
const PNG_PREFIX = "data:image/png;base64,";
const PNG = /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]{21,}={0,2}$/;

/** ゲームランタイム側から受信したサムネイル Data URL を保存・表示する前に、正規の PNG 形式かつサイズ上限内であることを検証する。 */
export function isModelThumbnailPng(value: unknown): value is string {
  if (typeof value !== "string" || value.length >= MODEL_THUMBNAIL_LIMIT || !PNG.test(value)) return false;
  const header = atob(value.slice(PNG_PREFIX.length, PNG_PREFIX.length + 32));
  const size = (offset: number) => header.charCodeAt(offset + 2) * 256 + header.charCodeAt(offset + 3);
  const bounded = (offset: number) => header.charCodeAt(offset) === 0 && header.charCodeAt(offset + 1) === 0 && size(offset) > 0 && size(offset) <= MODEL_THUMBNAIL_SIZE;
  return header.slice(12, 16) === "IHDR" && bounded(16) && bounded(20);
}

export interface ModelThumbnailAsset {
  kind: "characters" | "images" | "others";
  path: string;
}

export interface ModelThumbnailTarget {
  who: string;
  appearance: string;
  name: string;
  variant: CastVariant;
}

export interface ModelThumbnail {
  png: string;
  assets: ModelThumbnailAsset[];
}

export interface ModelThumbnailRequest extends ModelThumbnailTarget {
  type: "liminalia:model-thumbnail";
  id: number;
  size: number;
}

export type ModelThumbnailReply =
  | { type: "liminalia:model-thumbnail-ready" }
  | { type: "liminalia:model-thumbnail-result"; id: number; thumbnail: ModelThumbnail | null };
