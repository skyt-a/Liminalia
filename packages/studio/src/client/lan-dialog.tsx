import { createSignal, Match, onSettled, Show, Switch } from "solid-js";
import { Portal } from "@solidjs/web";
import { pushLayer } from "./ui/layers.tsx";
import { closeOnOutside } from "./confirm-dialog.tsx";
import { STUDIO_PAGE } from "../protocol.ts";
import { S } from "./strings.ts";

/** QR コード中央に重ねるアプリアイコン SVG（`studio-desktop/resources/icon-small.svg` と同一デザイン）。 */
const APP_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="f-sky" x1="0.15" y1="0" x2="0.6" y2="1"><stop offset="0" stop-color="#8e7ae6"/><stop offset="0.55" stop-color="#654dc4"/><stop offset="1" stop-color="#2f265f"/></linearGradient><linearGradient id="f-light" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe7a3"/><stop offset="1" stop-color="#ffc53d"/></linearGradient></defs><rect width="100" height="100" rx="22.5" fill="url(#f-sky)"/><path d="M31 80V43a19 19 0 0 1 38 0v37z" fill="url(#f-light)"/><path d="M31 43.5L46 37.5V86L31 80z" fill="#f4f0fe"/><path d="M31 80V43a19 19 0 0 1 38 0v37" fill="none" stroke="#fff" stroke-width="7" stroke-linejoin="round"/><path d="M80 11Q80 20 89 20Q80 20 80 29Q80 20 71 20Q80 20 80 11Z" fill="#fff"/></svg>`;
const APP_ICON_URL = `data:image/svg+xml,${encodeURIComponent(APP_ICON)}`;

/**
 * デスクトップ版の「スマホと接続」ダイアログ（「…」メニューから起動）。同一 Wi-Fi 上のスマートフォンで QR コードを読み取ると、
 * 読み取った1台のみが Mac 側の開発サーバーへ接続できる。ポート開閉とトークン管理は `studio-desktop` の `engine/lan.ts` が担う。
 */
let opened: HTMLDialogElement | undefined;

/** ダイアログを閉じても接続状態（発行済み QR コード）を維持するため、単一の `<dialog>` インスタンスを使い回す。 */
export function showLanDialog(): void {
  if (!opened) opened = buildLanDialog();
  opened.showModal();
  opened.querySelector<HTMLButtonElement>("footer button.primary")?.focus();
}

/** LAN テストプレイ共有ダイアログを開く（共有状態はホスト側が保持するため、閉じた後やリロード後も同じリンクを再表示できる）。 */
export function showLanPlayDialog(save: () => Promise<void>): void {
  let dialog!: HTMLDialogElement;
  const remove = pushLayer(() => {
    dialog = (<LanDialog play closed={() => remove()} call={async (action, trusted) => {
      if (action === "start") await save();
      return call(action, trusted, true);
    }} />) as HTMLDialogElement;
    return <Portal>{dialog}</Portal>;
  });
  dialog.showModal();
}

/** 開発サーバーの LAN 共有制御 API レスポンス。 */
export interface LanAnswer {
  error?: string;
  confirmHttp?: boolean;
  certificate?: boolean;
  url?: string;
  qr?: string;
}

async function call(action: "start" | "stop" | "status", trusted = false, play = false): Promise<LanAnswer> {
  const r = await fetch(`/__lan/control?action=${action}${play ? "&mode=play" : ""}`, { method: "POST", headers: { "X-Liminalia-Lan": "1", ...(trusted ? { "X-Liminalia-Trusted-Network": "1" } : {}) } });
  // 非 JSON レスポンスの場合は空オブジェクトとして扱いステータス判定へ進む
  const data = (await r.json().catch(() => ({}))) as LanAnswer;
  if (!r.ok) throw new Error(data.certificate ? S.lan.certificate : data.error ?? S.lan.failed);
  // スマートフォン側で QR コードを読み取っている間に、Mac 側でモバイル向けバンドルを事前ウォームアップしておく
  if (!play && action === "start" && data.qr) {
    void fetch(`${STUDIO_PAGE}?lan=1&phone-entry=1`).catch(() => { /* 事前ウォームアップ用のため失敗しても無視し、実機アクセス時に通常取得させる */ });
    void fetch("/?studio=1&lan=1").catch(() => { /* 事前ウォームアップ用のため失敗しても無視し、実機アクセス時に通常取得させる */ });
  }
  return data;
}

function buildLanDialog(): HTMLDialogElement {
  // 発行済み QR コードを保持するため単一の dialog を Studio ルートのレイヤーホスト（ui/layers.tsx）に常駐させる
  let dialog!: HTMLDialogElement;
  pushLayer(() => {
    dialog = (<LanDialog call={call} />) as HTMLDialogElement;
    return <Portal>{dialog}</Portal>;
  });
  return dialog;
}

/** ダイアログ内の結果表示状態（ステータスメッセージ、または発行された URL と QR コード SVG）。 */
type LanResult = { status: string } | { url: string; qr: string };

