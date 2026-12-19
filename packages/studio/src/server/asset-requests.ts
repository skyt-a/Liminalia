import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { assetReferences, castAssetReferences } from "@liminalia/lang";
import type { AssetRequest, AssetRequestsResult } from "../protocol.ts";
import { voiceList } from "./voices.ts";
import { writeAtomic, type StudioWorkspace } from "./workspace.ts";

/** 素材依頼表の出力先パス（プロジェクトルートからの相対パス。ビルド出力と同じ exports/ 配下で、デフォルトの .gitignore 対象）。 */
export const ASSET_REQUESTS_FILE = "exports/asset-requests.csv";

/** 立ち絵差分が未登録であることを示す診断メッセージの抽出パターン（`@liminalia/lang` check.ts の unknown-variant）。 */
const UNKNOWN_VARIANT = /^(.+) の (.+) に差分 (.+) はありません$/;

/**
 * 制作発注・素材管理用の未揃い素材リストを生成する。
 * シナリオやキャスト定義から参照されているが実ファイルがない素材、未登録の立ち絵差分、未収録のボイスを収集し、
 * 初出箇所（エントリファイルを先頭とし、残りはファイル名順・行番号順）、該当行の本文、参照回数とともに一覧化する。
 */
export function assetRequests(ws: StudioWorkspace): AssetRequest[] {
  const files = ws.files();
  const entry = ws.project.config.entry.split("#")[0]!;
  const order = [...files.filter((f) => f === entry), ...files.filter((f) => f !== entry)];
  const rank = new Map(order.map((f, i) => [f, i] as const));
  const index = ws.assets();
  const sets = new Map<string, Set<string>>();
  const exists = (folder: string, path: string) => {
    if (!index[folder]) return existsSync(join(ws.project.paths.assets, folder, path));
    let set = sets.get(folder);
    if (!set) sets.set(folder, (set = new Set(index[folder])));
    return set.has(path);
  };
  const texts = new Map<string, string[]>();
  const lineText = (file: string, line: number) => {
    let lines = texts.get(file);
    if (!lines) texts.set(file, (lines = ws.script(file).text.split("\n")));
    return (lines[line - 1] ?? "").trim();
  };
  const byKey = new Map<string, AssetRequest>();
  const add = (key: string, row: Omit<AssetRequest, "count">) => {
    const had = byKey.get(key);
    if (had) had.count++;
    else byKey.set(key, { ...row, count: 1 });
  };
  for (const file of order) {
    for (const r of assetReferences(ws.script(file).script, ws.commands)) {
      if (!exists(r.folder, r.path)) add(`asset:${r.folder}/${r.path}`, { kind: "asset", folder: r.folder, name: r.path, file, line: r.line, text: lineText(file, r.line) });
    }
  }
  // キャスト定義（cast.json）から参照されている立ち絵画像
  for (const r of castAssetReferences(ws.castFile.cast as Record<string, unknown>)) {
    const folder = r.folder ?? "characters";
    if (!exists(folder, r.path)) add(`asset:${folder}/${r.path}`, { kind: "asset", folder, name: r.path, who: r.who, file: "cast.json", line: 1, text: "" });
  }
  // 未定義の立ち絵差分（構文チェックの unknown-variant 診断から抽出）
  for (const d of ws.check().diagnostics) {
    const m = d.code === "unknown-variant" ? UNKNOWN_VARIANT.exec(d.message) : null;
    if (!m || !rank.has(d.file)) continue;
    const [, who, appearance, variant] = m;
    add(`variant:${who}\u0000${appearance}\u0000${variant}`, { kind: "variant", folder: "characters", name: appearance === "default" ? variant! : `${appearance}/${variant}`, who: who!, file: d.file, line: d.line, text: lineText(d.file, d.line) });
  }
  // 未収録ボイス（命名規則に対応する音声ファイルがまだ存在しない台詞）
  for (const r of voiceList(ws).rows) {
    if (r.voice === "" || r.exists || byKey.has(`asset:${r.folder}/${r.voice}`)) continue;
    add(`voice:${r.folder}/${r.voice}`, { kind: "voice", folder: r.folder, name: r.voice, who: r.speaker, file: r.file, line: r.line, text: lineText(r.file, r.line) });
  }
  const at = (r: AssetRequest) => rank.get(r.file) ?? Number.MAX_SAFE_INTEGER;
  return [...byKey.values()].sort((a, b) => at(a) - at(b) || a.line - b.line);
}

/** 素材依頼表を CSV 文字列に整形する（Excel で文字化けしないよう UTF-8 BOM を付与し、改行は CRLF とする）。 */
export function assetRequestsCsv(rows: readonly AssetRequest[], english: boolean): string {
  const kinds = english ? { asset: "Asset", variant: "Sprite variant", voice: "Voice" } : { asset: "素材", variant: "立ち絵の差分", voice: "ボイス" };
  const head = english ? ["Kind", "Folder", "Name", "Character", "First used in", "Line", "Text", "Uses"] : ["種類", "フォルダ", "名前", "キャラクター", "初めて使うファイル", "行", "その行", "使う回数"];
  const cell = (v: string | number) => {
    const s = String(v);
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const lines = [head, ...rows.map((r) => [kinds[r.kind], r.folder, r.name, r.who ?? "", r.file === "cast.json" ? r.file : `${r.file}.lim`, r.line, r.text, r.count])];
  return `﻿${lines.map((l) => l.map(cell).join(",")).join("\r\n")}\r\n`;
}

/** 素材依頼表を生成して `exports/asset-requests.csv` に書き出す。 */
export function writeAssetRequests(ws: StudioWorkspace, english: boolean): AssetRequestsResult {
  const rows = assetRequests(ws);
  const path = join(ws.project.root, ...ASSET_REQUESTS_FILE.split("/"));
  mkdirSync(join(path, ".."), { recursive: true });
  writeAtomic(path, assetRequestsCsv(rows, english));
  return { path: ASSET_REQUESTS_FILE, count: rows.length };
}
