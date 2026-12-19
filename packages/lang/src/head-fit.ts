import { appearanceKey, flipAxisRatio, FRAME_POSITIONS, variantPreview, type CastEntry, type CastFrame } from "./cast.ts";
import { cloneFrame, framePositionNames, positionOf, referenceVariantKey, type FullFrame, type Size } from "./cast-edit.ts";
import { sha256Hex } from "./sha256.ts";

/**
 * 立ち絵の頭部基準点（画像左上からの px 座標）。衣装や表情の差分を切り替えた際に頭のサイズや顎の位置がずれないよう、
 * 画像の外接矩形ではなく頭部を基準に表示枠（frame）を揃えるために使用する（Studio の「頭の大きさを揃える」機能）。
 */
export interface HeadMark {
  /** 顎先の座標（px）。 */
  chinX: number;
  chinY: number;
  /** 頭頂の Y 座標（px）。 */
  top: number;
  /** 頭部本体と主要な髪の外形横幅（px。長髪の毛先や添えた手は含めない）。 */
  width: number;
  /** 計測時点の元画像サイズ（px）。画像差し替えの検知に使用する。 */
  imageWidth: number;
  imageHeight: number;
  /**
   * 計測時点の画像ファイルのコンテンツハッシュ（imageContentHash）。同一パスかつ同一解像度のまま差し替えられた画像を識別する。
   * 旧バージョンで保存されたデータでは未設定、または旧形式ハッシュ（バイト長 + 32bit ハッシュ2種）が入っている場合があり、その場合は未確認扱いとする（savedHeadMark）。
   */
  imageHash?: string;
}

/** スケール算出時に頭部高さと頭部幅へ割り当てる重み（合計 1.0）。 */
const HEIGHT_WEIGHT = 0.565;
const WIDTH_WEIGHT = 0.435;
const OPAQUE = 32;
/** 首のくびれから顎を検出できない場合のフォールバック比率（頭部高さ ÷ 不透明領域全体の高さ）。 */
const HEAD_RATIO = 0.165;
/** 基準枠のアスペクト比が元画像とこの許容値を超えて乖離している場合、歪んだ基準とみなして位置合わせをスキップする。 */
const ASPECT_TOLERANCE = 0.02;

export function headHeight(mark: HeadMark): number {
  return mark.chinY - mark.top;
}

/** 計測点が有効か検証する（幅と高さが正の有限値で、元画像サイズと一致し画像範囲内に収まっていること）。 */
export function validHeadMark(mark: HeadMark, size: Size): boolean {
  const finite = [mark.chinX, mark.chinY, mark.top, mark.width].every(Number.isFinite);
  return finite && mark.width > 0 && headHeight(mark) > 0 && mark.top >= 0 && mark.chinY <= size.height && mark.chinX >= 0 && mark.chinX <= size.width && mark.imageWidth === size.width && mark.imageHeight === size.height;
}

/** 画像コンテンツハッシュの接頭辞（SHA-256 形式。旧バージョンのハッシュにはこの接頭辞がない）。 */
const IMAGE_HASH_PREFIX = "sha256-";

/**
 * 画像ファイルバイナリのコンテンツハッシュ（`"sha256-" + SHA-256 16進文字列`）を計算し、画像の差し替え検知に使用する。
 * 実行環境によらず同一値になるよう、デコード後の RGBA ピクセルではなくファイル生バイト列から算出する（デコード結果はブラウザや色空間処理で差異が出る場合があるため）。
 * 旧形式（バイト長 + 32bit ハッシュ2種）は衝突の可能性があるため、savedHeadMark で再確認対象として扱う。
 */
export function imageContentHash(bytes: Uint8Array): string {
  return `${IMAGE_HASH_PREFIX}${sha256Hex(bytes)}`;
}

/**
 * 保存済みの頭部計測点（saved）を現在の画像（サイズ size、コンテンツハッシュ hash）に適用できるか判定する。
 * - サイズと SHA-256 ハッシュが一致する場合は確認済み（confirmed: true）としてそのまま使用する
 * - ハッシュ未保存の旧データ、旧形式ハッシュ、または現在画像のハッシュが未取得（hash === null）の場合は、初期値として採用しつつ未確認（confirmed: false）とする
 * - サイズ不一致またはハッシュ不一致（同一パス・同一サイズの別画像への差し替え）の場合は破棄し（mark: null）、再推定させる
 */
