/**
 * ビルドに必要なディスク空き容量の見積もり（lim build 実行前の事前チェック用）。
 * アセットのコピー容量に加え、デスクトップ版の Electron バイナリ、アセットを格納する assets.asar（デフォルト有効）、
 * 暗号化アセットの一時出力、配布用アーカイブ（zip / dmg / tar.gz / インストーラー）のサイズも計上する。
 * 同一ボリューム上の通常アセットコピーは CoW クローン（clone.ts）により容量をほぼ消費しないが、asar 化・暗号化・アーカイブ生成は実データを書き出すため常に見積もりに含める。
 */

const MB = 1024 * 1024;

/**
 * Electron ランタイム本体の概算サイズ（ビルド済みアプリからアセットを除いたサイズ。Electron 45 でロケールファイルをプロジェクト言語と英語のみに絞った実測値に余裕を持たせた値。
 * 実測目安は Windows x64 が約 312 MiB、macOS arm64 が約 245 MiB）。
 */
export const ELECTRON_BYTES = { mac: 260 * MB, windows: 330 * MB, linux: 300 * MB } as const;
/** エンジン本体、シナリオ、プロジェクトデータ（アセット以外）の概算容量マージン。 */
export const ENGINE_BYTES = 16 * MB;
/** モバイル版ビルドツール（Gradle / Xcode）が作業ディレクトリに出力する中間ファイル用の容量マージン。 */
const MOBILE_WORK_BYTES = 512 * MB;
/** 配布形式（zip / dmg / tar.gz / インストーラー）へ圧縮した際の Electron 本体のサイズ比率（Windows zip 実測で約 0.46。アセット類は圧縮率が低いため等倍で計算する）。 */
const ARCHIVE_RATIO = 0.5;

export interface BuildSpaceInput {
  targets: readonly string[];
  /** ビルドに含めるアセットの合計サイズ（バイト）。 */
  assets: number;
  /** 出力先ボリュームへのアセット配置が実データコピーになるか（CoW クローン不可の場合 true）。 */
  copyToOut: boolean;
  /** 作業用一時ディレクトリへのアセット配置が実データコピーになるか。 */
  copyToWork: boolean;
  /** 作業ディレクトリと出力先が同一ボリューム上にあるか（true の場合、ビルド後のアプリは rename のみで移動できる）。 */
  sameDisk: boolean;
  /** デスクトップ版のアセットを assets.asar にまとめるか（build.asar、デフォルト true）。 */
  asar: boolean;
  /** デスクトップ版のアセットを暗号化するか（build.encrypt）。 */
  encrypt: boolean;
  /** ブラウザ版のアセットを暗号化するか（build.browser.encrypt）。 */
  browserEncrypt: boolean;
  browserZip: boolean;
  /** Windows 版の zip または Linux 版の tar.gz を生成するか。 */
  zip: boolean;
  macZip: boolean;
  macDmg: boolean;
  /** Windows インストーラーを生成するか。 */
  installer: boolean;
  /** macOS 版を Universal バイナリ（Intel + Apple Silicon）でビルドするか。 */
  macUniversal: boolean;
}

/** 必要容量の見積もり結果。out は出力先ボリュームに残る最終サイズ、work は作業ディレクトリで一時的に消費する最大サイズ（同一ボリュームなら合算して空き容量と比較する）。 */
export interface BuildSpaceEstimate {
  out: number;
  work: number;
}

export function estimateBuildSpace(i: BuildSpaceInput): BuildSpaceEstimate {
  let out = 0;
  let work = 0;
  /** デスクトップ版各ターゲットのうち、作業ディレクトリでの一時使用量のピーク値（アプリをビルドして出力先へ移動するまでの最大値）。 */
  let peak = 0;
  const desktop = i.targets.filter((t) => t === "mac" || t === "windows" || t === "linux");
  const packed = i.asar || i.encrypt;
  if (desktop.length > 0) {
    // asar 化・暗号化の入力用にステージングしたアセット群と、暗号化済みアセットのコピー。これらは全ターゲットのビルド完了まで作業ディレクトリに残る
    if (packed && i.copyToWork) work += i.assets;
    if (i.encrypt) work += i.assets;
  }
  for (const t of i.targets) {
    if (t === "browser") {
      const assets = i.browserEncrypt || i.copyToOut ? i.assets : 0;
      out += ENGINE_BYTES + assets + (i.browserZip ? ENGINE_BYTES + i.assets : 0);
      continue;
    }
    if (t === "android" || t === "ios") {
      out += ENGINE_BYTES + i.assets;
      work += ENGINE_BYTES + i.assets + MOBILE_WORK_BYTES;
      continue;
    }
    const electron = t === "mac" ? ELECTRON_BYTES.mac * (i.macUniversal ? 2 : 1) : t === "windows" ? ELECTRON_BYTES.windows : ELECTRON_BYTES.linux;
    // アプリ内のアセット容量: asar 化または暗号化時は実データを書き出す。それ以外は作業ディレクトリへコピー（CoW クローン可能かつ同一ボリュームなら追加消費 0）して出力先へ移動する
    const inApp = packed ? i.assets : i.sameDisk ? (i.copyToWork ? i.assets : 0) : i.assets;
    const app = ENGINE_BYTES + electron + inApp;
    const archive = ENGINE_BYTES + electron * ARCHIVE_RATIO + i.assets;
    const archives = (t === "mac" ? (i.macZip ? 1 : 0) + (i.macDmg ? 1 : 0) : t === "windows" ? (i.zip ? 1 : 0) + (i.installer ? 1 : 0) : i.zip ? 1 : 0) * archive;
    out += app + archives;
    // 作業ディレクトリのピーク加算分: ビルド中のアプリ本体（別ボリュームへ出力する場合はコピー完了まで残る）および macOS の dmg 作成用一時コピー
    peak = Math.max(peak, (i.sameDisk ? 0 : app) + (t === "mac" && i.macDmg ? app : 0));
  }
  return { out: Math.round(out), work: Math.round(work + peak) };
}
