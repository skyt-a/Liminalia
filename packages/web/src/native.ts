/**
 * モバイルアプリ（packages/cli の mobile/android.ts, ios.ts）およびデスクトップ版が公開するネイティブブリッジのうち、
 * プレイヤー動作に関わる機能（アプリ終了、外部ブラウザ起動、スリープ抑止、振動）のラッパー。非対応環境では Web 標準 API にフォールバックする。
 */

/** Android アプリ側のネイティブブリッジ（window.LiminaliaApp、@JavascriptInterface）。 */
interface AndroidApp {
  quit?(): void;
  openUrl?(url: string): void;
  keepAwake?(on: boolean): void;
  /** 振動時間と休止時間（ミリ秒）の交互配列を表す JSON 文字列（空配列なら停止）。 */
  vibrate?(pattern: string): void;
}

function androidApp(): AndroidApp | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { LiminaliaApp?: AndroidApp }).LiminaliaApp ?? null;
}

/** iOS アプリ側のネイティブブリッジを取得する（window.webkit.messageHandlers.liminaliaApp、JSON 文字列を送信）。 */
function iosApp(): { postMessage(message: string): void } | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { webkit?: { messageHandlers?: { liminaliaApp?: { postMessage(message: string): void } } } }).webkit?.messageHandlers?.liminaliaApp ?? null;
}

/** iOS アプリ側のネイティブブリッジへメッセージを送信する（ブリッジが存在しない場合は false）。 */
function askIos(message: Record<string, unknown>): boolean {
  const ios = iosApp();
  if (!ios) return false;
  ios.postMessage(JSON.stringify(message));
  return true;
}

/**
 * 指定 URL を外部ブラウザで開く（@open-url）。モバイルアプリではゲーム用 WebView 内で遷移せず OS の標準ブラウザへ委譲し、
 * デスクトップ版および Web ブラウザ版では新規ウィンドウ（タブ）で開く。
 * 許可されていないスキームの URL（openableUrl が false）は何もしない（開発サーバー時はコンソールに警告を出力）。
 */
export function openExternal(url: string): void {
  if (!openableUrl(url)) {
    if (import.meta.hot) console.warn(`@open-url で開けるのは http、https、mailto の URL だけです: ${url}`);
    return;
  }
  const android = androidApp();
  if (typeof android?.openUrl === "function") return android.openUrl(url);
  if (askIos({ method: "open-url", url })) return;
  window.open(url, "_blank", "noopener");
}

/**
 * 外部で開くことを許可する URL か判定する。モバイル・デスクトップのネイティブ側仕様と揃え、絶対 URL の http / https / mailto のみ許可する。
 * 相対 URL（Web 版で同一オリジン内の任意パスを開けてしまう）や javascript: 等のスキームは拒否する。
 */
export function openableUrl(url: string): boolean {
  try {
    return ["http:", "https:", "mailto:"].includes(new URL(url).protocol);
  } catch {
    // 絶対 URL としてパースできない文字列（相対パスなど）は拒否する
    return false;
  }
}

/** ゲーム内からアプリ終了操作が可能か判定する（デスクトップ版および Android アプリのみ対応、iOS アプリと Web ブラウザは不可）。 */
export function canQuitApp(): boolean {
  if (typeof window === "undefined") return false;
  return !!window.liminaliaDesktop || typeof androidApp()?.quit === "function";
}

/** アプリを終了する（Android アプリは LiminaliaApp.quit、デスクトップ版は window.close）。 */
export function quitApp(): void {
  const android = androidApp();
  if (typeof android?.quit === "function") android.quit();
  else window.close();
}

// ---- 画面スリープ抑止（オート進行中・動画再生中） ----

/** 現在スリープを抑止している要因キーの集合（"auto", "movie" など）。1 件でも存在する間は画面消灯を抑止する。 */
const awake = new Set<string>();
/** ネイティブブリッジ側へ最後に通知したスリープ抑止状態。 */
let told = false;
/** Web ブラウザの Screen Wake Lock ハンドル。 */
let lock: { released: boolean; release(): Promise<void> } | null = null;
let watching = false;

type WakeLockApi = { request(type: "screen"): Promise<{ released: boolean; release(): Promise<void> }> };

/**
 * 画面スリープ（自動消灯）の抑止状態を要因（reason）単位で有効化／解除する。1 つでも有効な要因があれば抑止を維持する。
 * Android は FLAG_KEEP_SCREEN_ON、iOS は isIdleTimerDisabled、デスクトップ版は preload の keepAwake（powerSaveBlocker）、
 * Web ブラウザは Screen Wake Lock API を使用する（タブ非表示で自動解除されるため再表示時に再取得する）。
 */
