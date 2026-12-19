import { createRequire } from "node:module";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { setUiLanguage, TEXT } from "../src/system/strings.ts";
import { planKey, runUpdate, updateErrorMessage, type DesktopUpdate, type UpdateErrorCode, type UpdatePlan } from "../src/system/update.ts";

const desktopUpdate = createRequire(import.meta.url)(resolve(import.meta.dirname, "../../desktop/update.cjs")) as {
  classifyUpdateError(e: unknown): UpdateErrorCode;
};

/** デスクトップ版アップデート API（DesktopUpdate）のモック（戻り値の設定と呼び出し履歴の記録を行う）。 */
function fake(plan: UpdatePlan | null, o: { checkOk?: boolean; applyOk?: boolean; applyCode?: UpdateErrorCode; applyError?: string } = {}) {
  const calls: string[] = [];
  const update: DesktopUpdate = {
    startup: true,
    check: async (fresh) => {
      calls.push(`check:${!!fresh}`);
      return o.checkOk === false ? { ok: false, code: "network", error: "offline" } : { ok: true, plan };
    },
    apply: async (what) => {
      calls.push(`apply:${what}`);
      return o.applyOk === false
        ? { ok: false, ...(o.applyCode ? { code: o.applyCode } : {}), error: o.applyError ?? "sha256 mismatch: raw technical detail" }
        : { ok: true, action: what === "packs" ? "packs" : "installer" };
    },
    relaunch: () => calls.push("relaunch"),
  };
  return { update, calls };
}

function ui(answers: boolean[], declined: string | null = null, language = "ja") {
  const asked: string[] = [];
  const toasts: string[] = [];
  let saved = declined;
  return {
    asked,
    toasts,
    saved: () => saved,
    ui: {
      ask: async (message: string) => {
        asked.push(message);
        return answers.shift() ?? false;
      },
      toast: (message: string) => toasts.push(message),
      language,
      declined: { get: () => saved, set: (key: string) => void (saved = key) },
    },
  };
}

const packsPlan: UpdatePlan = { app: null, packs: [{ id: "patch1", version: "1.0.1", title: "修正 1", notes: { ja: "誤字を直しました", en: "Typo fixes" }, size: 2 * 1024 * 1024 }] };

