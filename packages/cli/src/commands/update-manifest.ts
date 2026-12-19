import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join, relative, resolve } from "node:path";
import { buildPack, loadProject, type Project } from "@liminalia/project";
import { isTestBuild, testBuildProblem } from "../built.ts";
import { updateModule, type Notes, type UpdateFile, type UpdateManifest, type UpdatePack } from "../update.ts";
import { zipFolder } from "../zip.ts";
import { encryptPack } from "./pack.ts";

/**
 * lim update-manifest [プロジェクト] --base-url <URL> [--pack <パック>,…] [--app <OS>=<ファイル>,…] [--page <URL>]
 *                     [--notes <テキスト> | --notes-file <ファイル>] [--version <バージョン>] [--out <フォルダ>] [--fresh] [--sign-key <秘密鍵.pem>] [--allow-test]
 *
 * デスクトップ版の自動更新チェック（liminalia.json の build.update.url）が参照するマニフェスト update.json と配布ファイルを out（既定は dist/update/）に生成する。
 * out 配下のファイルを --base-url の配信先に配置し、build.update.url には <base-url>update.json を設定して運用する。
 * - パック（--pack）: 未ビルドの packs/<id>/（内部でビルドを実行）、lim pack 出力ディレクトリ、またはビルド済み zip を受け取り、<id>-<version>.zip として出力し SHA-256 ハッシュを記録する。requires（対象本体バージョン）は pack.json の requires、未指定なら現在のプロジェクト version。
 * - アプリ本体（--app）: OS（windows, mac, linux）ごとのインストーラーやアーカイブをコピーして SHA-256 ハッシュを記録する。--page はダウンロードページの URL。テストビルド（lim build --feedback）は既定で拒否する（--allow-test で許可）。
 * - 出力先に既存の update.json がある場合、今回指定されなかった既存パック（旧本体バージョン向けなど）のエントリを引き継ぐ（--fresh 指定時は引き継がない）。
 * - --sign-key（または環境変数 LIMINALIA_UPDATE_SIGN_KEY）の秘密鍵で Ed25519 署名を付与する（build.update.publicKey 設定時は署名必須）。
 */
export interface UpdateManifestOptions {
  baseUrl: string;
  packs?: string[];
  apps?: Partial<Record<"windows" | "mac" | "linux", string>>;
  page?: string;
  notes?: Notes;
  version?: string;
  out?: string;
  fresh?: boolean;
  /** Ed25519 署名用の秘密鍵（PEM）ファイルパス。省略時は環境変数 LIMINALIA_UPDATE_SIGN_KEY を参照する。 */
  signKey?: string;
  /** テストビルド（lim build --feedback）のアプリ本体を含めることを許可するか。 */
  allowTest?: boolean;
}

/** --notes-file のファイルを読み込む（.json の場合は言語コード → テキストのマップ、それ以外はプレーンテキスト）。 */
export function readNotesFile(file: string): Notes {
  const text = readFileSync(file, "utf8");
  if (extname(file).toLowerCase() !== ".json") return text.trim();
  const json = JSON.parse(text) as unknown;
  if (typeof json === "string") return json;
  if (json && typeof json === "object" && !Array.isArray(json) && Object.values(json).every((v) => typeof v === "string")) return json as Record<string, string>;
  throw new Error(`${file} は文字列か、言語 → 文字列の JSON で書きます`);
}

/** --app windows=a.exe,mac=b.zip 形式の OS 別配布ファイル指定をパースする。 */
export function parseApps(value: string): Partial<Record<"windows" | "mac" | "linux", string>> {
  const out: Partial<Record<"windows" | "mac" | "linux", string>> = {};
  for (const part of value.split(",").map((x) => x.trim()).filter(Boolean)) {
    const m = /^(windows|mac|linux)=(.+)$/.exec(part);
    if (!m) throw new Error(`--app は windows=ファイル、mac=ファイル、linux=ファイル の形で書きます: ${part}`);
    out[m[1] as "windows" | "mac" | "linux"] = m[2]!;
  }
  return out;
}

