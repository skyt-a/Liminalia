// @ts-check
/**
 * エクスポートされたデスクトップ版のウィンドウ位置・サイズ状態の保存と復元（main.cjs とテストから参照）。
 * ウィンドウ終了時および移動・リサイズ時に userData 配下の window.json へ状態を保存し、次回起動時はウィンドウ表示前に適用する。
 * 前回のディスプレイが取り外されている場合やウィンドウ位置が画面外になった場合は中央に再配置し、作業領域を超えるサイズは縮小する。
 */
const fs = require("node:fs");
const path = require("node:path");

/**
 * @typedef {{ x: number, y: number, width: number, height: number }} Rect
 * @typedef {{ bounds: Rect, display?: number, fullscreen?: boolean, maximized?: boolean }} WindowState
 * @typedef {{ id: number, workArea: Rect }} DisplayInfo
 */

/** @param {unknown} r @returns {r is Rect} */
function isRect(r) {
  if (!r || typeof r !== "object") return false;
  const o = /** @type {Record<string, unknown>} */ (r);
  return ["x", "y", "width", "height"].every((k) => typeof o[k] === "number" && Number.isFinite(o[k])) && /** @type {number} */ (o.width) > 0 && /** @type {number} */ (o.height) > 0;
}

/**
 * 保存されたウィンドウ状態をファイルから読み込む（存在しないか形式が不正な場合は null を返す）。
 * @param {string} file
 * @returns {WindowState | null}
 */
function readWindowState(file) {
  try {
    const o = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!o || !isRect(o.bounds)) return null;
    /** @type {WindowState} */
    const out = { bounds: { x: Math.round(o.bounds.x), y: Math.round(o.bounds.y), width: Math.round(o.bounds.width), height: Math.round(o.bounds.height) } };
    if (typeof o.display === "number") out.display = o.display;
    if (o.fullscreen === true) out.fullscreen = true;
    if (o.maximized === true) out.maximized = true;
    return out;
  } catch {
    // 状態ファイルが存在しないか読み取れない場合は null を返し、既定サイズで開かせる
    return null;
  }
}

/**
 * ウィンドウ状態をファイルにアトミック保存する（書き込みに失敗した場合は無視する）。
 * @param {string} file
 * @param {WindowState} state
 */
function writeWindowState(file, state) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(state));
    fs.renameSync(`${file}.tmp`, file);
  } catch {
    // ウィンドウ状態の保存に失敗してもプレイ継続には影響しないため無視する
  }
}

/** @param {Rect} a @param {Rect} b */
function overlap(a, b) {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * 保存されたウィンドウ位置・サイズを現在のディスプレイ構成に合わせて調整する。
 * displays は現在接続中のディスプレイ一覧（先頭はプライマリディスプレイ）。saved が無効な場合は null を返す。
 * - 保存時のディスプレイ ID が存在し重なりがあればそのディスプレイ、無ければ重なり面積が最大のディスプレイ、いずれとも重ならなければプライマリディスプレイを選択する
 * - 選択ディスプレイの作業領域を超える場合はアスペクト比を維持したまま収まるサイズに縮小する（scaled: true）
 * - ウィンドウ上端（タイトルバー付近）が作業領域内に収まっていない場合や別ディスプレイへ移動する場合は画面中央に配置し、収まっていればはみ出し分のみクランプする
 * @param {WindowState | null} saved
 * @param {readonly DisplayInfo[]} displays
 * @returns {{ bounds: Rect, display: number, scaled: boolean } | null}
 */
function placeWindow(saved, displays) {
  if (!saved || displays.length === 0) return null;
  const b = saved.bounds;
  const byId = saved.display === undefined ? undefined : displays.find((d) => d.id === saved.display);
  const best = displays.reduce((a, d) => (overlap(b, d.workArea) > overlap(b, a.workArea) ? d : a), /** @type {DisplayInfo} */ (displays[0]));
  const target = byId && overlap(b, byId.workArea) > 0 ? byId : overlap(b, best.workArea) > 0 ? best : /** @type {DisplayInfo} */ (displays[0]);
  const area = target.workArea;
  const scale = Math.min(1, area.width / b.width, area.height / b.height);
  const width = Math.max(1, Math.floor(b.width * scale));
  const height = Math.max(1, Math.floor(b.height * scale));
  // タイトルバー付近の上端領域（高さ 40px、幅最大 200px）が作業領域内に十分残っているか判定する
  const top = { x: b.x, y: b.y, width: Math.min(width, 200), height: 40 };
  const keep = overlap(b, area) > 0 && overlap(top, area) >= Math.min(width, 200) * 20;
  let x;
  let y;
  if (keep) {
    // Windows のウィンドウ外枠には作業領域外へ数 px はみ出す不可視ボーダーが含まれるため、わずかなはみ出しを許容する
    const slack = 16;
    x = Math.min(Math.max(b.x, area.x - slack), area.x + area.width - width + slack);
    y = Math.min(Math.max(b.y, area.y), area.y + area.height - height + slack);
  } else {
    x = Math.round(area.x + (area.width - width) / 2);
    y = Math.round(area.y + (area.height - height) / 2);
  }
  return { bounds: { x, y, width, height }, display: target.id, scaled: scale < 1 };
}

module.exports = { readWindowState, writeWindowState, placeWindow };
