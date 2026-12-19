import type { Diagnostic } from "@liminalia/lang";
import type { TestPlayDesktopApi, TestPlayDiagnostic, TestPlayMessage } from "@liminalia/studio/protocol";
import { devText } from "./dev-language.ts";
import type { SystemController } from "./plugin.ts";
import "./play-dev.css";

/**
 * テストプレイ画面（開発サーバーのプレイヤー。Studio 埋め込みプレビューや設定プレビューを除く）用の開発支援ツール。製品ビルドには含まれない。
 * - シナリオ更新時にステージ上部へ「シナリオが変わりました」「この場所から読み直す」バナーを表示する。再読み込み時は現在状態を保持したまま
 *   シナリオを再取得して同じ位置から再開する（SystemController.reloadHere、未対応時は loadSave → ページリロードの順、⇧R でも実行可能）
 * - ⇧E またはメニュー「このページをシナリオで開く」で、現在ページ（選択肢表示中はその選択肢）の該当行を Studio エディタで開く
 * - ランタイム診断（アセット欠損や式評価エラー等）の件数を右上バッジに表示し、クリックで操作メニューと診断一覧（クリックで Studio の該当行へジャンプ）を開く。
 *   診断内容は Studio のチェックパネルにも「テストプレイ」カテゴリで送信する
 * - M キーまたはメニュー「コメントを追加」で現在ページへのコメント入力カードを開く。
 *   プレイヤーからは位置（ファイル・行）、本文、スクリーンショット添付フラグ、AI 送信フラグのみを Studio へ送信し、
 *   reviews/ への保存と再現スクリーンショット撮影は Studio および開発サーバー側で行う（プレイヤー自身はファイル読み書き API を持たない）
 * Studio との通信は、デスクトップ版 Studio のテストプレイウィンドウでは preload ブリッジ（window.liminaliaTestPlay）、
 * ブラウザでは Vite HMR WebSocket を介して行う（ゲームと Studio でポートが異なるため BroadcastChannel ではなくサーバー中継を使う）。
 * ショートカットは ⇧R、⇧E、M を使用し、テストプレイ時はプロジェクト側のキー割り当て（M の既定ミュート等）より優先して捕捉する。
 */

/** @liminalia/studio の protocol.ts（TEST_PLAY_CHANNEL / TEST_PLAY_GLOBAL）と同一の通信識別子（プレイヤー側から studio パッケージを直接参照しないため再定義）。 */
const CHANNEL = "liminalia:test-play";
const GLOBAL = "liminaliaTestPlay";
/** Studio が「シナリオで開く」等の要求を受理したか確認する ACK 待機タイムアウト（ミリ秒、ブラウザ接続時）。 */
const ACK_TIMEOUT = 1000;
/** Studio がコメントを reviews/ に保存して応答を返すまでのタイムアウト（ミリ秒）。 */
const COMMENT_TIMEOUT = 6000;
/** 1 つの Studio タブから rejected が返った後、別タブからの saved 応答を待つ猶予時間（ミリ秒）。 */
const REJECT_GRACE = 700;
/** コメント本文の最大文字数（@liminalia/studio の TEST_PLAY_COMMENT_MAX と同一）。 */
const COMMENT_MAX = 2000;
/** 右上バッジおよび Studio へ転送しないランタイム診断コード（コンソール出力のみ行う）。 */
const IGNORED = new Set(["save-relocated"]);
/** 保持するランタイム診断の最大件数（超過時は古いものから破棄）。 */
const PROBLEM_LIMIT = 200;

export interface PlayDevOptions {
  /** 開発支援 UI をマウントするステージ要素。 */
  stage: HTMLElement;
  system: SystemController;
  /** 現在表示中のページ位置を返す関数（選択肢表示中はその選択肢の行、未表示時は null）。 */
  page(): { file: string; line: number } | null;
  /** Vite HMR クライアント（import.meta.hot）。 */
  hot: Pick<NonNullable<ImportMeta["hot"]>, "on" | "send">;
  /** 右上の開発メニューボタンを表示するか（自動撮影等の ?autostart=1 では非表示）。 */
  corner: boolean;
  /** 右上に開発用の行番号ステータスが表示されているか（true ならその下段に配置する）。 */
  belowStatus: boolean;
  /**
   * コメント機能（M キー、メニューのコメント項目、コメントカード、未解決件数表示）を有効にするか。
   * AI ドラフト再生時（作業コピーで行番号が本体と一致しない）および Studio 内埋め込みの案比較ビューでは false にする。
   */
  comment: boolean;
}

