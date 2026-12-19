import type { Diagnostic } from "./ast.ts";
import type { UiConfig } from "./ui.ts";

/**
 * フォントファイル（.ttf / .otf / .woff / .woff2）に含まれるテーブルタグ名（"cmap"、"vmtx" など）の一覧を取得する（テーブル本体のデータは展開しない）。
 * 未対応形式（フォントコレクション .ttc など）や破損ファイルの場合は null を返す。
 */
export function fontTables(data: Uint8Array): Set<string> | null {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const tag = (at: number) => String.fromCharCode(data[at]!, data[at + 1]!, data[at + 2]!, data[at + 3]!);
  try {
    const sig = v.getUint32(0);
    if (sig === 0x00010000 || tag(0) === "OTTO" || tag(0) === "true") return sfnt(v, tag, 4, 12, 16);
    if (tag(0) === "wOFF") return sfnt(v, tag, 12, 44, 20);
    if (tag(0) === "wOF2") return woff2(data, v, tag);
  } catch {
    // データ末尾が欠けている場合は破損フォントとして null を返す
  }
  return null;
}

function sfnt(v: DataView, tag: (at: number) => string, countAt: number, dirAt: number, entry: number): Set<string> {
  const out = new Set<string>();
  const n = v.getUint16(countAt);
  if (dirAt + n * entry > v.byteLength) throw new Error("truncated");
  for (let i = 0; i < n; i++) out.add(tag(dirAt + i * entry));
  return out;
}

/** WOFF2 既知テーブルタグのインデックス対応表（既知テーブルは 6bit 番号で格納される）。 */
const WOFF2_KNOWN: Record<number, string> = { 10: "glyf", 11: "loca", 23: "vhea", 24: "vmtx" };

function woff2(data: Uint8Array, v: DataView, tag: (at: number) => string): Set<string> {
  const out = new Set<string>();
  const n = v.getUint16(12);
  let at = 48;
  const base128 = () => {
    let value = 0;
    for (let i = 0; i < 5; i++) {
      const b = data[at++]!;
      value = value * 128 + (b & 0x7f);
      if ((b & 0x80) === 0) return value;
    }
    throw new Error("bad UIntBase128");
  };
  for (let i = 0; i < n; i++) {
    const flags = data[at++]!;
    const index = flags & 0x3f;
    let name: string;
    if (index === 63) {
      name = tag(at);
      at += 4;
    } else {
      name = WOFF2_KNOWN[index] ?? `#${index}`;
    }
    base128();
    // 変換バージョン: glyf / loca は version === 0 が変換あり、その他は version !== 0 が変換あり（変換ありの場合は変換後サイズフィールドがもう1つ続く）
    const version = flags >> 6;
    if ((name === "glyf" || name === "loca") === (version === 0)) base128();
    out.add(name);
  }
  if (at > data.length) throw new Error("truncated");
  return out;
}

/**
 * 縦書き表示で使用する本文フォント（ui.text.fontFile）に縦書きメトリックステーブル（vmtx）が含まれていない場合に警告を返す。
 * vmtx を持たないフォントでは縦方向の字送り幅がフォントの上下高さになり 1em からずれるため、1行字数（ui.text.lineChars）やルビ位置が崩れる。
 * 縦書き使用の判定は ui.message.vertical またはシナリオ内の `@vertical on` の有無で行う。OS 標準フォント（fontFile 未指定）は実行環境に依存するため対象外とする。
 * read は others フォルダ内のファイルバイナリを返す関数（存在しない場合は null）。
 */
export function checkVerticalFont(ui: UiConfig | undefined, sources: Iterable<string>, read: (file: string) => Uint8Array | null): Diagnostic[] {
  const file = ui?.text?.fontFile;
  if (!file) return [];
  let vertical = ui?.message?.vertical === true;
  if (!vertical) {
    for (const source of sources) {
      if (/^[ \t]*@vertical[ \t]+(mode=)?on\b/m.test(source)) {
        vertical = true;
        break;
      }
    }
  }
  if (!vertical) return [];
  const data = read(file);
  const tables = data && fontTables(data);
  if (!tables || tables.has("vmtx")) return [];
  return [
    {
      severity: "warning",
      code: "font-no-vertical-metrics",
      message: `本文のフォント ${file} は縦書き用の文字幅情報を持たないため、縦書き時の文字間隔やルビの位置がずれます`,
      file: "liminalia.json",
      line: 1,
      hint: "縦書きに対応したフォント（Noto Serif CJK、源ノ明朝など）を使います",
    },
  ];
}
