import { askConfirm, assetField, dataDocument, defineStudioPlugin, type StudioContext } from "@liminalia/sdk/studio";

/**
 * Studio に「スタンプ帳」タブを追加するプラグインのサンプル。image/stamps/ 配下の画像を一覧表示し、画像ごとのメモを data/stamps.json に保存する。
 * プロジェクトデータ文書（dataDocument: 自動保存、外部変更とのマージ、Undo/Redo 対応）、確認ダイアログ（askConfirm）、アセット選択、外部変更通知の購読に加え、
 * 開発サーバー側エンドポイント（./studio-server.ts）を ctx.server / ctx.stream で呼び出す実装例を示す。
 * スタイルは Studio 本体の CSS 変数（--fs-s, --rule, --r-m など）と標準コントロールのクラスを利用する。
 */
const DATA = "stamps.json";
const FOLDER = "stamps/";

type Memos = Record<string, string>;

/**
 * UI 文言テーブル。Studio の表示言語（ctx.language）が英語の場合は英語文言を返す。
 * ビュー・ペイン・コマンド自体の英語タイトルは末尾の defineStudioPlugin の titleEn で指定する。
 */
const WORDS = {
  ja: {
    measure: "大きさを調べる",
    clearAll: "メモをすべて消す",
    clearConfirm: "スタンプ帳のメモをすべて消します。よろしいですか？（⌘Z で戻せます）",
    add: "スタンプを足す",
    memo: "メモ",
    sized: (name: string, size: string) => `${name}（${size}）`,
    total: (count: number, size: string) => `${count} 枚・${size}`,
    added: (path: string) => `${path} を足しました`,
    exists: (name: string) => `${name} はもうあります`,
    openFirst: "台本を開いてから押してください",
    readonly: "この台本はまだ書き換えられません",
    failed: (reason: string) => `書き換えられませんでした（${reason}）`,
    insertBefore: (file: string, line: number) => `${file}.lim の ${line} 行目の前に足す`,
    noScript: "台本を開いていません",
    other: "ほかの画像",
    pickLabel: "スタンプにする画像",
    none: "image/stamps/ にスタンプがありません",
  },
  en: {
    measure: "Measure sizes",
    clearAll: "Clear all memos",
    clearConfirm: "Clear all memos in the stamp book? (Undo with ⌘Z)",
    add: "Add a stamp",
    memo: "Memo",
    sized: (name: string, size: string) => `${name} (${size})`,
    total: (count: number, size: string) => `${count} ${count === 1 ? "image" : "images"}, ${size}`,
    added: (path: string) => `Added ${path}`,
    exists: (name: string) => `${name} already exists`,
    openFirst: "Open a script first",
    readonly: "This script can't be edited yet",
    failed: (reason: string) => `Couldn't edit it (${reason})`,
    insertBefore: (file: string, line: number) => `Adds before line ${line} of ${file}.lim`,
    noScript: "No script is open",
    other: "Other image",
    pickLabel: "Image to use as a stamp",
    none: "There are no stamps in image/stamps/",
  },
};
const words = (ctx: StudioContext) => WORDS[ctx.language === "en" ? "en" : "ja"];

