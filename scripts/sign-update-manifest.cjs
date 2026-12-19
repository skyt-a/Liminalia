/**
 * 自動更新マニフェスト（update.json）に Ed25519 署名を付与するスクリプト。
 * サプライチェーン攻撃による秘密鍵漏洩を防ぐため、リリース CI 上でサードパーティ依存（node_modules）を一切読み込まずに実行する。
 *
 *   node scripts/sign-update-manifest.cjs <update.json>
 *
 * 環境変数:
 *   LIMINALIA_STUDIO_UPDATE_SIGN_KEY_PEM   署名用の Ed25519 秘密鍵（`lim update-key` で生成した PEM の内容）
 *   LIMINALIA_STUDIO_UPDATE_PUBLIC_KEY     対になる公開鍵（署名検証用。デスクトップアプリ本体に埋め込まれる値）
 * 署名処理には Node.js 標準モジュールのみで実装された packages/desktop/update.cjs を使用する。
 */
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const update = require(join(__dirname, "../packages/desktop/update.cjs"));

const file = process.argv[2];
const pem = process.env.LIMINALIA_STUDIO_UPDATE_SIGN_KEY_PEM ?? "";
const publicKey = (process.env.LIMINALIA_STUDIO_UPDATE_PUBLIC_KEY ?? "").trim();
if (!file) {
  console.error("署名する update.json を渡してください");
  process.exit(2);
}
if (pem.trim() === "" || publicKey === "") {
  console.error("秘密鍵（LIMINALIA_STUDIO_UPDATE_SIGN_KEY_PEM）と公開鍵（LIMINALIA_STUDIO_UPDATE_PUBLIC_KEY）の両方が要ります");
  process.exit(1);
}
const signed = update.signManifest(JSON.parse(readFileSync(file, "utf8")), pem);
if (!update.verifyManifestSignature(signed, [publicKey]).ok) {
  console.error(`秘密鍵（公開鍵 ${update.publicKeyOf(pem)}）が、LIMINALIA_STUDIO_UPDATE_PUBLIC_KEY と組になっていません`);
  process.exit(1);
}
writeFileSync(file, `${JSON.stringify(signed, null, 2)}\n`);
console.log("署名: Ed25519");
