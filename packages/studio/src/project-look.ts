/**
 * デスクトップ版のホーム画面とスマホ版のプロジェクト一覧に表示する作品サムネイル（表紙画像と代表シナリオ行）の選出ロジック。
 * ファイルシステムには直接触れず、読み取ったテキスト内容のみから決定することで Node 側とスマホのローカルキャッシュ側で同一の結果を得る。
 */

/** シナリオから抽出した代表の 1 行。resume は前回開いていた位置かどうか（false なら冒頭からの抽出）。 */
export interface StoryLine {
  speaker: string | null;
  text: string;
  /** シナリオファイル名（拡張子なし）。 */
  file: string;
  line: number;
  resume: boolean;
}

const QUOTE_LIMIT = 120;
const COVER_NAME = /(^|[\\/_.-])(title|cover|kv|key_?visual|タイトル)/i;
const NOT_COVER = /(button|btn|logo|icon|thumb)/i;

/** シナリオ内で最初に指定される背景素材名（@bg の第 1 引数。マクロ仮引数は除外）を返す。 */
export function firstBackground(source: string): string | null {
  return /^[ \t]*@bg[ \t]+([^\s(]+)/m.exec(source)?.[1] ?? null;
}

/** assets/backgrounds 内の相対パス一覧から表紙画像を選ぶ。タイトル画面向きのファイル名（浅い階層優先）→ 冒頭の背景 → 先頭ファイルの優先順。 */
export function chooseCover(files: readonly string[], opening: string | null = null): string | null {
  const usable = files.filter((f) => /\.(png|jpe?g|webp|avif)$/i.test(f) && !NOT_COVER.test(f));
  const depth = (f: string) => f.split(/[\\/]/).length;
  const named = usable.filter((f) => COVER_NAME.test(f)).sort((a, b) => depth(a) - depth(b));
  const first = opening ? usable.find((f) => f === opening || f.endsWith(`/${opening}`) || f.replace(/\.[^.]+$/, "") === opening) : undefined;
  return named[0] ?? first ?? usable[0] ?? null;
}

/** シナリオの 1 行が本文であれば話者とテキストに分解して返す。コマンド・ラベル・コメント・選択肢・空行は null。 */
export function storyText(raw: string): { speaker: string | null; text: string } | null {
  const line = raw.trim();
  if (line === "" || /^(@|#|\/\/|- )/.test(line)) return null;
  const plain = line
    .replace(/\{r ([^|}]*)\|[^}]*\}/g, "$1")
    .replace(/\{[^}]*\}/g, "")
    .replace(/\\(.)/g, "$1")
    .trim();
  if (plain === "") return null;
  // 台詞行は `名前「…」` または `名前 "…"`（英語台詞。引用符直前の半角スペース 1 文字は本文に含めない）
  const said = /^([^「」"“”:：\s]{1,20})(?:(「.*)| ?(["“].*))$/.exec(plain);
  const [speaker, text] = said ? [said[1] ?? null, said[2] ?? said[3] ?? plain] : [null, plain];
  // 引用符のみで中身が空の台詞は除外する
  if (/^[「」"“”\s]*$/.test(text)) return null;
  return { speaker, text: text.length > QUOTE_LIMIT ? `${text.slice(0, QUOTE_LIMIT)}…` : text };
}

/** 指定行（1 始まり）またはその直前の本文行を抽出する。前方に本文がなければ後方から探す。 */
export function storyLineAt(source: string, line: number, file: string, resume: boolean): StoryLine | null {
  const lines = source.split(/\r?\n/);
  const at = Math.min(Math.max(line, 1), lines.length) - 1;
  const order = [...Array(at + 1).keys()].reverse().slice(0, 40).concat([...Array(lines.length - at - 1).keys()].map((i) => at + 1 + i).slice(0, 200));
  for (const i of order) {
    const found = storyText(lines[i] ?? "");
    if (found) return { ...found, file: file.replace(/\.lim$/, ""), line: i + 1, resume };
  }
  return null;
}

/** 表紙画像がない作品向けのプレースホルダー色相をタイトル文字列から決定的に算出する。 */
export function titleHue(title: string): number {
  let h = 0;
  for (const c of title) h = (h * 31 + (c.codePointAt(0) ?? 0)) % 360;
  return h;
}
