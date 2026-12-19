import { parentPort, workerData } from "node:worker_threads";
import update from "../../../desktop/update.cjs";

/** Windows 版の更新アーカイブ（zip）を展開する Worker スレッドエントリ（dist/update-extract.cjs）。ファイル数が多いためメインプロセスのイベントループをブロックしないよう分離している。 */
const { zip, dir } = workerData as { zip: string; dir: string };
parentPort?.postMessage(update.extractZip(zip, dir));
