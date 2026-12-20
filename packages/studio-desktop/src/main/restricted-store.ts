import { app } from "electron";
import { matchesReview, reviewCode, validDigest, type CodeReview } from "../shared/code-review.ts";
import { approvalState, decideRestricted, downloadMark, parseRestrictedRecord, rememberAllowed, rememberRestricted, serializeRestrictedRecord, type RestrictedRecord } from "../shared/restricted-open.ts";
import { log } from "./log.ts";
import { paths } from "./paths.ts";
import { readJsonFile, writeTextFile } from "./store.ts";

// 記録に失敗しても、同じ起動中の開き直しや並行した照合で過去の許可を復活させない。
const unsavedRestrictions = new Set<string>();

/** 制限モード対象と実行を許可した版を restricted.json に保存する。 */
function read(): RestrictedRecord {
  let record = parseRestrictedRecord(readJsonFile(paths.restrictedFile));
  for (const root of unsavedRestrictions) record = rememberRestricted(record, root);
  return record;
}

function save(record: RestrictedRecord): boolean {
  try {
    writeTextFile(paths.restrictedFile, serializeRestrictedRecord(record));
    // 全ての保存は read() で上書きした状態をもとに行う。明示的な再許可もここで確定する。
    unsavedRestrictions.clear();
    return true;
  } catch (e) {
    log("アプリ", `制限付きで開く作品の記録を保存できませんでした: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

export function approvedRevision(root: string): string | null {
  const value = approvalState(read(), root);
  return validDigest(value) ? value : null;
}

/** 別ウィンドウでの許可・取り消しを古い読み取り結果で上書きしない。変更が続くなら制限モードにする。 */
export async function restrictedOnOpen(root: string): Promise<boolean> {
  for (let round = 0; round < 2; round++) {
    const before = read();
    const r = await decideRestricted(before, root, () => downloadMark(root),
      (digest) => matchesReview(root, app.getVersion(), digest), async () => {
        const review = await reviewCode(root, app.getVersion(), { codeFreeOnly: true });
        return review && !review.custom ? review.digest : undefined;
      });
    const latest = read();
    if (approvalState(latest, root) !== approvalState(before, root)) continue;
    if (r.record !== before) {
      const digest = approvalState(r.record, root);
      if (validDigest(digest)) return !save(rememberAllowed(latest, root, digest));
      save(rememberRestricted(latest, root));
    }
    if (r.mark === "marked") log("アプリ", `ダウンロードした印があるので、制限付きで開きます: ${root}`);
    if (r.mark === "unknown") log("アプリ", `ダウンロードした印を確かめられないので、制限付きで開きます: ${root}`);
    return r.restricted;
  }
  return true;
}

/** 古いワーカーの報告で、新たに許可した版を取り消さない。 */
export function forgetRevision(root: string, expected: string): void {
  const record = read();
  if (approvalState(record, root) === expected) save(rememberRestricted(record, root));
}

/** 指定プロジェクトを次回以降も制限モードで開くよう記録する（メニュー「制限付きで開く…」用）。 */
export function rememberRestrictedRoot(root: string): boolean {
  unsavedRestrictions.add(root);
  return save(read());
}

/** ネイティブ確認または自前のひな形を作成した直後の版だけを保存する。 */
export function rememberAllowedRoot(root: string, review: CodeReview): boolean {
  return validDigest(review.digest) && save(rememberAllowed(read(), root, review.digest));
}

export async function rememberTemplateRoot(root: string): Promise<void> {
  const review = await reviewCode(root, app.getVersion(), { codeFreeOnly: true });
  if (review && !review.custom) rememberAllowedRoot(root, review);
}