export function LanDialog(props: { play?: boolean; closed?(): void; call(action: "start" | "stop" | "status", trusted?: boolean): Promise<LanAnswer> }) {
  const T = props.play ? S.lanPlay : S.lan;
  const titleId = props.play ? "lan-play-title" : "lan-dialog-title";
  let dialog!: HTMLDialogElement;
  const [result, setResult] = createSignal<LanResult | null>(null);
  // QR コード発行中かどうか（「停止」ボタンを表示し、開始ボタンを「新しい QR コード」に切り替える）
  const [live, setLive] = createSignal(false);
  const [starting, setStarting] = createSignal(false);
  const [checking, setChecking] = createSignal(!!props.play);
  const [copied, setCopied] = createSignal(false);
  const [confirmHttp, setConfirmHttp] = createSignal(false);
  const [trusted, setTrusted] = createSignal(false);
  onSettled(() => {
    if (props.play) void props.call("status").then(data => {
      if (data.url && data.qr) { setResult({ url: data.url, qr: data.qr }); setLive(true); }
    }).catch((e: unknown) => say(message(e))).finally(() => setChecking(false));
  });
  const [stopping, setStopping] = createSignal(false);
  const message = (e: unknown) => (e instanceof Error && e.message ? e.message : T.failed);
  const say = (text: string) => setResult({ status: text });
  const start = () => {
    setStarting(true);
    setCopied(false);
    void props
      .call("start", confirmHttp() && trusted())
      .then((data) => {
        if (data.confirmHttp) {
          setConfirmHttp(true);
          setTrusted(false);
          return;
        }
        setConfirmHttp(false);
        setTrusted(false);
        if (!data.url || !data.qr) throw new Error(T.failed);
        setResult({ url: data.url, qr: data.qr });
        setLive(true);
      })
      .catch((e: unknown) => say(message(e)))
      .finally(() => setStarting(false));
  };
  const stop = () => {
    setStopping(true);
    void props
      .call("stop")
      .then(() => {
        say(T.stopped);
        setConfirmHttp(false);
        setTrusted(false);
        setLive(false);
      })
      .catch((e: unknown) => say(message(e)))
      .finally(() => setStopping(false));
  };
  const status = () => {
    const r = result();
    return r && "status" in r ? r.status : null;
  };
  const qr = () => {
    const r = result();
    return r && "qr" in r ? r : null;
  };
  return (
    <dialog ref={dialog} class="dialog lan-dialog" aria-labelledby={titleId} onClose={() => { setTrusted(false); setConfirmHttp(false); props.closed?.(); }} onMouseDown={closeOnOutside}>
      <h3 id={titleId}>{T.title}</h3>
      <p class="lan-intro">{T.description}</p>
      <Show when={confirmHttp()}>
        <p class="lan-note" role="alert">{S.lan.warning}</p>
        <label><input type="checkbox" checked={trusted()} onChange={e => setTrusted(e.currentTarget.checked)} /> {S.lan.trusted}</label>
      </Show>
      <div class="lan-result" aria-live="polite">
        <Show when={props.play && starting()}><p class="lan-status">{S.lanPlay.preparing}</p></Show>
        <Switch>
          <Match when={status()}>{(text) => <p class="lan-status">{text()}</p>}</Match>
          <Match when={qr()}>
            {(q) => (
              <>
                <div class="lan-qr">
                  <img class="lan-qr-code" src={q().qr} alt={T.qrAlt} />
                  <Show when={!props.play}><img class="lan-qr-icon" src={APP_ICON_URL} alt="" /></Show>
                </div>
                <p class="lan-note">{T.expires}</p>
                <input type="text" class="mono lan-url" value={q().url} readonly aria-label={T.url} spellcheck="false" onFocus={(e) => e.currentTarget.select()} />
              </>
            )}
          </Match>
        </Switch>
      </div>
      <footer>
        <button type="button" class="ghost" hidden={!live()} disabled={stopping()} onClick={stop}>
          {T.stop}
        </button>
        <span class="lan-spacer" />
        <button type="button" class="ghost" onClick={() => dialog.close()}>
          {T.close}
        </button>
        <Show when={props.play && live()} fallback={
          <button type="button" class="primary" disabled={checking() || starting() || stopping() || (confirmHttp() && !trusted())} onClick={start}>
            {confirmHttp() ? S.lan.startHttp : live() ? S.lan.newQr : T.start}
          </button>
        }>
          <button type="button" class="primary" disabled={stopping()} onClick={() => {
            const link = qr();
            if (!link) return;
            const selectUrl = () => dialog.querySelector("input")?.select();
            if (navigator.clipboard) void navigator.clipboard.writeText(link.url).then(() => setCopied(true), selectUrl);
            else selectUrl();
          }}>{copied() ? S.lanPlay.copied : S.lanPlay.copy}</button>
        </Show>
      </footer>
    </dialog>
  );
}
