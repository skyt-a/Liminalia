/**
 * トップページのインタラクティブ Studio デモ。実際の Studio 画面から抽出したスナップショット
 * （scripts/studio-snapshot.ts が生成する public/studio-mock/<lang>.json）を描画し、シナリオエディタ上の以下の操作に対応する:
 *
 * - 行クリックで行を選択し、右側のプレビュー（ステージ描画・現在行番号）と立ち絵インスペクタの表情・サムネイルを同期する
 * - 選択行の本文（台詞・地の文）をクリックするとインライン編集でき、プレビューにも即時反映する
 * - @chara 行の差分名（normal など）をクリックすると表情を切り替え、プレビューにも反映する
 * - 「テストプレイ」ボタンで選択行から順に自動再生する（スナップショット末尾の行で停止）
 *
 * スタイルはスナップショットに含まれるスコープ付き CSS（.sm 配下のみ適用）をそのまま使い、DOM のクラスとテキストのみ更新する。
 * 操作対象の要素にはスナップショット生成時に data-mock 属性（expr, line, chara-sub, chara-face, play）と各行の data-line が付与されている。
 * スクロール位置を持つコンテナには data-mock-scroll が付与されており、読み込み前の静止画と同じ表示位置を復元する。
 */
export type Lang = "ja" | "en";

interface Row {
  line: number;
  kind: "prose" | "say" | "choice" | "cue";
  text: string;
  speaker: string;
  bg: string;
  expr: string;
}
interface Snapshot {
  css: string;
  shell: string;
  rows: Row[];
  faces: Record<string, string>;
  backgrounds: Record<string, string>;
  speaker: string;
  size: { width: number; height: number };
}

export const COPY: Record<Lang, { stop: string }> = {
  ja: { stop: "中止" },
  en: { stop: "Stop" },
};

const EXPRS = ["normal", "smile", "surprised", "think", "trouble"];

/** スナップショットの CSS を document.head に 1 度だけ挿入する。 */
function addCss(id: string, css: string): void {
  if (document.getElementById(id)) return;
  const style = document.createElement("style");
  style.id = id;
  style.textContent = css;
  document.head.append(style);
}

/**
 * スナップショット HTML から、埋め込み先のページ構造と競合する ARIA ロールや見出しセマンティクスを除去する
 * （Studio ウィンドウ単体の見出し階層や選択状態がホストページのアクセシビリティツリーと干渉するのを防ぐ）。
 */
function quiet(root: HTMLElement): void {
  for (const h of root.querySelectorAll("h1, h2, h3, h4, h5, h6")) h.setAttribute("role", "presentation");
  for (const el of root.querySelectorAll('[role="listbox"], [role="option"], [role="none"], [role="status"]')) el.removeAttribute("role");
  for (const el of root.querySelectorAll("[aria-activedescendant], [aria-selected], [aria-multiselectable], [aria-current]")) {
    el.removeAttribute("aria-activedescendant");
    el.removeAttribute("aria-selected");
    el.removeAttribute("aria-multiselectable");
    el.removeAttribute("aria-current");
  }
  // デモ内の非アクティブなボタンや入力欄を一旦 Tab フォーカス対象外にする（操作可能な要素のみ後で有効化する）
  for (const el of root.querySelectorAll<HTMLElement>("button, a, select, input, textarea, [tabindex]")) el.tabIndex = -1;
}

/** スナップショット記録時のスクロール位置（data-mock-scroll="top,left"）を復元する。復元対象が無ければ false を返す。 */
function restoreScroll(root: HTMLElement): boolean {
  const boxes = [...root.querySelectorAll<HTMLElement>("[data-mock-scroll]")];
  for (const el of boxes) {
    const [top = 0, left = 0] = (el.dataset.mockScroll ?? "").split(",").map(Number);
    el.scrollTop = top;
    el.scrollLeft = left;
  }
  return boxes.length > 0;
}

/** 要素内のテキストに含まれる数値（「エラー 3」の 3 など）を 1 減らして更新後の値を返す。 */
function decrement(el: Element | null | undefined): number | null {
  const node = el && [...el.childNodes].reverse().find((n) => /\d/.test(n.textContent ?? ""));
  if (!node) return null;
  let left = 0;
  node.textContent = (node.textContent ?? "").replace(/\d+/, (n) => String((left = Math.max(0, Number(n) - 1))));
  return left;
}

