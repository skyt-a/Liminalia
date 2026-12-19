import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { serverSource } from "./server-routes.ts";
import { loadProject } from "@liminalia/project";
import { DataStore } from "../src/server/data-store.ts";
import { applyThemeUndoable, setUiCssRules, writeUiCss, renameAsset, replaceAsset, renameCast, restoreTrash, trashAsset, trashAssets } from "../src/server/manage.ts";
import { addScreenScript, copyScreenUndoable, resetScreenUndoable, writeScreenFile } from "../src/server/screen-files.ts";
import { setScreenTemplateRules } from "../src/server/screens.ts";
import { WRITE_ROUTES } from "../src/server/undo-routes.ts";
import { applyLore, extractLore } from "../src/server/lore-harvest.ts";
import { screenTemplateRules } from "@liminalia/screens/rules";
import { StudioWorkspace } from "../src/server/workspace.ts";

/**
 * ファイル移動や書き換え操作を Undo（⌘Z）した際（server/file-undo.ts のジャーナル）、設定とファイル内容の両方が操作前と完全一致し、
 * Redo（⇧⌘Z）で操作後の状態に復帰することをプロジェクトディレクトリ全体の比較で検証するテスト。
 *
 * undo-routes.ts でジャーナル対象として登録された全エンドポイントは ROUND_TRIPS での検証を必須とし、漏れがあればテストを失敗させる。
 * また、開発サーバーに状態変更エンドポイントを追加して undo-routes.ts への登録を忘れた場合も検出する。
 */

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
setScreenTemplateRules(screenTemplateRules());
let dir: string;
let ws: StudioWorkspace;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "liminalia-file-undo-"));
  cpSync(TEMPLATE, dir, { recursive: true });
  ws = await StudioWorkspace.open(loadProject(dir));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** スナップショット比較から除外するパス（書き込みのたびに増加する変更履歴、バックアップ、Undo ジャーナル保存先）。 */
const SKIP = [join(".liminalia", "history"), join(".liminalia", "backups"), join(".liminalia", "undo")];
/** 配下ファイルのみを比較し、空ディレクトリ自体の残存は許容するパス（Studio 管理用メタデータディレクトリ）。 */
const HOLDERS = new Set([".liminalia", join(".liminalia", "trash")]);

/** プロジェクト配下の全ファイル（SHA-1 ハッシュ）とディレクトリ（空ディレクトリの残存確認用）のスナップショットを取得する。 */
function snapshot(): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      const rel = relative(dir, p);
      if (SKIP.some((s) => rel === s || rel.startsWith(s + sep))) continue;
      if (e.isDirectory()) {
        if (!HOLDERS.has(rel)) out[`${rel.split(sep).join("/")}/`] = "dir";
        walk(p);
      } else out[rel.split(sep).join("/")] = createHash("sha1").update(readFileSync(p)).digest("hex");
    }
  };
  walk(dir);
  return out;
}

/** プロジェクト内の未解決アセット参照（missing-asset）の診断件数を返す。 */
const missingAssets = () => ws.check().diagnostics.filter((d) => d.code === "missing-asset").length;

/**
 * 操作を実行して返却された undo ID を用い、Undo で操作前、Redo で操作後のスナップショットと一致することを確認する。
 * Undo 後および Redo 後の missing-asset 診断件数もそれぞれ操作前、操作後と一致することを検証する。
 */
async function roundTrip(run: () => string | undefined | Promise<string | undefined>): Promise<{ before: Record<string, string>; after: Record<string, string> }> {
  const before = snapshot();
  const missingBefore = missingAssets();
  const id = await run();
  expect(id, "操作が ⌘Z で戻す控え（undo）を返していません").toBeTypeOf("string");
  const after = snapshot();
  expect(after).not.toEqual(before);
  const missingAfter = missingAssets();
  expect(ws.journals.state(id!)).toBe("applied");
  expect(ws.journals.apply(id!, "undone")).toEqual({ ok: true });
  expect(snapshot()).toEqual(before);
  expect(missingAssets()).toBe(missingBefore);
  expect(ws.journals.state(id!)).toBe("undone");
  expect(ws.journals.apply(id!, "applied")).toEqual({ ok: true });
  expect(snapshot()).toEqual(after);
  expect(missingAssets()).toBe(missingAfter);
  // 再度 Undo しても操作前の状態に戻る（Undo と Redo を反復実行できる）
  expect(ws.journals.apply(id!, "undone")).toEqual({ ok: true });
  expect(snapshot()).toEqual(before);
  return { before, after };
}