export function savedHeadMark(saved: HeadMark | undefined, size: Size, hash: string | null): { mark: HeadMark | null; confirmed: boolean } {
  if (!saved || !validHeadMark(saved, size)) return { mark: null, confirmed: false };
  if (saved.imageHash === undefined || !saved.imageHash.startsWith(IMAGE_HASH_PREFIX) || hash === null) return { mark: saved, confirmed: false };
  return saved.imageHash === hash ? { mark: saved, confirmed: true } : { mark: null, confirmed: false };
}

/**
 * RGBA ピクセル配列から頭部の計測点を自動推定する（ユーザー確認用の初期値）。
 * 頭頂は不透明領域の上端、頭部幅は頭から首へ細くなる手前までの中央スパンの最大幅、顎は首（上端から 30% 以内の最小幅位置）に幅が近づく最初の行とする。首のくびれが見つからない場合（長髪など）は不透明領域高さの 16.5% で推定する。
 * 長髪、帽子、大きなポーズなどでは誤差が出るため Studio 画面上で手動調整できる前提とする。完全透明な画像では null を返す。
 */
export function estimateHead(pixels: ArrayLike<number>, width: number, height: number): HeadMark | null {
  const solid = (x: number, y: number) => pixels[(y * width + x) * 4 + 3]! >= OPAQUE;
  let top = -1;
  let bottom = -1;
  for (let y = 0; y < height && (top < 0 || bottom < 0); y++) {
    for (let x = 0; x < width; x++) {
      if (top < 0 && solid(x, y)) top = y;
      if (bottom < 0 && solid(x, height - 1 - y)) bottom = height - 1 - y;
    }
  }
  if (top < 0 || bottom < top) return null;
  const body = bottom - top + 1;
  // 頭頂の中心 X 座標: 上端から数行分の不透明ピクセルの平均 X 座標
  let sum = 0;
  let count = 0;
  for (let y = top; y < Math.min(bottom + 1, top + Math.max(3, Math.round(body * 0.02))); y++) {
    for (let x = 0; x < width; x++) if (solid(x, y)) (sum += x), count++;
  }
  const centerX = Math.round(sum / count);
  /** 行 y において centerX を含む不透明ピクセルの連続区間 [left, right) を返す（含まない場合は最も近い区間）。 */
  const span = (y: number): [number, number] | null => {
    let seed = -1;
    for (let d = 0; d < width && seed < 0; d++) {
      if (centerX - d >= 0 && solid(centerX - d, y)) seed = centerX - d;
      else if (centerX + d < width && solid(centerX + d, y)) seed = centerX + d;
    }
    if (seed < 0) return null;
    let l = seed;
    let r = seed;
    while (l > 0 && solid(l - 1, y)) l--;
    while (r < width - 1 && solid(r + 1, y)) r++;
    return [l, r + 1];
  };
  const limit = Math.min(bottom, top + Math.round(body * 0.3));
  const widths: number[] = [];
  for (let y = top; y <= limit; y++) {
    const s = span(y);
    widths.push(s ? s[1] - s[0] : 0);
  }
  // 頭部幅: 上方から幅が広がり、最大幅の 70% 未満に絞られる（首のくびれに入る）手前までの最大幅を採用し、肩で広がる前に打ち切る。
  // 頭頂のアホ毛や分け目の隙間（全体高さの 6% 未満）で早期に打ち切らないよう、一定の高さと幅に達してからくびれ判定を始める
  let maxWidth = 0;
  let widest = top;
  let narrowed = -1;
  const minHeadSpan = Math.round(body * 0.06);
  for (let i = 0; i < widths.length; i++) {
    const w = widths[i]!;
    if (w > maxWidth) (maxWidth = w), (widest = top + i);
    else if (i >= minHeadSpan && maxWidth >= minHeadSpan && w < maxWidth * 0.7) {
      narrowed = i;
      break;
    }
  }
  if (maxWidth === 0) return null;
  // 首幅: くびれ開始行から肩で幅が 1.6 倍に広がるまでの最小幅。顎は最大幅行以降で首幅の 1.15 倍以下に収まる最初の行とする
  let chin = top + Math.round(body * HEAD_RATIO);
  if (narrowed >= 0) {
    let neck = widths[narrowed]!;
    for (let i = narrowed; i < widths.length && widths[i]! <= neck * 1.6; i++) neck = Math.min(neck, widths[i]!);
    chin = top + (widths.findIndex((w, i) => i >= widest - top && w <= neck * 1.15) || narrowed);
  } else {
    // 長髪などで首のくびれが検出できない場合は標準頭身比率（全体高さの 16.5%）から顎位置を推定し、その範囲内で頭部幅を再計測する
    maxWidth = Math.max(...widths.slice(0, Math.max(1, chin - top)));
  }
  // 首より下の淡色の衣装（カーディガンなど）を肌と誤認しないよう、肌色探索範囲は顎（くびれ未検出時は全体高さの 22%）までに制限する
  const faceLimit = narrowed >= 0 ? Math.min(limit, chin) : Math.min(limit, top + Math.round(body * 0.22));
  const face = skinFace(pixels, width, top, faceLimit);
  let chinX: number;
  if (face) {
    // 肌色スパンが最大となる行（目〜頬付近）から顎までは標準頭部高さの 10〜30% 下に位置する。シルエット幅による顎推定が髪の裾などで浅く切れた場合に補正する
    const reference = body * HEAD_RATIO;
    chin = Math.round(Math.min(Math.max(chin, face.row + reference * 0.1), face.row + reference * 0.3));
    chinX = face.centerX;
  } else {
    const at = span(Math.max(top, chin - 1));
    chinX = at ? (at[0] + at[1]) / 2 : centerX;
  }
  return { chinX, chinY: chin, top, width: maxWidth, imageWidth: width, imageHeight: height };
}