/** Studio スナップショットを root にマウントし、インタラクティブ操作を有効化する。 */
export async function mountStudioMock(root: HTMLElement, src: string, lang: Lang): Promise<void> {
  const data = (await (await fetch(src)).json()) as Snapshot;
  const c = COPY[lang];
  addCss("sm-css", data.css);
  root.style.width = `${data.size.width}px`;
  root.style.height = `${data.size.height}px`;
  root.innerHTML = data.shell;
  quiet(root);
  root.classList.add("sm-ready");

  const $ = <T extends Element = HTMLElement>(sel: string) => root.querySelector<T>(sel);
  const $$ = <T extends Element = HTMLElement>(sel: string) => [...root.querySelectorAll<T>(sel)];

  // 台詞行の本文（話者名の後ろ）をインライン編集用の span.sm-say-body で囲む
  const lines = $$<HTMLElement>(".cm-content > .cm-line[data-line]");
  for (const el of lines) {
    if (!el.classList.contains("lim-l-say") || el.querySelector(".sm-say-body")) continue;
    const speaker = el.querySelector(".lim-t-speaker");
    if (!speaker) continue;
    const rest: Node[] = [];
    for (let n = speaker.nextSibling; n; n = n.nextSibling) rest.push(n);
    const body = document.createElement("span");
    body.className = "sm-say-body";
    for (const n of rest) body.append(n);
    el.append(body);
  }
  const gutter = $$<HTMLElement>(".cm-lineNumbers .cm-gutterElement[data-line]");
  const lineOf = (el: Element | null) => Number(el?.closest<HTMLElement>("[data-line]")?.dataset.line ?? 0);

  // @chara 行の表情差分トークンを初期化する
  const exprs = $$<HTMLElement>('[data-mock="expr"]');
  for (const el of exprs) el.dataset.expr = (el.textContent ?? "").trim();

  /** ページ全体をスクロールさせず、内部のスクロールコンテナ（シナリオ欄）だけをスクロールして要素を表示域に収める。 */
  const reveal = (el: HTMLElement | null) => {
    if (!el) return;
    for (let box = el.parentElement; box && box !== root; box = box.parentElement) {
      const cs = getComputedStyle(box);
      if (!/(auto|scroll)/.test(cs.overflowY) || box.scrollHeight <= box.clientHeight) continue;
      const zoom = Number(getComputedStyle(root).zoom) || 1;
      const r = el.getBoundingClientRect();
      const b = box.getBoundingClientRect();
      if (r.top < b.top) box.scrollTop -= (b.top - r.top) / zoom + 16;
      else if (r.bottom > b.bottom) box.scrollTop += (r.bottom - b.bottom) / zoom + 16;
    }
  };

  const rows = new Map(data.rows.map((r) => [r.line, r]));
  const fromLast = [...data.rows].reverse();

  // ---- プレビューのステージ（背景、立ち絵、メッセージウィンドウ） ----
  const stage = $(".sm-stage");
  const bg = Object.assign(document.createElement("img"), { className: "sm-bg", alt: "" });
  const sprite = Object.assign(document.createElement("img"), { className: "sm-sprite", alt: "" });
  const msg = Object.assign(document.createElement("span"), { className: "sm-msg" });
  stage?.replaceChildren(bg, sprite, msg);

  /** 指定行時点での立ち絵の表情差分名と、それを設定した @chara 行番号を返す（クリックで変更した表情も反映）。 */
  const exprAt = (line: number): { expr: string; from: number } => {
    const reset = fromLast.find((row) => row.line <= line && row.kind === "cue" && row.text.startsWith("@scene-change "))?.line ?? 0;
    let now = { expr: "", from: 0 };
    for (const el of exprs) {
      const at = lineOf(el);
      if (at > reset && at <= line) now = { expr: el.dataset.expr ?? "", from: at };
    }
    return now;
  };

  let selected = lineOf($(".cm-line.cm-activeLine")) || (data.rows.find((r) => r.kind !== "cue")?.line ?? 1);

  const textOf = (row: Row): string => {
    const el = $(`.cm-line[data-line="${row.line}"]`);
    if (!el) return row.text;
    if (row.kind === "say") return (el.querySelector(".sm-say-body")?.textContent ?? "").trim() || row.text;
    return (el.textContent ?? "").replace(/^　/, "").trim() || row.text;
  };

  const showPreview = () => {
    const direct = rows.get(selected);
    const shown = direct && direct.kind !== "cue" ? direct : fromLast.find((r) => r.line <= selected && r.kind !== "cue");
    const state = direct ?? fromLast.find((r) => r.line <= selected);
    const background = data.backgrounds[state?.bg ?? ""];
    if (background) bg.src = background;
    else bg.removeAttribute("src");
    bg.hidden = !background;
    const { expr, from } = exprAt(selected);
    const spriteUrl = data.faces[expr];
    if (spriteUrl) sprite.src = spriteUrl;
    else sprite.removeAttribute("src");
    sprite.hidden = !spriteUrl;
    msg.replaceChildren();
    if (shown?.kind === "say") msg.append(Object.assign(document.createElement("span"), { className: "sm-msg-name", textContent: shown.speaker }));
    msg.append(shown ? textOf(shown) : "", Object.assign(document.createElement("span"), { className: "sm-msg-wait", textContent: "▼" }));
    msg.hidden = !shown;
    // 現在行番号の表示を更新（プレビュー下部とエディタ上部）
    for (const el of $$('[data-mock="line"], .ed-where')) el.textContent = (el.textContent ?? "").replace(/\d+/, String(selected));
    // 右ペインの立ち絵インスペクタ（差分名、顔サムネイル、設定元の行番号）を更新
    const sub = $('[data-mock="chara-sub"]');
    const fact = sub?.closest<HTMLElement>(".fact");
    if (fact) fact.hidden = !expr;
    if (sub && expr) {
      sub.textContent = (sub.textContent ?? "").replace(new RegExp(`^(${EXPRS.join("|")})`), expr);
      const face = $('[data-mock="chara-face"]');
      const url = data.faces[expr];
      if (face && url) face.style.background = face.style.background.replace(/url\("?[^")]+"?\)/, `url("${url}")`);
      const jump = fact?.querySelector<HTMLElement>(".fact-line");
      if (jump && from > 0) {
        jump.textContent = String(from);
        jump.title = jump.title.replace(/\d+/, String(from));
      }
    }
  };

  const select = (line: number) => {
    selected = line;
    for (const el of lines) el.classList.toggle("cm-activeLine", Number(el.dataset.line) === line);
    for (const g of gutter) g.classList.toggle("cm-activeLineGutter", Number(g.dataset.line) === line);
    showPreview();
  };

  root.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    // 差分名クリック: 次の表情差分へ切り替え
    const face = t.closest<HTMLElement>('[data-mock="expr"]');
    if (face) {
      stop();
      const now = face.dataset.expr ?? "normal";
      const next = EXPRS[(EXPRS.indexOf(now) + 1) % EXPRS.length]!;
      face.dataset.expr = next;
      face.textContent = next;
      const at = lineOf(face);
      if (at > selected) select(at);
      else showPreview();
      return;
    }
    // シナリオ行クリック: 行を選択し、台詞・地の文ならインライン編集を開始
    const line = t.closest<HTMLElement>(".cm-line[data-line]");
    if (line) {
      stop();
      const at = Number(line.dataset.line);
      if (at !== selected) select(at);
      const editable = line.querySelector<HTMLElement>(".sm-say-body") ?? (line.classList.contains("lim-l-prose") ? line : null);
      if (editable) {
        editable.contentEditable = "plaintext-only";
        editable.spellcheck = false;
        editable.focus();
      }
      return;
    }
    if (t.closest('[data-mock="play"]')) {
      if (timer) stop();
      else play();
    }
  });
  root.addEventListener("input", (e) => {
    if ((e.target as HTMLElement).closest(".cm-line")) showPreview();
  });
  root.addEventListener("keydown", (e) => {
    const t = e.target as HTMLElement;
    if ((e.key === "Enter" || e.key === " ") && !t.isContentEditable && t.matches('.cm-line[data-line], [data-mock="expr"], [data-mock="play"]')) {
      e.preventDefault();
      t.click();
      return;
    }
    // インライン編集中の Home / End キー処理（行内の一部分だけの contenteditable ではブラウザ既定動作で行頭・行末へ移動しない場合があるため手動制御する）
    const sel = getSelection();
    if ((e.key === "Home" || e.key === "End") && !e.altKey && !e.ctrlKey && !e.metaKey && t.isContentEditable && sel) {
      e.preventDefault();
      const edge = document.createRange();
      edge.selectNodeContents(t);
      edge.collapse(e.key === "Home");
      if (e.shiftKey && sel.rangeCount > 0) sel.extend(edge.startContainer, edge.startOffset);
      else {
        sel.removeAllRanges();
        sel.addRange(edge);
      }
    }
  });

  function centerSelected(): void {
    const row = $(`.cm-line[data-line="${selected}"]`);
    const scroller = row?.closest<HTMLElement>(".cm-scroller");
    if (!row || !scroller) return;
    const zoom = Number(getComputedStyle(root).zoom) || 1;
    scroller.scrollTop += (row.getBoundingClientRect().top - scroller.getBoundingClientRect().top) / zoom - scroller.clientHeight * 0.4;
  }

  // ---- テストプレイ: 選択行から 1.6 秒間隔で次の地の文・台詞行へ自動進行 ----
  let timer: number | undefined;
  const playButton = $('[data-mock="play"]');
  const playLabel = playButton?.querySelector(".topbar-play-text");
  const playText = playLabel?.textContent ?? "";
  const play = () => {
    timer = window.setInterval(() => {
      const next = data.rows.find((r) => r.line > selected && r.kind !== "cue" && !!$(`.cm-line[data-line="${r.line}"]`));
      if (!next) return stop();
      select(next.line);
      reveal($(`.cm-line[data-line="${next.line}"]`));
    }, 1600);
    if (playLabel) playLabel.textContent = c.stop;
  };
  const stop = () => {
    if (timer === undefined) return;
    clearInterval(timer);
    timer = undefined;
    if (playLabel) playLabel.textContent = playText;
  };

  for (const el of [...lines, ...exprs, ...(playButton ? [playButton] : [])]) el.tabIndex = 0;

  select(selected);
  // 読み込み前の静止画と同じスクロール位置を復元する（スクロール情報がないスナップショットでは選択行を中央付近に表示）
  const place = () => restoreScroll(root) || centerSelected();
  place();
  void document.fonts?.ready.then(place);
}

