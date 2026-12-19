/**
 * 外部プラットフォームの実績連携ブリッジ。
 * デスクトップ版は Electron preload の liminaliaDesktop（Steam 等: store.cjs）、モバイル版はネイティブブリッジ
 * （iOS は window.webkit.messageHandlers.liminaliaAchievements 経由の Game Center、Android は window.LiminaliaAchievements 経由の Google Play Games:
 * packages/cli の mobile/achievements.ts）へ通知する。連携先がない環境（通常の Web 版）では何もしない。
 */
export interface AchievementSink {
  onAchievement?(id: string): void;
  onAchievementProgress?(id: string, value: number, goal: number): void;
}

/** モバイルアプリ側の WebView が公開する実績連携ネイティブブリッジの型定義。 */
interface NativeWindow {
  webkit?: { messageHandlers?: { liminaliaAchievements?: { postMessage(message: string): void } } };
  LiminaliaAchievements?: { call(message: string): void };
}

/** モバイルネイティブ側へ実績解除・進捗 JSON を送信する関数を返す（ブリッジが存在しない環境では null）。 */
export function nativeAchievements(w: NativeWindow): ((message: { method: "unlock" | "progress"; id: string; value?: number; goal?: number }) => void) | null {
  const ios = w.webkit?.messageHandlers?.liminaliaAchievements;
  const android = w.LiminaliaAchievements;
  if (ios) return (m) => ios.postMessage(JSON.stringify(m));
  if (android) return (m) => android.call(JSON.stringify(m));
  return null;
}

export function achievementSink(): AchievementSink {
  if (typeof window === "undefined") return {};
  const desktop = window.liminaliaDesktop;
  if (desktop?.achievement) {
    const out: AchievementSink = { onAchievement: (id) => desktop.achievement!(id) };
    if (desktop.achievementProgress) out.onAchievementProgress = (id, value, goal) => desktop.achievementProgress!(id, value, goal);
    return out;
  }
  const send = nativeAchievements(window as unknown as NativeWindow);
  if (!send) return {};
  return {
    onAchievement: (id) => send({ method: "unlock", id }),
    onAchievementProgress: (id, value, goal) => send({ method: "progress", id, value, goal }),
  };
}