/** アニメ塗りの明るい肌色ピクセルか判定する（白い服や明るい髪は R−B が小さいか G が低いため除外される）。 */
function isSkin(pixels: ArrayLike<number>, i: number): boolean {
  const r = pixels[i]!;
  const g = pixels[i + 1]!;
  const b = pixels[i + 2]!;
  return pixels[i + 3]! > 200 && r > 170 && g > 120 && b > 90 && r > g && g > b && r - b > 18 && r - b < 110 && r - g < 70;
}

/**
 * 頭部領域（top〜limit 行）内で肌色ピクセル数が最多の行（目〜頬の高さ）と、その行における最長肌色スパンの中心 X 座標を返す。
 * 肌色が検出できない画像や、顔として領域が小さすぎる場合は null を返す。
 */
function skinFace(pixels: ArrayLike<number>, width: number, top: number, limit: number): { row: number; centerX: number } | null {
  const counts: number[] = [];
  for (let y = top; y <= limit; y++) {
    let c = 0;
    for (let x = 0; x < width; x++) if (isSkin(pixels, (y * width + x) * 4)) c++;
    counts.push(c);
  }
  let peak = -1;
  let best = 0;
  for (let i = 0; i < counts.length; i++) {
    let sum = 0;
    let n = 0;
    for (let j = Math.max(0, i - 8); j <= Math.min(counts.length - 1, i + 8); j++) (sum += counts[j]!), n++;
    if (sum / n > best) (best = sum / n), (peak = i);
  }
  if (peak < 0 || best < width * 0.03) return null;
  const y = top + peak;
  let run: [number, number] | null = null;
  let start = -1;
  let last = -100;
  const close = () => {
    if (start >= 0 && (!run || last - start > run[1] - run[0])) run = [start, last];
  };
  for (let x = 0; x < width; x++) {
    if (!isSkin(pixels, (y * width + x) * 4)) continue;
    if (start < 0 || x - last > 6) (close(), (start = x));
    last = x;
  }
  close();
  const found = run as [number, number] | null;
  if (!found || found[1] - found[0] < width * 0.03) return null;
  return { row: y, centerX: (found[0] + found[1]) / 2 };
}

/**
 * 基準画像（parent）と同じ頭部サイズおよび顎位置になるよう、対象画像（next）の表示枠（FullFrame）を算出する。アスペクト比を維持した均等スケールと表示座標のみを調整する。
 * スケール比は頭部高さ比と頭部幅比の重み付き幾何平均とする。基準枠に存在する立ち位置では基準側の顎の画面座標に合わせ、
 * next.frame にのみ存在する固有の立ち位置では現在の枠における顎の画面座標を維持する。
 * 基準枠のアスペクト比が元画像と乖離している場合や計測点が無効な場合は null を返す。
 *
 * 左右反転（flip）表示時にも顎位置が揃うよう反転軸（flipAxis）も算出する（flipAxisFor）。反転軸が画像中央と一致する場合は省略する。
 */