export async function runUpdateManifest(dir: string, o: UpdateManifestOptions): Promise<boolean> {
  const project = loadProject(dir);
  try {
    const r = await makeUpdateManifest(project, o);
    console.log(`${relative(process.cwd(), join(r.out, "update.json"))}:`);
    if (r.manifest.signature) console.log("  署名: Ed25519");
    if (r.manifest.app) {
      const files = Object.keys(r.manifest.app.files ?? {});
      console.log(files.length > 0 ? `  本体 ${r.manifest.app.version}（${files.join("、")}）` : `  本体 ${r.manifest.app.version}（ダウンロードのページだけ）`);
    }
    for (const p of r.manifest.packs ?? []) {
      const size = p.size !== undefined ? ` ${(p.size / 1024 / 1024).toFixed(1)} MB` : "";
      console.log(p.requires ? `  パック ${p.id} ${p.version}（本体 ${p.requires} 向け）${size}` : `  パック ${p.id} ${p.version}${size}`);
    }
    console.log(`\n${relative(process.cwd(), r.out)} の中身を ${o.baseUrl} に置き、liminalia.json の build.update.url を ${new URL("update.json", r.base).toString()} にしてください`);
    return true;
  } catch (e) {
    console.error(`マニフェストを作れませんでした: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

/**
 * 秘密鍵が指定されていればマニフェストに Ed25519 署名を付与する。
 * プロジェクトに公開鍵（build.update.publicKey）が設定されているにもかかわらず秘密鍵が未指定の場合や、秘密鍵がいずれの公開鍵ともペアにならない場合はエラーにする（ゲーム側で署名検証エラーになり適用されないため）。
 */
export function signIfAsked(manifest: UpdateManifest, publicKey: string | string[] | undefined, keyFile: string | undefined): UpdateManifest {
  const keys = publicKey === undefined ? [] : Array.isArray(publicKey) ? publicKey : [publicKey];
  if (!keyFile) {
    if (keys.length > 0) throw new Error("liminalia.json の build.update.publicKey があるので、署名の秘密鍵が要ります（--sign-key か環境変数 LIMINALIA_UPDATE_SIGN_KEY に、lim update-key で作った .pem のパス）");
    return manifest;
  }
  if (!existsSync(keyFile)) throw new Error(`署名の秘密鍵 ${keyFile} がありません`);
  const pem = readFileSync(keyFile, "utf8");
  const signed = updateModule.signManifest(manifest, pem);
  if (keys.length > 0 && !updateModule.verifyManifestSignature(signed, keys).ok) {
    throw new Error(`秘密鍵 ${keyFile}（公開鍵 ${updateModule.publicKeyOf(pem)}）が、liminalia.json の build.update.publicKey と組になっていません`);
  }
  return signed;
}

/** 更新マニフェスト（update.json）および配布用ファイル群を生成する。 */
export async function makeUpdateManifest(project: Project, o: UpdateManifestOptions): Promise<{ manifest: UpdateManifest; out: string; base: string }> {
  const cfg = project.config;
  const base = o.baseUrl.endsWith("/") ? o.baseUrl : `${o.baseUrl}/`;
  if (!updateModule.allowedUrl(new URL("x", base).toString())) throw new Error(`--base-url は https:// の URL で書きます: ${o.baseUrl}`);
  const version = o.version ?? cfg.version;
  if (!version) throw new Error("本体のバージョンがありません（liminalia.json の version か --version）");
  const out = resolve(o.out ?? join(project.paths.out, "update"));
  mkdirSync(out, { recursive: true });
  const fileEntry = (file: string): UpdateFile => ({ url: new URL(encodeURIComponent(basename(file)), base).toString(), sha256: updateModule.sha256File(file), size: statSync(file).size });
  const work = mkdtempSync(join(tmpdir(), "liminalia-update-"));
  try {
    // 出力先ファイル名 → 元ファイルパスのマップ（パックの zip とアプリ本体のファイル名衝突を検知するため）
    const placed = new Map<string, string>();

    // ---- パックの処理 ----
    const packs: UpdatePack[] = [];
    for (const spec of o.packs ?? []) {
      const path = resolve(project.root, spec);
      if (!existsSync(path)) throw new Error(`パック ${spec} がありません`);
      let folder: string;
      if (statSync(path).isFile()) {
        // zip 指定時は内部の pack.json を読み取るため一時ディレクトリに展開する
        folder = join(work, `unzip-${packs.length}`);
        updateModule.extractZip(path, folder);
        if (!existsSync(join(folder, "pack.json"))) {
          const only = readdirSync(folder).filter((d) => !d.startsWith("."));
          if (only.length === 1 && existsSync(join(folder, only[0]!, "pack.json"))) folder = join(folder, only[0]!);
        }
      } else folder = path;
      if (!existsSync(join(folder, "pack.json"))) throw new Error(`${spec} に pack.json がありません`);
      let pack = JSON.parse(readFileSync(join(folder, "pack.json"), "utf8")) as { id: string; version?: string; requires?: string; title?: string; files?: unknown };
      if (!pack.files && statSync(path).isDirectory()) {
        // 未ビルドのソースパック（packs/<id>/）が渡された場合は lim pack と同様にビルドする
        const built = join(work, "built", pack.id);
        const r = await buildPack(project, folder, built);
        if (r.problems.length > 0) throw new Error(`パック ${pack.id} のシナリオにエラーがあります\n${r.problems.join("\n")}`);
        // 本体暗号化（build.encrypt）が有効なプロジェクトでは配信パックもデスクトップ版の鍵で暗号化する（自動更新はデスクトップ版専用）
        if (cfg.build?.encrypt) encryptPack(project, built, "desktop");
        folder = built;
        pack = JSON.parse(readFileSync(join(folder, "pack.json"), "utf8")) as typeof pack;
      }
      if (!pack.version) throw new Error(`パック ${pack.id} の pack.json に version がありません（アップデートは version で新しいかを比べます）`);
      const zip = join(out, `${pack.id}-${pack.version}.zip`);
      placed.set(basename(zip), `パック ${pack.id}`);
      if (statSync(path).isFile() && folder.startsWith(work)) copyFileSync(path, zip);
      else {
        // zip 内のディレクトリ構成を <id>/… に揃える（ランタイム側は単一トップフォルダ配下の pack.json も認識する）
        const stage = join(work, "stage", pack.id);
        cpSync(folder, stage, { recursive: true });
        rmSync(zip, { force: true });
        await zipFolder(join(work, "stage"), pack.id, zip);
        rmSync(join(work, "stage"), { recursive: true, force: true });
      }
      packs.push({ id: pack.id, version: pack.version, requires: pack.requires ?? version, ...(pack.title ? { title: pack.title } : {}), ...fileEntry(zip) });
    }

    // ---- アプリ本体の処理 ----
    let app: UpdateManifest["app"];
    if (o.page || (o.apps && Object.keys(o.apps).length > 0)) {
      const files: NonNullable<NonNullable<UpdateManifest["app"]>["files"]> = {};
      for (const [os, spec] of Object.entries(o.apps ?? {}) as ["windows" | "mac" | "linux", string][]) {
        const file = resolve(project.root, spec);
        if (!existsSync(file) || !statSync(file).isFile()) throw new Error(`本体の更新のファイル ${spec} がありません（フォルダではなく、インストーラーや zip を指定します）`);
        if (!o.allowTest && isTestBuild(file, project.paths.out)) throw new Error(testBuildProblem(spec));
        const dest = join(out, basename(file));
        // 異なる元ファイルが同一の出力ファイル名になると後からコピーしたファイルで上書きされ SHA-256 が不一致になるためエラーにする
        const earlier = placed.get(basename(file));
        if (earlier !== undefined && earlier !== file) throw new Error(`本体の更新のファイル ${spec} は、置き先でほかのファイルと同じ名前（${basename(file)}）になります。どちらかのファイルの名前を替えてください`);
        placed.set(basename(file), file);
        if (resolve(file) !== dest) copyFileSync(file, dest);
        files[os] = fileEntry(dest);
      }
      app = { version, ...(o.page ? { page: o.page } : {}), ...(o.notes !== undefined ? { notes: o.notes } : {}), ...(Object.keys(files).length > 0 ? { files } : {}) };
    }
    // アプリ本体の更新エントリがない場合はリリースノート（notes）を各パック側に付与する
    if (!app && o.notes !== undefined) for (const p of packs) p.notes = o.notes;

    // ---- 既存マニフェストからの他バージョン向けパックの引き継ぎ ----
    const previous = join(out, "update.json");
    if (!o.fresh && existsSync(previous)) {
      const old = updateModule.validateManifest(JSON.parse(readFileSync(previous, "utf8")) as unknown, base).manifest;
      for (const p of old?.packs ?? []) if (!packs.some((n) => n.id === p.id && (n.requires ?? "") === (p.requires ?? ""))) packs.push(p);
    }

    let manifest: UpdateManifest = { format: "liminalia-update", formatVersion: 1, ...(app ? { app } : {}), ...(packs.length > 0 ? { packs } : {}) };
    const { problems } = updateModule.validateManifest(manifest, base);
    if (problems.length > 0) throw new Error(problems.join("\n"));
    manifest = signIfAsked(manifest, cfg.build?.update?.publicKey, o.signKey ?? process.env.LIMINALIA_UPDATE_SIGN_KEY);
    writeFileSync(previous, `${JSON.stringify(manifest, null, 2)}\n`);
    return { manifest, out, base };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
