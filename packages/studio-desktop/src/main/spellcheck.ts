import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Menu, type BrowserWindow } from "electron";
import { CONFIG_FILE } from "../shared/folder.ts";
import { tr } from "../shared/i18n.ts";
import { projectSourceLanguage, spellcheckDictionary } from "../shared/spellcheck.ts";

/** プロジェクトの原文言語コードを liminalia.json から読み取る（読み取り失敗時は "ja"。設定変更に追従できるようフォーカス時に毎回読み直す）。 */
function sourceLanguage(root: string): string {
  try {
    return projectSourceLanguage(JSON.parse(readFileSync(join(root, CONFIG_FILE), "utf8")));
  } catch {
    // liminalia.json を読み取れない場合は既定の日本語として扱う
    return "ja";
  }
}

/**
 * プロジェクトウィンドウのスペルチェックを設定する。
 * 英語などの非日本語プロジェクトでは Studio 側が台詞・地の文の編集箇所のみに spellcheck 属性を付与する。
 * ここではスペルチェッカー辞書言語をプロジェクトの原文言語に合わせ、誤字の右クリック時に修正候補と「辞書に追加」コンテキストメニューを表示する。
 * （macOS では OS 標準辞書が自動言語判定するため setSpellCheckerLanguages は不要。他 OS では session 全体で共有されるためウィンドウフォーカス時に切り替える）
 */
export function setupSpellcheck(win: BrowserWindow, root: string): void {
  const contents = win.webContents;
  const apply = () => {
    if (process.platform === "darwin" || win.isDestroyed()) return;
    const dictionary = spellcheckDictionary(sourceLanguage(root), contents.session.availableSpellCheckerLanguages);
    if (dictionary) contents.session.setSpellCheckerLanguages([dictionary]);
  };
  apply();
  win.on("focus", apply);
  contents.on("context-menu", (_e, params) => {
    const word = params.misspelledWord;
    if (!word) return;
    const suggestions = params.dictionarySuggestions.slice(0, 6).map((s) => ({ label: s, click: () => contents.replaceMisspelling(s) }));
    Menu.buildFromTemplate([
      ...(suggestions.length > 0 ? suggestions : [{ label: tr("候補はありません", "No suggestions"), enabled: false }]),
      { type: "separator" },
      { label: tr("辞書に追加", "Add to dictionary"), click: () => contents.session.addWordToSpellCheckerDictionary(word) },
    ]).popup({ window: win });
  });
}