interface CheckSnapshot {
  css: string;
  shell: string;
  clean: string;
  size: { width: number; height: number };
}

/**
 * トップページの「構文チェックと自動修正」デモ。3 件のタイポを含むシナリオを開いた Studio のチェック画面スナップショット
 * （scripts/studio-snapshot.ts が生成する public/studio-mock/check-<lang>.json）を描画し、修正ボタン押下で該当エラーを解消して件数を減らす。
 * 全件修正するとエラー 0 件の完了画面に切り替わり、「再チェック」で初期状態に戻る。
 */
export async function mountCheckMock(root: HTMLElement, src: string): Promise<void> {
  const data = (await (await fetch(src)).json()) as CheckSnapshot;
  addCss("sm-check-css", data.css);
  root.style.width = `${data.size.width}px`;
  root.style.height = `${data.size.height}px`;
  root.classList.add("sm-ready");
  const show = (html: string) => {
    root.innerHTML = html;
    quiet(root);
    restoreScroll(root);
    for (const el of root.querySelectorAll<HTMLElement>(".diag-fix, .check-rerun")) el.tabIndex = 0;
  };
  show(data.shell);

  root.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const fix = t.closest(".diag-fix");
    if (fix) {
      const item = fix.closest("li")!;
      const category = item.querySelector(".diag")?.getAttribute("title") ?? "";
      item.remove();
      if (root.querySelectorAll(".check-problems li").length === 0) {
        // 全件修正完了: エラー 0 件のスナップショット画面に切り替える
        show(data.clean);
        root.querySelector<HTMLElement>(".check-rerun")?.focus({ preventScroll: true });
        return;
      }
      decrement(root.querySelector(".rail-btn.on .rail-badge"));
      decrement(root.querySelector(".check-card-value.is-bad"));
      decrement(root.querySelector('.check-kind[data-kind="error"]'));
      // 該当エラー種別のカテゴリバッジの件数を減らす
      const pill = [...root.querySelectorAll<HTMLElement>(".check-pill[data-category]")].find((p) => category && (p.getAttribute("aria-label") ?? "").startsWith(category));
      const count = pill?.querySelector(".check-count");
      const left = decrement(count);
      if (pill && left !== null) {
        pill.dataset.count = String(left);
        if (left === 0) {
          count?.classList.remove("is-error");
          pill.setAttribute("aria-label", category);
        }
      }
      root.querySelector<HTMLElement>(".diag-fix")?.focus({ preventScroll: true });
      return;
    }
    if (t.closest(".check-rerun")) show(data.shell);
  });
}