export function fitFrameToHead(parent: { frame: FullFrame; size: Size; mark: HeadMark }, next: { size: Size; mark: HeadMark; frame?: CastFrame | undefined }): FullFrame | null {
  if (!validHeadMark(parent.mark, parent.size) || !validHeadMark(next.mark, next.size)) return null;
  const scale = parent.frame.width / parent.size.width;
  if (!(scale > 0)) return null;
  if (Math.abs(parent.frame.height / parent.size.height / scale - 1) > ASPECT_TOLERANCE) return null;
  const fit = Math.exp(HEIGHT_WEIGHT * Math.log(headHeight(parent.mark) / headHeight(next.mark)) + WIDTH_WEIGHT * Math.log(parent.mark.width / next.mark.width));
  const nextScale = scale * fit;
  const frame: FullFrame = { width: Math.round(next.size.width * nextScale), height: Math.round(next.size.height * nextScale), positions: {} };
  const shared = framePositionNames(parent.frame);
  for (const name of shared) {
    const at = positionOf(parent.frame, name);
    const chinX = at.left + parent.mark.chinX * scale;
    const chinY = at.top + parent.mark.chinY * scale;
    frame.positions[name] = { left: Math.round(chinX - next.mark.chinX * nextScale), top: Math.round(chinY - next.mark.chinY * nextScale) };
  }
  Object.assign(frame.positions, ownPositions(next, shared, frame));
  const axis = flipAxisFor(parent, next, frame);
  if (axis !== undefined) frame.flipAxis = axis;
  return frame;
}

/**
 * 左右反転表示時の反転軸 X 座標（next 画像上の px 座標。画像中央と一致する場合は undefined）を算出する。
 * 描画時は画像を枠サイズに拡大して軸で反転するため、反転時の顎の画面 X 座標は `left + (2 * axis - chinX) * scale` となる。
 * 非反転時の顎位置を基準と揃えた状態（fitFrameToHead）で反転時の顎位置も基準（基準の flipAxis、未指定時は画像中央）と一致させる条件
 * `axis = chinX + (parentAxis - parentChinX) * parentScale / scale` から軸を求める。
 */
function flipAxisFor(parent: { frame: FullFrame; size: Size; mark: HeadMark }, next: { size: Size; mark: HeadMark }, frame: Size): number | undefined {
  const parentScale = parent.frame.width / parent.size.width;
  const scale = frame.width / next.size.width;
  if (!(parentScale > 0) || !(scale > 0)) return undefined;
  const parentAxis = flipAxisRatio(parent.frame, parent.size.width) * parent.size.width;
  const axis = Math.round((next.mark.chinX + ((parentAxis - parent.mark.chinX) * parentScale) / scale) * 10) / 10;
  return Math.abs(axis - next.size.width / 2) < 0.05 ? undefined : axis;
}

/**
 * 対象差分の現在枠にのみ定義されている固有の立ち位置（shared に含まれない立ち位置名）を、新しい枠サイズ（to）に合わせて再計算する。
 * 現在の枠における顎の画面座標が変わらないよう配置し、現在枠が未設定（実寸表示）の差分では空オブジェクトを返す。
 */
function ownPositions(next: { size: Size; mark: HeadMark; frame?: CastFrame | undefined }, shared: readonly string[], to: Size): Record<string, { left: number; top: number }> {
  const out: Record<string, { left: number; top: number }> = {};
  if (!next.frame?.positions) return out;
  const from = cloneFrame(next.frame);
  for (const name of Object.keys(next.frame.positions)) {
    if (shared.includes(name)) continue;
    const at = from.positions[name]!;
    const chinX = at.left + (next.mark.chinX * from.width) / next.size.width;
    const chinY = at.top + (next.mark.chinY * from.height) / next.size.height;
    out[name] = { left: Math.round(chinX - (next.mark.chinX * to.width) / next.size.width), top: Math.round(chinY - (next.mark.chinY * to.height) / next.size.height) };
  }
  return out;
}

