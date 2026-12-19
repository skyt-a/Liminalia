import type { Api } from "./api.ts";
import { errorText } from "./errors.ts";
import { classifyLines, type LineInfo } from "./model/lines.ts";
import { findPlayStart, type PlayStart } from "./model/play-from.ts";
import { S } from "./strings.ts";

/**
 * 「ここからテストプレイ」（エディタ行・シーン見出し・フローチャートノードから起動）。
 * 未保存の編集を保存したうえで、解析結果（`GET /sweep`）から該当行実行直前の背景・立ち絵・BGM・変数状態を抽出してセーブデータを構築し（`model/play-from.ts`）、
 * 開発サーバーへ一時登録して `?from=<id>` 付きでテストプレイを開く。
 * 現在のルートで未到達の行は到達ルートを探索し（`GET /sweep/reach`、プレビューと同じ方式）、見つからなければ直前行の状態を使用する。
 * マクロ定義内など途中再開できない行やセーブ構築失敗時は、該当シーン先頭から初期変数状態で開始する（`?start=`）。
 */

export interface PlayLaunchHost {
  api: Pick<Api, "file" | "sweep" | "reach" | "offerPlayFrom">;
  speakers(): readonly string[];
  /** 未保存の編集内容をディスクへ書き込む（失敗時はエラーメッセージ文字列で reject する）。 */
  flush(): Promise<void>;
  notify(text: string): void;
  /** 指定したクエリパラメータ（`?play=1&...` に連結）でテストプレイウィンドウ／タブを開く。 */
  open(query: URLSearchParams): void;
}

/** 指定行が属するシーン識別子（`ファイル#ラベル`、先頭ラベルより前の行は `ファイル`）を返す。 */
export function sceneOf(file: string, text: string, speakers: readonly string[], line: number): string {
  return sceneAtLine(file, classifyLines(text.split("\n"), speakers), line);
}

/** 入力中のターゲットはエディタが差分更新した行分類を使う。 */
export function sceneAtLine(file: string, table: readonly LineInfo[], line: number): string {
  for (let l = Math.min(line, table.length); l >= 1; l--) {
    const info = table[l - 1]!;
    if (info.kind === "label" && info.name && !info.inDefine) return `${file}#${info.name}`;
  }
  return file;
}

export async function playFrom(host: PlayLaunchHost, file: string, line: number): Promise<void> {
  try {
    await host.flush();
  } catch (e) {
    host.notify(typeof e === "string" ? e : S.save.error);
    return;
  }
  let text: string;
  let start: PlayStart | null;
  try {
    text = (await host.api.file(file)).text;
    start = await findPlayStart({ sweep: (f, range) => host.api.sweep(f, range), reach: (f, l, range) => host.api.reach(f, l, range) }, file, text, host.speakers(), line, {
      searching: (l) => host.notify(S.nav.playSearching(l)),
      noRoute: (l) => host.notify(S.nav.playNoRoute(l)),
    });
  } catch (e) {
    host.notify(S.nav.playFailed(errorText(e)));
    return;
  }
  const scene = sceneOf(file, text, host.speakers(), line);
  const query = new URLSearchParams();
  if (start) {
    try {
      query.set("from", await host.api.offerPlayFrom({ save: start.save, file, line: start.line }));
    } catch {
      start = null;
    }
  }
  if (!start) host.notify(S.nav.playFallback(scene.includes("#") ? `#${scene.split("#")[1]}` : `${file}.lim`));
  query.set("start", scene);
  host.open(query);
}
