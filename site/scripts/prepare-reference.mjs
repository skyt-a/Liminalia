import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

// サイトビルドと Vitest の双方から共通のコマンド仕様 JSON を生成する（プロジェクトのビルド成果物や site 側の node_modules に依存しない）
export default function prepareReference() {
  const root = resolve(import.meta.dirname, "../..");
  const data = join(root, "site/src/data");
  const opts = { cwd: root, stdio: "inherit", env: { ...process.env, LIMINALIA_LANG: "ja" } };
  mkdirSync(data, { recursive: true });
  execFileSync(process.execPath, ["packages/cli/bin/lim.mjs", "reference", "--json", "--out", join(data, "reference.json")], opts);
  execFileSync(process.execPath, ["--import", "tsx", "site/scripts/functions.ts", join(data, "functions.json")], opts);
}