export function keepAwake(reason: string, on: boolean): void {
  if (on) awake.add(reason);
  else awake.delete(reason);
  const want = awake.size > 0;
  if (want === told) return;
  told = want;
  const android = androidApp();
  if (typeof android?.keepAwake === "function") return android.keepAwake(want);
  if (askIos({ method: "keep-awake", on: want })) return;
  const desktop = typeof window === "undefined" ? undefined : window.liminaliaDesktop?.keepAwake;
  if (desktop) return desktop(want);
  void browserLock(want);
}

/** 現在アクティブなスリープ抑止要因の一覧を返す（テストおよび開発ツール用）。 */
export function keepingAwake(): string[] {
  return [...awake];
}

async function browserLock(on: boolean): Promise<void> {
  if (typeof navigator === "undefined" || typeof document === "undefined") return;
  const api = (navigator as Navigator & { wakeLock?: WakeLockApi }).wakeLock;
  if (!api) return;
  if (!watching) {
    watching = true;
    // バックグラウンド移行で自動解除されるため、フォアグラウンド復帰時にまだ抑止が必要なら再取得する
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && awake.size > 0) void browserLock(true);
    });
  }
  if (!on) {
    const held = lock;
    lock = null;
    await held?.release().catch(() => undefined);
    return;
  }
  if ((lock && !lock.released) || document.visibilityState !== "visible") return;
  try {
    const got = await api.request("screen");
    // 非同期取得の完了前にすべての抑止要因が解除されていた場合は即座に解放する
    if (awake.size === 0) await got.release().catch(() => undefined);
    else lock = got;
  } catch {
    // 省電力モード等で Wake Lock が拒否されてもゲーム進行には影響しないため無視する
    lock = null;
  }
}

// ---- 振動（@vibrate） ----

type Actuator = { playEffect(type: "dual-rumble", params: { duration: number; startDelay?: number; strongMagnitude?: number; weakMagnitude?: number }): Promise<unknown>; reset?(): Promise<unknown> };

/** ゲームパッド連続振動パターン用の予約タイマー配列（停止・上書き時にクリアする）。 */
const rumbleTimers: ReturnType<typeof setTimeout>[] = [];

/**
 * デバイスを振動させる（pattern は振動時間と休止時間のミリ秒配列、空または実振動 0 なら停止）。
 * Android は VIBRATE 権限による端末振動、iOS は Core Haptics、Web ブラウザは Vibration API を使用し、振動対応ゲームパッドが接続されていれば同時に振動させる。
 */
export function vibrate(pattern: readonly number[]): void {
  const times = pattern.map((n) => Math.max(0, Math.round(n)));
  const stop = !times.some((n, i) => i % 2 === 0 && n > 0);
  rumble(stop ? [] : times);
  const android = androidApp();
  if (typeof android?.vibrate === "function") return android.vibrate(JSON.stringify(stop ? [] : times));
  if (askIos({ method: "haptic", pattern: stop ? [] : times })) return;
  if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") navigator.vibrate(stop ? 0 : times);
}

/** 接続中の振動対応ゲームパッドを指定パターンに従って振動させる（空または停止指定時はリセット）。 */
function rumble(times: readonly number[]): void {
  for (const t of rumbleTimers.splice(0)) clearTimeout(t);
  if (typeof navigator === "undefined" || typeof navigator.getGamepads !== "function") return;
  const actuators = [...navigator.getGamepads()].flatMap((p) => {
    const a = (p as (Gamepad & { vibrationActuator?: Actuator | null }) | null)?.vibrationActuator;
    return a && typeof a.playEffect === "function" ? [a] : [];
  });
  if (actuators.length === 0) return;
  if (times.length === 0) {
    for (const a of actuators) void a.reset?.().catch(() => undefined);
    return;
  }
  // playEffect を連続呼び出しすると直前の振動が上書きされるため、各振動区間の開始オフセットに合わせてタイマー予約する
  let at = 0;
  times.forEach((ms, i) => {
    if (i % 2 === 0 && ms > 0) rumbleTimers.push(setTimeout(() => actuators.forEach((a) => void a.playEffect("dual-rumble", { duration: Math.min(ms, 5000), strongMagnitude: 1, weakMagnitude: 1 }).catch(() => undefined)), at));
    at += ms;
  });
}
