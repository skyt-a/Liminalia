// @ts-check
/**
 * エクスポートされたデスクトップ版の macOS アプリケーションメニューおよびネイティブダイアログ文言（main.cjs とテストから参照）。
 * 日本語と英語に対応し、プレイ言語（レンダラーから通知されるプロジェクトの languages 選択値）が日本語なら日本語、それ以外は英語を返す。
 * レンダラーから言語が通知される前や、プロジェクト側で言語未指定の場合は OS ロケールから判定する。
 * macOS メニューの英語ラベルは macOS Human Interface Guidelines に従い Title Case とする（docs/design/wording.md 準拠）。
 */

const JA = {
  about: (/** @type {string} */ t) => `${t} について`,
  hide: (/** @type {string} */ t) => `${t} を隠す`,
  hideOthers: "ほかを隠す",
  unhide: "すべてを表示",
  quit: (/** @type {string} */ t) => `${t} を終了`,
  edit: "編集",
  undo: "元に戻す",
  redo: "やり直す",
  cut: "切り取り",
  copy: "コピー",
  paste: "貼り付け",
  selectAll: "すべて選択",
  view: "表示",
  fullscreen: "フルスクリーン",
  window: "ウインドウ",
  minimize: "しまう",
  zoom: "拡大/縮小",
  close: "閉じる",
  crashTitle: "ゲームの画面が止まりました",
  crashMessage: "ゲームの画面が続けて止まったため、読み込み直すのをやめました。次の起動からは互換モードで表示します。",
  crashMessageNoGpu: "ゲームの画面が続けて止まったため、読み込み直すのをやめました。",
  restart: "再起動",
  quitButton: "終了",
  startFailed: "ゲームを起動できませんでした。もう一度起動してお試しください。",
};

/** @type {typeof JA} */
const EN = {
  about: (t) => `About ${t}`,
  hide: (t) => `Hide ${t}`,
  hideOthers: "Hide Others",
  unhide: "Show All",
  quit: (t) => `Quit ${t}`,
  edit: "Edit",
  undo: "Undo",
  redo: "Redo",
  cut: "Cut",
  copy: "Copy",
  paste: "Paste",
  selectAll: "Select All",
  view: "View",
  fullscreen: "Toggle Full Screen",
  window: "Window",
  minimize: "Minimize",
  zoom: "Zoom",
  close: "Close",
  crashTitle: "The game screen stopped",
  crashMessage: "The game screen kept stopping, so it won't be reloaded again. From the next launch, the game will run in compatibility mode.",
  crashMessageNoGpu: "The game screen kept stopping, so it won't be reloaded again.",
  restart: "Restart",
  quitButton: "Quit",
  startFailed: "Couldn't start the game. Please try launching it again.",
};

/**
 * 表示言語コードを決定する。language はレンダラーから通知されたプレイ言語（未指定時は空文字）、system は OS の優先言語リスト。
 * @param {string} language
 * @param {readonly string[]} system
 * @returns {"ja" | "en"}
 */
function textLanguage(language, system) {
  const lang = language || system[0] || "";
  return lang.toLowerCase().startsWith("ja") ? "ja" : "en";
}

/** @param {"ja" | "en"} lang */
function texts(lang) {
  return lang === "ja" ? JA : EN;
}

/**
 * macOS 用のメニューテンプレート（Menu.buildFromTemplate 用）を生成する。
 * 編集メニューはテキスト入力欄での Cmd+C / Cmd+V / Cmd+A 等の標準ショートカットを有効にするために必要（role 付きメニュー項目がないと機能しない）。
 * 入力欄フォーカス外での Cmd+C はレンダラー側が先に捕捉して本文コピーを実行するため、メニュー側とは競合しない。
 * @param {string} title
 * @param {{ fullscreen: boolean }} o fullscreen はフルスクリーン切り替えを許可するか
 * @param {"ja" | "en"} lang
 * @returns {import("electron").MenuItemConstructorOptions[]}
 */
function menuTemplate(title, o, lang) {
  const t = texts(lang);
  return [
    {
      label: title,
      submenu: [{ role: "about", label: t.about(title) }, { type: "separator" }, { role: "hide", label: t.hide(title) }, { role: "hideOthers", label: t.hideOthers }, { role: "unhide", label: t.unhide }, { type: "separator" }, { role: "quit", label: t.quit(title) }],
    },
    {
      label: t.edit,
      submenu: [{ role: "undo", label: t.undo }, { role: "redo", label: t.redo }, { type: "separator" }, { role: "cut", label: t.cut }, { role: "copy", label: t.copy }, { role: "paste", label: t.paste }, { role: "selectAll", label: t.selectAll }],
    },
    ...(o.fullscreen ? [{ label: t.view, submenu: [/** @type {import("electron").MenuItemConstructorOptions} */ ({ role: "togglefullscreen", label: t.fullscreen })] }] : []),
    { label: t.window, submenu: [{ role: "minimize", label: t.minimize }, { role: "zoom", label: t.zoom }, { role: "close", label: t.close }] },
  ];
}

module.exports = { textLanguage, texts, menuTemplate };
