import { TEXT_EN } from "./strings-en.ts";

/**
 * 標準システム画面の文言のうち、翻訳ファイルの ui セクションで上書き可能な静的文字列項目（引数付き関数項目を除く）と英語原文の一覧を返す。
 * CLI の lim i18n および Studio の翻訳画面が、日本語・英語以外の言語用翻訳ファイルを生成する際に英語原文を併記するために使用する。
 * キーは "title.start" のようなドット区切りパス。DOM に依存しないため Node.js 環境からも直接インポート可能（@liminalia/web/ui-strings）。
 */
export function uiStringTable(): { key: string; source: string }[] {
  const out: { key: string; source: string }[] = [];
  const walk = (o: Record<string, unknown>, path: string) => {
    for (const [k, v] of Object.entries(o)) {
      const key = path ? `${path}.${k}` : k;
      if (typeof v === "string") out.push({ key, source: v });
      else if (v && typeof v === "object") walk(v as Record<string, unknown>, key);
    }
  };
  walk(TEXT_EN as unknown as Record<string, unknown>, "");
  return out;
}