describe("アップデートの確認（遊ぶ人に尋ねる）", () => {
  afterEach(() => setUiLanguage("ja"));

  it("パックがあれば説明と大きさを出して尋ね、入れたら再起動を尋ねる", async () => {
    const f = fake(packsPlan);
    const u = ui([true, true]);
    expect(await runUpdate(f.update, u.ui, false)).toBe(true);
    expect(u.asked[0]).toContain("修正 1 1.0.1、2.0 MB");
    expect(u.asked[0]).toContain("誤字を直しました");
    expect(u.asked[1]).toBe(TEXT.update.restart);
    expect(f.calls).toEqual(["check:false", "apply:packs", "relaunch"]);
  });

  it("英語表示では区切り文字に半角カンマを使う", async () => {
    setUiLanguage("en");
    const multi: UpdatePlan = {
      app: null,
      packs: [
        { id: "p1", version: "1.0.1", title: "Patch 1", size: 1024 * 1024 },
        { id: "p2", version: "1.0.2", title: "Patch 2", size: 1024 * 1024 },
      ],
    };
    const f = fake(multi);
    const u = ui([false], null, "en");
    await runUpdate(f.update, u.ui, true);
    expect(u.asked[0]).toContain("Patch 1 1.0.1, Patch 2 1.0.2, 2.0 MB");
    expect(u.asked[0]).not.toContain("、");
  });

  it("起動したときに断った更新は二度尋ねない。メニューから確かめたときは尋ねる", async () => {
    const f = fake(packsPlan);
    const u = ui([false]);
    await runUpdate(f.update, u.ui, false);
    expect(u.saved()).toBe(planKey(packsPlan));
    expect(await runUpdate(f.update, u.ui, false)).toBe(false);
    expect(u.asked).toHaveLength(1);
    await runUpdate(f.update, u.ui, true);
    expect(u.asked).toHaveLength(2);
  });

  it("本体の更新を先に尋ね、断ったら今の本体に合うパックを尋ねる", async () => {
    const plan: UpdatePlan = { app: { version: "2.0.0", page: "https://example.com" }, packs: packsPlan.packs };
    const f = fake(plan);
    const u = ui([false, false]);
    await runUpdate(f.update, u.ui, true);
    expect(u.asked[0]).toContain("2.0.0");
    expect(u.asked[1]).toContain("修正 1");
    const g = fake(plan);
    const v = ui([true]);
    await runUpdate(g.update, v.ui, true);
    expect(g.calls).toEqual(["check:true", "apply:app"]);
    expect(v.toasts).toContain(TEXT.update.installer);
  });

  it("メニューから確かめたときは、最新であることと確かめられなかったことを知らせる", async () => {
    const latest = ui([]);
    await runUpdate(fake(null).update, latest.ui, true);
    expect(latest.toasts).toEqual([TEXT.update.latest]);
    const offline = ui([]);
    await runUpdate(fake(null, { checkOk: false }).update, offline.ui, true);
    expect(offline.toasts).toEqual([TEXT.update.checkFailed]);
    // 起動時の自動チェック失敗時はエラートーストを表示しない
    const quiet = ui([]);
    await runUpdate(fake(null, { checkOk: false }).update, quiet.ui, false);
    expect(quiet.toasts).toEqual([]);
  });

  it("取り寄せに失敗したら生エラーは出さず、エラー種別に応じた文言を知らせて再起動は尋ねない", async () => {
    const f = fake(packsPlan, { applyOk: false, applyCode: "corrupted", applyError: "sha256 mismatch" });
    const u = ui([true]);
    expect(await runUpdate(f.update, u.ui, true)).toBe(false);
    expect(u.toasts.at(-1)).toBe(updateErrorMessage("corrupted", "ja"));
    expect(u.toasts.at(-1)).not.toContain("sha256");
    expect(f.calls).not.toContain("relaunch");

    // エラーコード未指定時も内部エラー文字列は露出させず汎用エラー文言を表示する
    const fallback = ui([true]);
    await runUpdate(fake(packsPlan, { applyOk: false, applyError: "codesign stderr /Users/secret" }).update, fallback.ui, true);
    expect(fallback.toasts.at(-1)).toBe(TEXT.update.failed);
    expect(fallback.toasts.at(-1)).not.toContain("codesign");

    // 英語 UI 設定時は英語のエラー文言を表示する
    setUiLanguage("en");
    const en = ui([true], null, "en");
    await runUpdate(fake(packsPlan, { applyOk: false, applyCode: "network" }).update, en.ui, true);
    expect(en.toasts.at(-1)).toBe(updateErrorMessage("network", "en"));
  });

  it("デスクトップ版のアップデート失敗理由をプレイヤー向け種別に分類する", () => {
    expect(desktopUpdate.classifyUpdateError(Object.assign(new Error("sha256 mismatch"), { updateCode: "corrupted" }))).toBe("corrupted");
    expect(desktopUpdate.classifyUpdateError(Object.assign(new Error("codesign failed"), { updateCode: "verify" }))).toBe("verify");
    expect(desktopUpdate.classifyUpdateError(Object.assign(new Error("disk full"), { code: "ENOSPC" }))).toBe("disk");
    expect(desktopUpdate.classifyUpdateError(Object.assign(new Error("dns"), { code: "ENOTFOUND" }))).toBe("network");
    expect(desktopUpdate.classifyUpdateError(new Error("net::ERR_INTERNET_DISCONNECTED"))).toBe("network");
    expect(desktopUpdate.classifyUpdateError(new Error("zip の中身が壊れています（CRC）"))).toBe("corrupted");
    expect(desktopUpdate.classifyUpdateError(new Error("新しいアプリの署名を確かめられません"))).toBe("verify");
    expect(desktopUpdate.classifyUpdateError(new Error("other"))).toBe("unknown");
  });
});
