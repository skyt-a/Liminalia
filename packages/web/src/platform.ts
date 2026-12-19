import type { Platform } from "@liminalia/runtime";

/**
 * 実行環境のプラットフォーム判定（シナリオ式の platform() / app() で参照）。
 * - device: スマートフォン・タブレット（iPhone, iPad, Android。マルチタッチ対応の iPadOS を含む）は "mobile"、それ以外は "pc"
 * - app: デスクトップ版アプリ（window.liminaliaDesktop / liminaliaPortablePlayer）またはモバイルネイティブアプリ（iOS WKWebView / Android WebView）なら true
 */
export function detectPlatform(): Platform {
  if (typeof navigator === "undefined") return { device: "pc", app: false };
  const ua = navigator.userAgent;
  const data = (navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData;
  // iPadOS のデスクトップ表示 Safari は UA が Macintosh になるため maxTouchPoints で判別する
  const ipad = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
  const mobile = data?.mobile === true || /Android|iPhone|iPad|iPod|Mobile/.test(ua) || ipad;
  const w = typeof window === "undefined" ? undefined : (window as Window & { liminaliaDesktop?: unknown; liminaliaPortablePlayer?: boolean; webkit?: { messageHandlers?: unknown } });
  // モバイルアプリ判定: iOS は Safari トークンを含まず messageHandlers を持つ WKWebView、Android は UA の WebView トークン（; wv)）で判別する
  const iosApp = /iPhone|iPad|iPod/.test(ua) || ipad ? !/Safari\//.test(ua) && !!w?.webkit?.messageHandlers : false;
  const androidApp = /Android/.test(ua) && /; wv\)/.test(ua);
  return { device: mobile ? "mobile" : "pc", app: !!w?.liminaliaDesktop || w?.liminaliaPortablePlayer === true || iosApp || androidApp };
}
