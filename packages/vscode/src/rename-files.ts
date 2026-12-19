import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { DataDeclaration } from "@liminalia/lang";
import { assetTextFilesIn, assetTextWhere } from "@liminalia/project/asset-uses";
import { URI } from "vscode-uri";
import type { TextFile } from "./actions.ts";
import type { ProjectInfo } from "./project.ts";
import type { NameRenameFiles } from "./rename.ts";

/**
 * リネーム操作時にシナリオ以外で書き換え対象となる関連ファイル群（Studio のリネーム処理と共通）およびファイル名変更対象の URI を収集する。
 * openText はエディタで開いているファイルの未保存テキストを返す関数（開いていなければ undefined を返しディスクから読み込む）。言語サーバーとテストで使用する。
 */
export function renameFiles(info: ProjectInfo, data: readonly DataDeclaration[], openText: (path: string) => string | undefined = () => undefined): NameRenameFiles {
  /** ファイルの現在のテキスト内容を取得する（開いていれば未保存テキストを優先）。存在しないか読み込めない場合は null を返す。 */
  const textFile = (path: string): TextFile | null => {
    const open = openText(path);
    if (open !== undefined) return { uri: URI.file(path).toString(), text: open };
    try {
      return { uri: URI.file(path).toString(), text: readFileSync(path, "utf8") };
    } catch {
      // 存在しないか読み込めないファイルは書き換え対象から除外する
      return null;
    }
  };
  /** 指定ディレクトリ直下の .json ファイル一覧を読み込む（ディレクトリが存在しない場合は空配列）。 */
  const jsonFiles = (dir: string): TextFile[] => {
    let names: string[];
    try {
      names = readdirSync(dir).filter((f) => f.endsWith(".json"));
    } catch {
      // ディレクトリが存在しない場合（翻訳やレビュー未使用のプロジェクト）
      return [];
    }
    return names.flatMap((n) => textFile(join(dir, n)) ?? []);
  };
  const baseline = join(info.root, ".liminalia", "regress", "baseline");
  let names: string[] = [];
  try {
    names = readdirSync(baseline);
  } catch {
    // ベースライン画像ディレクトリが未作成の場合は空として扱う
  }
  const pick = (path: string) => textFile(path) ?? undefined;
  const config = pick(info.configFile);
  const cast = pick(info.paths.cast);
  const voiceLock = pick(info.paths.voiceLock);
  const studioState = pick(join(info.root, ".liminalia", "studio.json"));
  const history = join(info.root, ".liminalia", "history");
  const isFile = (path: string) => {
    try {
      return statSync(path).isFile();
    } catch {
      // パスが存在しない、またはアクセスできない場合は false
      return false;
    }
  };
  return {
    ...(config ? { config } : {}),
    ...(cast ? { cast } : {}),
    translations: jsonFiles(info.paths.lang),
    ...(voiceLock ? { voiceLock } : {}),
    reviews: jsonFiles(join(info.root, "reviews")),
    ...(studioState ? { studioState } : {}),
    ...(names.length > 0 ? { baselines: { folder: URI.file(baseline).toString(), names } } : {}),
    data: data.flatMap((decl) => {
      const file = textFile(join(info.paths.data, ...decl.file.split("/")));
      return file ? [{ decl, file }] : [];
    }),
    scenarioUri: (name) => URI.file(join(info.paths.scenario, ...`${name}.lim`.split("/"))).toString(),
    assetUri: (folder, path) => URI.file(join(info.paths.assets, folder, ...path.split("/"))).toString(),
    assetExists: (folder, path) => isFile(join(info.paths.assets, folder, ...path.split("/"))),
    history: { uri: (name) => URI.file(join(history, ...name.split("/"))).toString(), has: (name) => existsSync(join(history, ...name.split("/"))) },
    // アセット名をテキスト検索する対象ファイル群（lim unused や lim rename asset と共通。カスタム CSS の自動書き換えと手動修正箇所の検出に使用）。アセットのリネーム時のみ読み込む
    assetTexts: () =>
      assetTextFilesIn({ root: info.root, paths: info.paths, ui: info.config.ui, plugins: info.plugins }).flatMap(({ source, file }) => {
        const text = textFile(file);
        return text ? [{ source, where: assetTextWhere(info.root, file), rel: relative(info.root, file).split(sep).join("/"), file: text }] : [];
      }),
    assetsDir: relative(info.root, info.paths.assets).split(sep).join("/"),
  };
}