/**
 * 位置合わせ計算用に正規化した表示枠を返す。left / center / right が未指定の立ち位置は、実描画と同じく center（それも無ければ (0, 0)）へフォールバックする
 * （cloneFrame は未指定位置をすべて (0, 0) で埋めるため、そのまま使うと左上寄りの座標が書き込まれてしまう）。
 */
function shownFrame(frame: CastFrame): FullFrame {
  const out = cloneFrame(frame);
  for (const name of FRAME_POSITIONS) {
    if (frame.positions?.[name]) continue;
    const at = positionOf(frame, name);
    out.positions[name] = { left: Math.round(Number(at.left) || 0), top: Math.round(Number(at.top) || 0) };
  }
  // 左右反転の軸（有限数値以外は実描画と同様に未指定扱いとする）
  if (typeof frame.flipAxis === "number" && Number.isFinite(frame.flipAxis)) out.flipAxis = frame.flipAxis;
  return out;
}

/** 2つの FullFrame がサイズ、反転軸、すべての立ち位置座標において同一か判定する（キーの順序は問わない）。 */
function sameFrame(a: FullFrame, b: FullFrame): boolean {
  const names = new Set([...Object.keys(a.positions), ...Object.keys(b.positions)]);
  return a.width === b.width && a.height === b.height && a.flipAxis === b.flipAxis && [...names].every((n) => a.positions[n]?.left === b.positions[n]?.left && a.positions[n]?.top === b.positions[n]?.top);
}

/** 頭部位置合わせの対象となる差分画像パス（一枚絵またはパーツ合成のベース画像）を返す。画像がない場合は null。 */
export function headImage(entry: CastEntry, appearance: string, variant: string): string | null {
  const a = entry.appearances[appearance];
  const v = a?.variants[variant];
  if (!a || !v) return null;
  return variantPreview(a, v) || null;
}

/**
 * 位置合わせをスキップした理由。
 * - no-mark: 対象差分の画像に頭部計測点がない
 * - no-reference: 基準差分の計測点または表示枠がない（実寸表示の基準など）
 * - mismatch: 計測点が画像サイズと整合しないか、基準枠のアスペクト比が元画像と乖離している
 */
export type HeadSkipReason = "no-mark" | "no-reference" | "mismatch";

export interface HeadAlignResult {
  /** `"立ち絵セット/差分"` から算出された新しい表示枠へのマップ。現在の枠から変化がない差分は含めない。 */
  frames: Record<string, FullFrame>;
  /** 位置合わせをスキップした差分と理由の一覧。reference は no-reference 時の基準差分キー（`"立ち絵セット/差分"`）。 */
  skipped: { key: string; reason: HeadSkipReason; reference?: string }[];
}

/**
 * キャラクターの全差分を頭部基準で位置合わせした表示枠を計算する（entry 自体は変更しない。反映は applyHeadFrames で行う）。
 * 既定の立ち絵セットの基準差分（headReference: normal → default → 先頭差分の優先順）は固定し、他セットの基準差分はそれに合わせ、
 * 各セット内の他差分はそのセットの基準差分に合わせる。基準と同一画像を共有する差分（ベース画像が共通のパーツ合成差分など）には基準の算出済み枠をコピーする。
 * marks は画像パスから計測点へのマップ。計測点がない差分は変更せず skipped に記録する。
 */