export interface PlayDev {
  /** ランタイム診断を受け取る（main.ts の onDiagnostic から転送）。 */
  diagnostic(d: Diagnostic): void;
  /** シナリオを再読み込みして現在位置から再開する。 */
  reloadHere(): Promise<void>;
  /** 現在ページのシナリオ行を Studio で開く（Studio が応答したら true）。 */
  openHere(): Promise<boolean>;
  /** 現在ページに対するコメント追加カードを開く（表示できたら true、ページ未表示時はバナーを出して false）。 */
  commentHere(): boolean;
}

type Comment = Extract<TestPlayMessage, { type: "test-play-comment" }>;
type Asked = Extract<TestPlayMessage, { type: "test-play-open" | "test-play-reviews" }>;
/** コメント送信結果（saved: Studio が保存完了、rejected: 受信したが保存対象外、closed: Studio 未起動で応答なし）。 */
type Sent = "saved" | "rejected" | "closed";

interface StudioLink {
  send(m: TestPlayMessage): void;
  /** Studio へ遷移要求（シナリオ行ジャンプ、コメント一覧表示）を送り、受理されたか返す。 */
  open(m: Asked): Promise<boolean>;
  /** Studio へコメント追加要求を送り、保存結果を返す。 */
  comment(m: Comment): Promise<Sent>;
}

/**
 * Studio との通信リンクを構築する。デスクトップ版テストプレイウィンドウでは preload API、ブラウザでは Vite HMR WebSocket を使用する。
 * Studio からのプッシュ通知（未解決コメント件数や AI 有効状態）は onReply に渡す。
 */
function studioLink(hot: PlayDevOptions["hot"], onReply: (m: TestPlayMessage) => void): StudioLink {
  /** ACK 応答待ちのリクエストマップ（リクエスト ID → 解決コールバック）。 */
  const waiting = new Map<string, (ok: boolean) => void>();
  const received = (m: TestPlayMessage) => {
    if (!m || typeof m !== "object") return;
    if (m.type === "test-play-ack") waiting.get(m.id)?.(m.ok !== false);
    else onReply(m);
  };
  /** 指定 ID の応答を待機する。ok=true が届けば "saved"、ok=false のみなら "rejected"、タイムアウト時は "closed" を返す。 */
  const answer = (id: string, timeout: number): Promise<Sent> =>
    new Promise<Sent>((resolve) => {
      let rejected: ReturnType<typeof setTimeout> | null = null;
      const done = (r: Sent) => {
        clearTimeout(timer);
        if (rejected) clearTimeout(rejected);
        waiting.delete(id);
        resolve(r);
      };
      const timer = setTimeout(() => done("closed"), timeout);
      waiting.set(id, (ok) => {
        if (ok) done("saved");
        // Studio を複数タブで開いている場合、片方が保存し他方が重複として false を返すことがあるため、成功応答を少し待つ
        else rejected ??= setTimeout(() => done("rejected"), REJECT_GRACE);
      });
    });
  const desktop = (window as unknown as Record<string, TestPlayDesktopApi | undefined>)[GLOBAL];
  if (desktop && typeof desktop.send === "function") {
    const replies = typeof desktop.onMessage === "function";
    if (replies) desktop.onMessage!(received);
    return {
      send: (m) => void desktop.send(m).catch(() => false),
      open: (m) => desktop.send(m).catch(() => false),
      comment: async (m) => {
        const wait = replies ? answer(m.id, COMMENT_TIMEOUT) : null;
        const delivered = await desktop.send(m).catch(() => {
          // IPC 送信に失敗した場合は Studio 未起動（closed）として扱い、カード上に「Studio が開いていません」を表示する
          return false;
        });
        if (!delivered) {
          waiting.get(m.id)?.(false);
          return "closed";
        }
        // onMessage 非対応の旧版デスクトップブリッジでは IPC 送信成功をもって saved とみなす
        return wait ?? "saved";
      },
    };
  }
  hot.on(CHANNEL, received);
  return {
    send: (m) => hot.send(CHANNEL, m),
    open: (m) => {
      const r = answer(m.id, ACK_TIMEOUT).then((x) => x === "saved");
      hot.send(CHANNEL, m);
      return r;
    },
    comment: (m) => {
      const r = answer(m.id, COMMENT_TIMEOUT);
      hot.send(CHANNEL, m);
      return r;
    },
  };
}

