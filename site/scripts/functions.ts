/** シナリオの式で使用できる組み込み関数一覧（@liminalia/lang の FUNCTION_ARITY / FUNCTION_USAGE / FUNCTION_DOCS とその英語版）を JSON として出力する（scripts/prepare.mjs から呼ばれる）。 */
import { writeFileSync } from "node:fs";
import { FUNCTION_ARITY, FUNCTION_DOCS, FUNCTION_DOCS_EN, FUNCTION_USAGE, FUNCTION_USAGE_EN } from "@liminalia/lang";

const out = process.argv[2]!;
const list = Object.keys(FUNCTION_ARITY).map((name) => ({
  name,
  usage: FUNCTION_USAGE[name] ?? [`${name}()`],
  doc: FUNCTION_DOCS[name] ?? "",
  usageEn: FUNCTION_USAGE_EN[name] ?? FUNCTION_USAGE[name] ?? [`${name}()`],
  docEn: FUNCTION_DOCS_EN[name] ?? "",
}));
writeFileSync(out, `${JSON.stringify(list, null, 2)}\n`);