const data = () => new DataStore(ws.project);
const png = (n: number) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n]);

/** Undo 対応エンドポイントごとの往復検証定義（undo-routes.ts の登録順に対応）。 */
const ROUND_TRIPS: Record<string, () => Promise<void>> = {
  "POST /agents/lore-harvest/apply": async () => {
    writeFileSync(join(dir, "scenario", "facts.lim"), "星の見える宿がある。\n");
    const drafts = await extractLore(ws, { kind: "file", file: "facts" }, "test", async () => ({
      ask: async () => ({ reason: "done", text: JSON.stringify({ candidates: [
        { kind: "world", file: "facts", line: 1, quote: "星の見える宿", text: "宿から星が見える。", target: { kind: "reference", path: "lore-notes.md" } },
      ] }) }),
      close: async () => undefined,
    }), new AbortController().signal);
    const candidate = drafts.candidates[0]!;
    await roundTrip(() => applyLore(ws, [{ id: candidate.id, text: candidate.text }]).undo ?? undefined);
  },
  "POST /ui/theme": async () => {
    // 洋館テーマ → 近未来テーマの順に適用し、近未来テーマを Undo すると洋館テーマの素材がゴミ箱から復元されて missing-asset が発生しない
    const mansion = applyThemeUndoable(ws, "mansion").undo!;
    expect(existsSync(join(dir, "assets/images/themes/mansion"))).toBe(true);
    const missing = missingAssets();
    const { before } = await roundTrip(() => applyThemeUndoable(ws, "future").undo);
    expect(before["assets/images/themes/mansion/"]).toBe("dir");
    expect(JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")).ui.system.preset).toBe("mansion");
    expect(missingAssets()).toBe(missing);
    // 洋館テーマ適用前までさらに Undo すると、コピーされたテーマ素材フォルダも削除される
    expect(ws.journals.apply(mansion, "undone")).toEqual({ ok: true });
    expect(existsSync(join(dir, "assets/images/themes"))).toBe(false);
  },
  "POST /ui/css-rule": async () => {
    // ui.css 未設定時は ui/screens.css を新規作成して ui.css に登録し、Undo でファイル、ディレクトリ、設定がすべて元に戻る
    const { before } = await roundTrip(() => setUiCssRules(ws, [{ selector: ".lm-menu", property: "background-color", value: "#223344" }]).undo);
    expect(before["ui/"]).toBeUndefined();
    // 既存ファイルがある状態でルールを更新し、Undo でファイル内容のみが元に戻ることを確認する
    setUiCssRules(ws, [{ selector: ".lm-menu", property: "background-color", value: "#223344" }]);
    const r = await roundTrip(() => setUiCssRules(ws, [{ selector: ".lm-menu", property: "background-color", value: "#000000" }]).undo);
    expect(readFileSync(join(dir, "ui/screens.css"), "utf8")).toBe(".lm-menu { background-color: #223344; }\n");
    expect(r.after["ui/screens.css"]).not.toBe(r.before["ui/screens.css"]);
  },
  "PUT /ui/css": async () => {
    // CSS 編集欄からの全体保存。ui.css 未設定時は ui/screens.css を新規作成して登録し、Undo でファイル、ディレクトリ、設定がすべて元に戻る
    const write = (text: string, before: string) => {
      const r = writeUiCss(ws, text, before);
      return r.ok ? r.undo : undefined;
    };
    const { before } = await roundTrip(() => write(".lm-menu {\n  color: red;\n}\n", ""));
    expect(before["ui/"]).toBeUndefined();
    // 読み込み後に外部でファイル内容が変更されていた場合は上書きを拒否する
    write(".a { color: red; }\n", "");
    expect(writeUiCss(ws, ".b {}\n", "")).toEqual({ ok: false, file: "ui/screens.css", text: ".a { color: red; }\n" });
    // 読み込み後に書き込み対象ファイルパスが外部で変更されていた場合（ui.css 先頭要素の差し替え）は内容が一致していても上書きを拒否する
    expect(writeUiCss(ws, ".b {}\n", ".a { color: red; }\n", "ui/other.css")).toEqual({ ok: false, file: "ui/screens.css", text: ".a { color: red; }\n" });
    const r = await roundTrip(() => write(".a { color: blue; }\n", ".a { color: red; }\n"));
    expect(readFileSync(join(dir, "ui/screens.css"), "utf8")).toBe(".a { color: red; }\n");
    expect(r.after["liminalia.json"]).toBe(r.before["liminalia.json"]);
  },
  "POST /screens/copy": async () => {
    // 画面テンプレートをコピーすると ui/screens/confirm/ とベースラインファイルおよび ui.templates 登録が作成され、Undo でディレクトリも設定も残らない
    const { before, after } = await roundTrip(() => copyScreenUndoable(ws, "confirm", undefined).undo);
    expect(before["ui/"]).toBeUndefined();
    expect(after["ui/screens/confirm/confirm.html"]).toBeTypeOf("string");
    expect(after[".liminalia/screens/confirm/screen.2.html"]).toBeTypeOf("string");
    // 指定パーツのみの部分コピーでも往復できることを確認する
    await roundTrip(() => copyScreenUndoable(ws, "confirm", ["screen"]).undo);
  },
  "POST /screens/script": async () => {
    const { after } = await roundTrip(() => addScreenScript(ws, "confirm").undo);
    expect(after["ui/screens/confirm/confirm.js"]).toBeTypeOf("string");
  },
  "PUT /screens/file": async () => {
    copyScreenUndoable(ws, "confirm", undefined);
    const file = join(dir, "ui/screens/confirm/confirm.html");
    const text = readFileSync(file, "utf8");
    const write = (next: string, before: string) => {
      const r = writeScreenFile(ws, "confirm", "template", next, before);
      return r.ok ? r.undo : undefined;
    };
    await roundTrip(() => write(text.replace("lm-dialog-message", "lm-dialog-message mine"), text));
    // 読み込み後に外部でテンプレートが変更されていた場合は上書きを拒否する
    expect(writeScreenFile(ws, "confirm", "template", "x", "y")).toMatchObject({ ok: false, file: "ui/screens/confirm/confirm.html", text });
    // 画面スクリプト（JS）も同じ API で書き込み、未作成時は新規作成して Undo で戻せることを確認する
    await roundTrip(() => {
      const r = writeScreenFile(ws, "confirm", "script", "export default function () {}\n", "");
      return r.ok ? r.undo : undefined;
    });
  },
  "POST /screens/reset": async () => {
    copyScreenUndoable(ws, "confirm", undefined);
    addScreenScript(ws, "confirm");
    const { after } = await roundTrip(() => resetScreenUndoable(ws, "confirm").undo);
    // リセット時はテンプレートと画面スクリプトがタイムスタンプ付きファイル名に退避され、ui.templates の登録が解除される
    expect(Object.keys(after).filter((f) => /\.reset-\d{8}-\d{6}\.(html|js)$/.test(f))).toHaveLength(2);
    expect(after["ui/screens/confirm/confirm.html"]).toBeUndefined();
    expect(JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")).ui?.templates).toEqual({ confirm: "ui/screens/confirm/confirm.html" });
  },
  "POST /assets/rename": async () => {
    // 立ち絵フォルダをリネームすると cast.json とシナリオ内の参照も更新され、Undo で両方とも元に戻る
    await roundTrip(() => renameAsset(ws, "characters", "akari", "heroine/akari").undo);
    await roundTrip(() => renameAsset(ws, "backgrounds", "hill_dusk.webp", "dusk/hill.webp").undo);
  },
  "POST /assets/replace": async () => {
    // 同名での画像差し替えと拡張子変更を伴う差し替え（シナリオ参照更新あり）の双方で、Undo によりファイルと参照が元に戻る
    await roundTrip(() => replaceAsset(ws, "backgrounds", "hill_dusk.webp", "hill_dusk.webp", png(3)).undo);
    await roundTrip(() => replaceAsset(ws, "backgrounds", "hill_dusk.webp", "hill_dusk.png", png(4)).undo);
  },
  "POST /assets/trash": async () => {
    await roundTrip(() => trashAsset(ws, "backgrounds", "hill_night.webp").undo);
    await roundTrip(() => trashAsset(ws, "characters", "sou").undo);
  },
  "POST /assets/trash-many": async () => {
    await roundTrip(() => trashAssets(ws, [{ kind: "se", path: "chime.wav" }, { kind: "characters", path: "akari/normal.webp" }]).undo);
  },
  "POST /asset": async () => {
    // 新規サブフォルダへのアセット追加と同名ファイルの上書きアップロードを検証する
    const journals = { journals: ws.journals, after: () => ws.forgetAssets() };
    await roundTrip(() => {
      const r = data().upload("characters", "mio/smile.png", png(1), false, journals);
      return r.ok ? r.undo : undefined;
    });
    await roundTrip(() => {
      const r = data().upload("backgrounds", "hill_dusk.webp", png(2), true, journals);
      return r.ok ? r.undo : undefined;
    });
  },
  "POST /cast/rename": async () => {
    await roundTrip(() => renameCast(ws, { kind: "cast", from: "アカリ", to: "akari" }).undo);
    await roundTrip(() => renameCast(ws, { kind: "speaker", from: "アカリ", to: "明里" }).undo);
    // キャラクター ID と表示名を同時にリネームした場合も 1 つの Undo ジャーナルで両方とも元に戻る
    await roundTrip(() => renameCast(ws, { kind: "cast", from: "アカリ", to: "明里", speakerToo: true }).undo);
  },
};

describe("ファイルを動かす操作を元に戻す", () => {
  const journalRoutes = Object.entries(WRITE_ROUTES)
    .filter(([, kind]) => kind === "journal")
    .map(([route]) => route);

  it("戻せる口には、戻して確かめる手順がある", () => {
    expect(journalRoutes.filter((r) => !ROUND_TRIPS[r])).toEqual([]);
    expect(Object.keys(ROUND_TRIPS).filter((r) => !journalRoutes.includes(r))).toEqual([]);
  });

  for (const route of journalRoutes) {
    it(`${route}: 戻すと設定もファイルも前と同じ、やり直すとあとと同じ`, async () => {
      await ROUND_TRIPS[route]!();
    });
  }

  it("操作のあとでほかに変わったものは戻さない（changed）。開発サーバーが覚えていないものは gone", () => {
    const id = trashAsset(ws, "backgrounds", "hill_night.webp").undo!;
    // 操作後に外部変更が加わった対象パス（ゴミ箱移動後に同名ファイルが新規配置された場合など）は changed 状態となり Undo を拒否する
    writeFileSync(join(dir, "assets/backgrounds/hill_night.webp"), "x");
    expect(ws.journals.state(id)).toBe("changed");
    expect(ws.journals.apply(id, "undone")).toEqual({ ok: false, state: "changed" });
    expect(readFileSync(join(dir, "assets/backgrounds/hill_night.webp"), "utf8")).toBe("x");
    expect(ws.journals.state("u999")).toBe("gone");
  });

  it("ごみ箱から手で戻したあとの ⌘Z は、もう戻したものとして扱う", () => {
    const original = snapshot();
    const r = trashAsset(ws, "backgrounds", "hill_night.webp");
    // 素材画面の「元に戻す」（ゴミ箱からの個別復元 restoreTrash）を実行した場合もジャーナル状態が undone に同期される
    restoreTrash(ws, r.id);
    expect(snapshot()).toEqual(original);
    expect(ws.journals.state(r.undo!)).toBe("undone");
    expect(ws.journals.apply(r.undo!, "undone")).toEqual({ ok: true });
    expect(snapshot()).toEqual(original);
    // Redo を実行すると再びゴミ箱移動後の状態になる
    expect(ws.journals.apply(r.undo!, "applied")).toEqual({ ok: true });
    expect(existsSync(join(dir, "assets/backgrounds/hill_night.webp"))).toBe(false);
  });
});

describe("書き換える口の一覧", () => {
  it("開発サーバーの書き換える口は、すべて undo-routes.ts に ⌘Z での戻し方を書いてある", () => {
    const routes = [...serverSource.matchAll(/case "((?:POST|PUT|DELETE|PATCH) \/[^"]*)"/g)].map((m) => m[1]!);
    expect(routes.length).toBeGreaterThan(30);
    expect(routes.filter((r) => !(r in WRITE_ROUTES))).toEqual([]);
    expect(Object.keys(WRITE_ROUTES).filter((r) => !routes.includes(r))).toEqual([]);
  });
});