/** メッセージ ID・セッション ID 生成（英小文字＋数字。コメント ID は Studio 側で reviews/ のファイル名にも使用される）。 */
const id = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** コメント送信ショートカット表記（Apple 端末は ⌘↩、それ以外は Ctrl+↩）。 */
const SUBMIT_KEYS = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘↩" : "Ctrl+↩";

/** メニューボタン用の三点リーダーアイコン（16px SVG）を生成する。 */
function dots(): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(NS, "path");
  path.setAttribute("d", "M3 8h.01M8 8h.01M13 8h.01");
  svg.append(path);
  return svg;
}

export function installPlayDev(o: PlayDevOptions): PlayDev {
  /** Studio から通知された未解決コメント件数と AI 機能有効フラグ（初回受信までは null）。 */
  let comments: { count: number; ai: boolean } | null = null;
  const link = studioLink(o.hot, (m) => {
    if (!o.comment || m.type !== "test-play-comments" || !Number.isInteger(m.count) || m.count < 0) return;
    comments = { count: m.count, ai: m.ai === true };
    paintEntry();
    paintCard();
  });
  const session = id();
  link.send({ type: "test-play-start", session });

  const problems: TestPlayDiagnostic[] = [];
  const seen = new Set<string>();
  let banner: HTMLElement | null = null;
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  let menu: HTMLElement | null = null;
  /** 現在開いているコメント追加カードの状態（閉じていれば null。at はカードを開いた時点のページ位置）。 */
  let card: { el: HTMLElement; at: { file: string; line: number }; input: HTMLTextAreaElement; pin: HTMLElement; post: HTMLButtonElement; fix: HTMLButtonElement; note: HTMLElement; shot: boolean; busy: boolean } | null = null;

  /** オーバーレイ上のクリック・ホイール・ポインタ操作が背面のページ送りに伝播しないよう遮断する。 */
  const shield = (el: HTMLElement) => {
    for (const type of ["click", "wheel", "pointerdown", "pointerup", "contextmenu"] as const) el.addEventListener(type, (e) => e.stopPropagation());
  };
  const button = (text: string, run: () => void, extra: Partial<HTMLButtonElement> & { keys?: string } = {}): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = text;
    if (extra.className) b.className = extra.className;
    if (extra.title) b.title = extra.title;
    if (extra.keys) b.setAttribute("aria-keyshortcuts", extra.keys);
    b.addEventListener("click", () => run());
    return b;
  };

  // ---- 右上トリガーボタン（コメント件数・診断件数バッジ）とメニュー ----

  const corner = document.createElement("div");
  corner.className = `lm-play-dev${o.belowStatus ? " is-below" : ""}`;
  shield(corner);
  const side = document.createElement("div");
  side.className = "lm-play-dev-side";
  const entry = button("", () => toggleMenu(), { className: "lm-play-dev-entry" });
  entry.setAttribute("aria-label", devText("テストプレイツール", "Test play tools"));
  entry.setAttribute("aria-haspopup", "true");
  entry.setAttribute("aria-expanded", "false");
  const entryText = document.createElement("span");
  entryText.className = "lm-play-dev-comments";
  const entryProblems = document.createElement("span");
  entryProblems.className = "lm-play-dev-count";
  entry.append(dots(), entryText, entryProblems);
  side.append(entry);
  corner.append(side);
  if (o.corner) o.stage.append(corner);

  const paintEntry = () => {
    const errors = problems.filter((p) => p.severity === "error").length;
    const warnings = problems.length - errors;
    entryProblems.classList.toggle("is-error", errors > 0);
    entryProblems.classList.toggle("is-warning", errors === 0 && warnings > 0);
    entryProblems.textContent = errors > 0 ? devText(`エラー ${errors}`, `${errors} ${errors === 1 ? "error" : "errors"}`) : warnings > 0 ? devText(`警告 ${warnings}`, `${warnings} ${warnings === 1 ? "warning" : "warnings"}`) : "";
    entryProblems.hidden = problems.length === 0;
    // 未解決コメント件数を表示（0 件または未受信時はラベルのみ、コメント機能無効時は三点アイコンのみ表示）
    const n = comments?.count ?? 0;
    entryText.textContent = !o.comment ? "" : n > 0 ? devText(`コメント ${n}`, `${n} ${n === 1 ? "comment" : "comments"}`) : devText("コメント", "Comments");
    entryText.hidden = !o.comment;
    if (menu) renderMenu();
  };

  function toggleMenu(): void {
    if (menu) closeMenu();
    else {
      menu = document.createElement("div");
      menu.className = "lm-play-dev-menu";
      menu.setAttribute("role", "menu");
      side.append(menu);
      entry.setAttribute("aria-expanded", "true");
      renderMenu();
      (menu.querySelector("button") as HTMLButtonElement | null)?.focus();
    }
  }

  function closeMenu(): void {
    menu?.remove();
    menu = null;
    entry.setAttribute("aria-expanded", "false");
  }

  /** ドロップダウンメニューの 1 項目（ラベル＋右端ショートカット表記）を生成する。 */
  const item = (text: string, run: () => void, keys?: { label: string; aria: string }): HTMLButtonElement => {
    const b = button(text, run, keys ? { keys: keys.aria } : {});
    b.setAttribute("role", "menuitem");
    if (keys) {
      const k = document.createElement("span");
      k.className = "lm-play-dev-keys";
      k.textContent = keys.label;
      b.append(k);
    }
    return b;
  };

  function renderMenu(): void {
    if (!menu) return;
    const add = item(devText("コメントを追加", "Add a comment"), () => void api.commentHere(), { label: "M", aria: "M" });
    // コメントカード表示中は「コメントを追加」項目に aria-current を付与する
    if (card) add.setAttribute("aria-current", "true");
    const items: HTMLElement[] = [
      ...(o.comment ? [add] : []),
      item(devText("この場所から読み直す", "Reload from here"), () => (closeMenu(), void api.reloadHere()), { label: "⇧R", aria: "Shift+R" }),
      item(devText("このページをシナリオで開く", "Open this page in the script"), () => (closeMenu(), void api.openHere()), { label: "⇧E", aria: "Shift+E" }),
      ...(o.comment ? [item(devText("コメントの一覧を Studio で開く", "Open the comment list in Studio"), () => (closeMenu(), void openReviews()))] : []),
    ];
    menu.replaceChildren(...items);
    if (problems.length === 0) return;
    const list = document.createElement("ul");
    list.className = "lm-play-dev-problems";
    for (const p of problems) {
      const li = document.createElement("li");
      const b = button("", () => (closeMenu(), void send(p.file, p.line)), { className: `is-${p.severity}` });
      b.setAttribute("role", "menuitem");
      const where = document.createElement("span");
      where.className = "lm-play-dev-where";
      where.textContent = `${p.file}.lim ${p.line}`;
      const text = document.createElement("span");
      text.textContent = p.message;
      b.append(where, text);
      li.append(b);
      list.append(li);
    }
    menu.append(list);
  }

  // ---- コメント追加カード ----

  /** カード内の連番バッジ、送信ボタン活性状態、「AI で修正」ボタン表示有無を更新する。 */
  function paintCard(): void {
    if (!card) return;
    card.pin.textContent = String((comments?.count ?? 0) + 1);
    const empty = card.input.value.trim() === "";
    card.post.disabled = empty || card.busy;
    card.fix.disabled = empty || card.busy;
    // 「AI で修正」ボタンは Studio 側で AI 連携が有効な場合のみ表示する
    card.fix.hidden = comments?.ai !== true;
  }

  function closeCard(): void {
    card?.el.remove();
    card = null;
    if (menu) renderMenu();
  }

  function openCard(at: { file: string; line: number }): void {
    if (card) {
      card.input.focus();
      return;
    }
    const el = document.createElement("div");
    el.className = "lm-play-dev-card";
    el.setAttribute("role", "group");
    el.setAttribute("aria-label", devText("コメントを追加", "Add a comment"));
    const pin = document.createElement("span");
    pin.className = "lm-play-dev-pin";
    const title = document.createElement("b");
    title.textContent = devText("この場面にコメント", "Comment on this scene");
    const where = document.createElement("span");
    where.textContent = devText(`${at.file}.lim ${at.line} 行、`, `${at.file}.lim line ${at.line}, `);
    // スクリーンショット添付トグル（実際のキャプチャ再現は開発サーバー側で行うため真偽値のみ送信する）
    const shot = button(devText("スクリーンショットを添付", "attach a screenshot"), () => {
      if (!card) return;
      card.shot = !card.shot;
      shot.setAttribute("aria-checked", card.shot ? "true" : "false");
    }, { className: "lm-play-dev-shot" });
    shot.setAttribute("role", "checkbox");
    shot.setAttribute("aria-checked", "true");
    const sub = document.createElement("span");
    sub.className = "lm-play-dev-sub";
    sub.append(where, shot);
    const names = document.createElement("div");
    names.className = "lm-play-dev-card-names";
    names.append(title, sub);
    const head = document.createElement("div");
    head.className = "lm-play-dev-card-head";
    head.append(pin, names);
    const input = document.createElement("textarea");
    input.className = "lm-play-dev-input";
    input.rows = 2;
    input.maxLength = COMMENT_MAX;
    input.placeholder = devText("コメントを入力", "Write a comment");
    input.setAttribute("aria-label", input.placeholder);
    input.addEventListener("input", () => paintCard());
    const note = document.createElement("p");
    note.className = "lm-play-dev-note";
    note.setAttribute("role", "status");
    note.hidden = true;
    const post = button(devText("コメント", "Comment"), () => void submit(false), { className: "is-primary" });
    const kbd = document.createElement("kbd");
    kbd.textContent = SUBMIT_KEYS;
    post.append(kbd);
    const fix = button(devText("AI で修正", "Fix with AI"), () => void submit(true), { className: "lm-play-dev-fix" });
    const spacer = document.createElement("span");
    spacer.className = "lm-play-dev-spacer";
    const cancel = button(devText("キャンセル", "Cancel"), () => closeCard(), { className: "is-ghost" });
    const acts = document.createElement("div");
    acts.className = "lm-play-dev-card-acts";
    acts.append(post, fix, spacer, cancel);
    el.append(head, input, note, acts);
    corner.prepend(el);
    card = { el, at, input, pin, post, fix, note, shot: true, busy: false };
    paintCard();
    if (menu) renderMenu();
    input.focus();
  }

  /** コメントを Studio へ送信する（ai=true なら保存後に Studio の AI チャット入力欄へ添付する）。失敗時は入力テキストを保持する。 */
  async function submit(ai: boolean): Promise<void> {
    const c = card;
    const body = c?.input.value.trim() ?? "";
    if (!c || body === "" || c.busy) return;
    c.busy = true;
    c.note.hidden = true;
    paintCard();
    const result = await link.comment({ type: "test-play-comment", id: id(), session, file: c.at.file, line: c.at.line, body: body.slice(0, COMMENT_MAX), shot: c.shot, ai: ai && comments?.ai === true });
    c.busy = false;
    if (card !== c) return;
    if (result === "saved") {
      closeCard();
      closeMenu();
      // Studio 側の AI 入力欄での後続状態までは関知せず、送信完了バナーを表示してカードを閉じる
      showBanner(ai ? devText("コメントを追加し、Studio の AI に渡しました", "Added the comment and passed it to Studio's AI") : devText("コメントを追加しました", "Added the comment"), [], 3000);
      return;
    }
    c.note.textContent = result === "closed" ? devText("Studio が開いていません", "Studio isn't open") : devText("コメントを追加できませんでした", "Couldn't add the comment");
    c.note.hidden = false;
    paintCard();
  }

  /** Studio 側でコメント一覧パネルを開く。 */
  async function openReviews(): Promise<void> {
    const ok = await link.open({ type: "test-play-reviews", id: id() });
    if (!ok) showBanner(devText("Studio が開いていません", "Studio isn't open"), [], 4000);
  }

  // ---- ステージ上部の通知バナー（シナリオ更新・Studio 未起動通知） ----

  function showBanner(text: string, actions: HTMLButtonElement[], until?: number): void {
    banner?.remove();
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = null;
    const b = document.createElement("div");
    b.className = "lm-play-dev-banner";
    b.setAttribute("role", "status");
    const span = document.createElement("span");
    span.textContent = text;
    b.append(span, ...actions, button(devText("閉じる", "Close"), () => hideBanner()));
    shield(b);
    o.stage.append(b);
    banner = b;
    if (until) toastTimer = setTimeout(() => hideBanner(), until);
  }

  function hideBanner(): void {
    banner?.remove();
    banner = null;
  }

  // シナリオ更新通知（vite.config.ts の SCENARIO_CHANGED_EVENT）: ゲーム本編プレイ中のみ再読み込みバナーを表示する
  o.hot.on("liminalia:scenario-changed", () => {
    if (o.system.mode !== "game" || !o.system.runtime) return;
    showBanner(devText("シナリオが変わりました", "The script changed"), [button(devText("この場所から読み直す", "Reload from here"), () => void api.reloadHere(), { className: "is-primary", title: "⇧R", keys: "Shift+R" })]);
  });

  async function send(file: string, line: number): Promise<boolean> {
    const ok = await link.open({ type: "test-play-open", id: id(), file, line });
    if (!ok) showBanner(devText("Studio が開いていません", "Studio isn't open"), [], 4000);
    return ok;
  }

  const api: PlayDev = {
    diagnostic(d) {
      // シナリオ編集に伴うセーブ行番号の再配置通知（save-relocated）はエラーではないため除外する
      if (IGNORED.has(d.code)) return;
      const key = `${d.file}:${d.line}:${d.code}:${d.message}`;
      if (seen.has(key)) return;
      seen.add(key);
      const p: TestPlayDiagnostic = { severity: d.severity, code: d.code, message: d.message, file: d.file, line: d.line };
      problems.push(p);
      if (problems.length > PROBLEM_LIMIT) problems.shift();
      link.send({ type: "test-play-diagnostic", session, diagnostic: p });
      paintEntry();
    },
    async reloadHere() {
      hideBanner();
      const system = o.system;
      if (system.reloadHere) {
        await system.reloadHere();
        return;
      }
      const rt = system.runtime;
      if (rt && system.loadSave) {
        await system.loadSave(rt.save());
        return;
      }
      location.reload();
    },
    async openHere() {
      const at = o.page();
      if (!at) return false;
      return send(at.file, at.line);
    },
    commentHere() {
      if (!o.comment) return false;
      const at = card?.at ?? o.page();
      if (!at) {
        showBanner(devText("コメントを追加できるページがありません", "There's no page to comment on"), [], 4000);
        return false;
      }
      openCard({ file: at.file, line: at.line });
      return true;
    },
  };
  paintEntry();

  // デスクトップ版テストプレイウィンドウのネイティブメニューコマンド（「この場所から読み直す」「このページをシナリオで開く」）を接続
  (window as unknown as Record<string, TestPlayDesktopApi | undefined>)[GLOBAL]?.onCommand?.((command) => {
    if (command === "reload") void api.reloadHere();
    else if (command === "open") void api.openHere();
  });

  // コメントカード内のキー操作がゲーム本編のページ送りやショートカットに漏れないよう伝播を止める。
  // Escape でカードを閉じ、⌘↩ / Ctrl+↩ で送信し、通常の文字入力やボタン上の Enter / Space はブラウザ既定動作に委ねる
  const inCard = (e: Event) => !!card && e.target instanceof Node && card.el.contains(e.target);
  for (const type of ["keyup", "keypress"] as const) {
    window.addEventListener(
      type,
      (e) => {
        if (inCard(e)) e.stopImmediatePropagation();
      },
      true,
    );
  }
  // ⇧R・⇧E・M ショートカットをキャプチャフェーズでプロジェクトのキー設定より先に処理する（テキスト入力欄フォーカス時は除外）。
  // M キーは右上 UI とコメント機能がともに有効な独立テストプレイ時のみ捕捉し、自動撮影・AI ドラフト・埋め込み比較ビューではゲーム側のキーとして残す
  window.addEventListener(
    "keydown",
    (e) => {
      if (inCard(e)) {
        e.stopImmediatePropagation();
        if (e.isComposing) return;
        if (e.key === "Escape") {
          e.preventDefault();
          closeCard();
        } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          void submit(false);
        }
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.repeat) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || t instanceof HTMLTextAreaElement || (t instanceof HTMLInputElement && !["checkbox", "radio", "button", "range"].includes(t.type)))) return;
      const key = e.shiftKey ? (e.key === "R" || e.code === "KeyR" ? "R" : e.key === "E" || e.code === "KeyE" ? "E" : null) : o.corner && o.comment && (e.key === "m" || e.key === "M" || e.code === "KeyM") ? "M" : null;
      if (!key) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (key === "R") void api.reloadHere();
      else if (key === "E") void api.openHere();
      else api.commentHere();
    },
    true,
  );
  // メニュー外クリックまたは Escape キーでドロップダウンメニューを閉じる
  window.addEventListener(
    "pointerdown",
    (e) => {
      if (menu && !corner.contains(e.target as Node)) closeMenu();
    },
    true,
  );
  window.addEventListener(
    "keydown",
    (e) => {
      if (menu && e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeMenu();
        entry.focus();
      }
    },
    true,
  );

  return api;
}