export function planHeadAlign(entry: CastEntry, marks: Readonly<Record<string, HeadMark>>, sizes: Readonly<Record<string, Size>>): HeadAlignResult {
  const result: HeadAlignResult = { frames: {}, skipped: [] };
  const defaultSet = appearanceKey(entry);
  const globalKey = referenceVariantKey(entry.appearances[defaultSet]);
  const frameOf = (appearance: string, variant: string): FullFrame | null => {
    const planned = result.frames[`${appearance}/${variant}`];
    if (planned) return planned;
    const v = entry.appearances[appearance]?.variants[variant];
    return v?.frame ? shownFrame(v.frame) : null;
  };
  const measured = (appearance: string, variant: string): { image: string; size: Size; mark: HeadMark } | null => {
    const image = headImage(entry, appearance, variant);
    const size = image ? sizes[image] : undefined;
    const mark = image ? marks[image] : undefined;
    return image && size && mark ? { image, size, mark } : null;
  };
  const fit = (appearance: string, variant: string, parentAt: [string, string]): void => {
    const key = `${appearance}/${variant}`;
    const next = measured(appearance, variant);
    const parent = measured(...parentAt);
    const parentFrame = frameOf(...parentAt);
    if (!next) return void result.skipped.push({ key, reason: "no-mark" });
    if (!parent || !parentFrame) return void result.skipped.push({ key, reason: "no-reference", reference: parentAt.join("/") });
    const own = entry.appearances[appearance]?.variants[variant]?.frame;
    let frame: FullFrame | null;
    if (next.image === parent.image) {
      // 基準と同一画像の場合は基準の表示枠をそのままコピーする（差分固有の立ち位置のみ新サイズで顎位置を維持する）
      frame = structuredClone(parentFrame);
      Object.assign(frame.positions, ownPositions({ ...next, frame: own }, framePositionNames(parentFrame), frame));
    } else frame = fitFrameToHead({ frame: parentFrame, size: parent.size, mark: parent.mark }, { ...next, frame: own });
    if (!frame) return void result.skipped.push({ key, reason: "mismatch" });
    // 適用しても現在の表示枠と変わらない場合は結果に含めない（更新件数に計上せず cast.json の不要な書き換えも防ぐ）
    if (own && sameFrame(shownFrame(own), mergedFrame(own, frame))) return;
    result.frames[key] = frame;
  };
  for (const [appearance, a] of Object.entries(entry.appearances)) {
    const ref = referenceVariantKey(a);
    if (!ref) continue;
    if (globalKey && appearance !== defaultSet) fit(appearance, ref, [defaultSet, globalKey]);
  }
  for (const [appearance, a] of Object.entries(entry.appearances)) {
    const ref = referenceVariantKey(a);
    if (!ref) continue;
    for (const variant of Object.keys(a.variants)) if (variant !== ref) fit(appearance, variant, [appearance, ref]);
  }
  return result;
}

/** 現在の差分枠に算出後の枠をマージした結果を返す（applyHeadFrames の書き込み形式。算出枠にない固有立ち位置は維持し、flipAxis は算出枠の値で上書きする）。 */
function mergedFrame(own: CastFrame | undefined, frame: FullFrame): FullFrame {
  return { width: frame.width, height: frame.height, positions: { ...shownFrame(own ?? {}).positions, ...frame.positions }, ...(frame.flipAxis !== undefined ? { flipAxis: frame.flipAxis } : {}) };
}

/**
 * planHeadAlign で算出した表示枠をキャラクター定義（entry）の各差分へ反映する（算出枠に含まれない固有立ち位置は維持する）。
 * flipAxis は算出枠の値に更新し、算出枠で undefined の場合は削除して中央反転に戻す。
 * Undo 用に書き換え前の枠マップ（`"立ち絵セット/差分"` → 旧 CastFrame または undefined）を返す。
 */
export function applyHeadFrames(entry: CastEntry, frames: Readonly<Record<string, FullFrame>>): Record<string, CastFrame | undefined> {
  const before: Record<string, CastFrame | undefined> = {};
  for (const [key, frame] of Object.entries(frames)) {
    const at = key.indexOf("/");
    const v = entry.appearances[key.slice(0, at)]?.variants[key.slice(at + 1)];
    if (!v) continue;
    before[key] = v.frame ? structuredClone(v.frame) : undefined;
    const { flipAxis: _, ...rest } = v.frame ?? {};
    v.frame = { ...rest, width: frame.width, height: frame.height, positions: { ...v.frame?.positions, ...structuredClone(frame.positions) }, ...(frame.flipAxis !== undefined ? { flipAxis: frame.flipAxis } : {}) };
  }
  return before;
}

/** 頭部位置合わせの基準となる差分キー（既定の立ち絵セット内の normal → default → 先頭差分の優先順）を `"立ち絵セット/差分"` 形式で返す。該当なしは null。 */
export function headReference(entry: CastEntry): string | null {
  const set = appearanceKey(entry);
  const key = referenceVariantKey(entry.appearances[set]);
  return key ? `${set}/${key}` : null;
}

/** 指定キャラクター（entry）内で頭部位置合わせの対象となる全画像パスを重複なく返す。 */
export function headImages(entry: CastEntry): string[] {
  const out = new Set<string>();
  for (const [appearance, a] of Object.entries(entry.appearances)) for (const variant of Object.keys(a.variants)) {
    const image = headImage(entry, appearance, variant);
    if (image) out.add(image);
  }
  return [...out];
}