function mountStampBook(el: HTMLElement, ctx: StudioContext) {
  const w = words(ctx);
  // プロジェクト内の JSON ファイルをリアクティブな文書として管理する（編集後のデバウンス自動保存、外部変更とのマージ、⌘Z による Undo に対応）
  const memos = dataDocument<Memos>(ctx, DATA, { fallback: {} });
  /** 計測済みのファイルサイズ（画像パス → バイト数）。 */
  const sizes = new Map<string, number>();

  const list = document.createElement("div");
  Object.assign(list.style, { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(12rem, 1fr))", gap: "12px", padding: "16px" });
  const add = document.createElement("input");
  add.type = "file";
  add.accept = "image/png,image/webp";
  add.addEventListener("change", () => void upload());
  const tools = document.createElement("div");
  Object.assign(tools.style, { display: "flex", alignItems: "center", gap: "8px", padding: "12px 16px", borderBottom: "var(--line) solid var(--rule)" });
  const scan = document.createElement("button");
  scan.type = "button";
  scan.textContent = w.measure;
  scan.addEventListener("click", () => void measure());
  // Studio 標準スタイルの確認ダイアログを出してから全メモを消去するボタン
  const clear = document.createElement("button");
  clear.type = "button";
  clear.className = "ghost";
  clear.textContent = w.clearAll;
  clear.addEventListener("click", async () => {
    if (await askConfirm(w.clearConfirm)) memos.set({});
  });
  const total = document.createElement("span");
  Object.assign(total.style, { marginLeft: "auto", fontSize: "var(--fs-s)", color: "var(--ink-soft)" });
  tools.append(w.add, add, scan, clear, total);
  el.append(tools, list);
  el.tabIndex = -1;
  memos.bindKeys(el);

  function render(): void {
    const stamps = (ctx.project.assets.image ?? []).filter((p) => p.startsWith(FOLDER));
    list.replaceChildren(
      ...stamps.map((path) => {
        const card = document.createElement("label");
        Object.assign(card.style, { display: "grid", gap: "8px", padding: "8px", border: "var(--line) solid var(--rule)", borderRadius: "var(--r-l)" });
        const img = document.createElement("img");
        img.src = ctx.assetUrl("images", path);
        Object.assign(img.style, { width: "100%", height: "6rem", objectFit: "contain", background: "var(--paper)", borderRadius: "var(--r-s)" });
        const memo = document.createElement("input");
        memo.type = "text";
        memo.placeholder = w.memo;
        memo.value = memos.value[path] ?? "";
        memo.addEventListener("input", () => memos.update((m) => void (m[path] = memo.value)));
        const name = document.createElement("span");
        Object.assign(name.style, { fontSize: "var(--fs-s)", color: "var(--ink-soft)" });
        const size = sizes.get(path);
        name.textContent = size === undefined ? path.slice(FOLDER.length) : w.sized(path.slice(FOLDER.length), kb(size));
        card.append(img, name, memo);
        return card;
      }),
    );
  }

  /** スタンプ枚数と合計サイズを取得して表示する（単発レスポンス API の呼び出し例）。 */
  async function showTotal(): Promise<void> {
    const t = await ctx.server<{ count: number; bytes: number }>("/total");
    total.textContent = w.total(t.count, kb(t.bytes));
  }

  /** 画像ごとのサイズを順次ストリーミング受信して表示を更新する（ストリーミング API の呼び出し例）。 */
  async function measure(): Promise<void> {
    scan.disabled = true;
    try {
      for await (const s of ctx.stream<{ path: string; bytes: number }>("/scan", { body: {} })) {
        sizes.set(s.path, s.bytes);
        render();
      }
    } finally {
      scan.disabled = false;
    }
  }

  async function upload(): Promise<void> {
    const file = add.files?.[0];
    if (!file) return;
    const r = await ctx.uploadAsset("image", `${FOLDER}${file.name}`, file);
    ctx.notify(r.ok ? w.added(r.path) : w.exists(file.name));
    add.value = "";
  }

  // リロード・外部変更・Undo 等で文書データが更新されたら再描画する。自身の入力中（source === "local"）はフォーカス維持のため再描画しない
  memos.onChange((_value, source) => source !== "local" && render());
  ctx.onProjectChanged(() => {
    render();
    void showTotal();
  });
  void showTotal();
  return {
    show: render,
    // 未保存の変更を即時ディスクへ書き出す（失敗時はエラーメッセージで reject される）
    flush: () => memos.flush(),
    refresh: () => memos.reload(),
  };
}

const kb = (bytes: number) => `${Math.ceil(bytes / 1024)} KB`;

/** シナリオエディタの現在カーソル行の直前に @stamp コマンドを挿入する（ctx.script API）。挿入できない場合は理由をトースト通知する。 */
function insertStamp(ctx: StudioContext, path: string): void {
  const w = words(ctx);
  const at = ctx.script.current();
  if (!at) return ctx.notify(w.openFirst);
  const r = ctx.script.apply([{ file: at.file, from: at.line, to: at.line - 1, expect: "", text: `@stamp ${path}` }]);
  if (!r.ok) ctx.notify(r.reason === "readonly" ? w.readonly : w.failed(r.reason));
}

/**
 * シナリオ編集画面の右ペインに「スタンプ」パネルを追加するサンプル。
 * カーソル位置の行番号を表示し（ctx.script.onChange）、スタンプをクリックすると現在行の直前に @stamp コマンドを挿入する。
 */
function mountStampPane(el: HTMLElement, ctx: StudioContext) {
  const w = words(ctx);
  const where = document.createElement("p");
  Object.assign(where.style, { fontSize: "var(--fs-s)", color: "var(--ink-soft)" });
  const list = document.createElement("div");
  Object.assign(list.style, { display: "flex", flexWrap: "wrap", gap: "4px" });
  el.append(where, list);

  const showWhere = () => {
    const at = ctx.script.current();
    where.textContent = at ? w.insertBefore(at.file, at.line) : w.noScript;
  };
  const render = () => {
    list.replaceChildren(
      ...(ctx.project.assets.image ?? [])
        .filter((p) => p.startsWith(FOLDER))
        .map((path) => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "ghost";
          b.textContent = path.slice(FOLDER.length);
          b.addEventListener("click", () => insertStamp(ctx, path));
          return b;
        }),
    );
  };
  // アセット選択フィールド: プロジェクト内の image 一覧をプレビュー付きで候補表示し、選択された画像で @stamp を挿入する
  const pick = assetField(ctx, { kind: "image", placeholder: w.other, label: w.pickLabel, onChange: (path) => path && insertStamp(ctx, path) });
  el.append(pick.el);
  ctx.script.onChange(showWhere);
  ctx.onProjectChanged(render);
  showWhere();
  render();
  return { show: showWhere };
}

export default defineStudioPlugin({
  name: "stamp",
  // Studio が英語表示のときは titleEn が使われる（パネル内の文言は ctx.language で切り替える）
  views: [{ id: "stamp-book", title: "スタンプ帳", titleEn: "Stamp book", mount: mountStampBook }],
  panes: [{ id: "stamp-pane", title: "スタンプ", titleEn: "Stamps", mount: mountStampPane }],
  commands: [
    {
      id: "stamp-first",
      title: "最初のスタンプを押す行を足す",
      titleEn: "Add a line with the first stamp",
      key: "Mod-Alt-s",
      run: (ctx) => {
        const first = (ctx.project.assets.image ?? []).find((p) => p.startsWith(FOLDER));
        if (first) insertStamp(ctx, first);
        else ctx.notify(words(ctx).none);
      },
    },
  ],
});
