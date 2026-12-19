import { describe, expect, it } from "vitest";
import { S } from "../src/client/strings.ts";
import { S_EN } from "../src/client/strings-en.ts";

/** ネストされた辞書オブジェクトのドット区切りキー一覧を返す（関数と文字列を葉ノードとして扱う）。 */
function keys(o: unknown, prefix = ""): string[] {
  if (!o || typeof o !== "object") return [prefix];
  return Object.entries(o).flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k));
}

describe("制作画面の英語の文言", () => {
  it("日本語の文言と同じ項目がそろっている（表の項目も）", () => {
    expect(keys(S_EN).sort()).toEqual(keys(S).sort());
  });

  it("関数の文言は同じ数の引数を取り、文字を返す", () => {
    const pairs: [unknown, unknown, string][] = [];
    const walk = (a: unknown, b: unknown, path: string) => {
      if (typeof a === "function") pairs.push([a, b, path]);
      else if (a && typeof a === "object") for (const k of Object.keys(a)) walk((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`);
    };
    walk(S, S_EN, "S");
    for (const [ja, en, path] of pairs) {
      expect(typeof en, path).toBe("function");
      expect((en as (...a: unknown[]) => unknown).length, path).toBe((ja as (...a: unknown[]) => unknown).length);
      expect(typeof (en as (...a: unknown[]) => unknown)(...Array.from({ length: (ja as () => unknown).length }, () => 1)), path).toBe("string");
    }
  });

  it("英語の文言に日本語が混ざっていない（例として残す書き方を除く）", () => {
    // 全体検索の「あア」（かな同一視トグル）など、UI アイコンや記法例として意図的に日本語文字を残すキーは許容する
    const allowed = /^(日本語|あア|.*「…」.*|.*「」.*|Ruby \{r 漢字\|かんじ\}|Name\(\)|.*【Name】.*)$/;
    const leaks = keys(S_EN)
      .map((k) => [k, k.split(".").reduce<unknown>((o, p) => (o as Record<string, unknown>)[p], S_EN)] as const)
      .filter(([, v]) => typeof v === "string" && /[ぁ-んァ-ヶ一-龠]/.test(v) && !allowed.test(v));
    expect(leaks).toEqual([]);
  });
});

describe("確認の欄", () => {
  it("ブラウザ標準の confirm() を使わず、制作画面のダイアログ（askConfirm）で尋ねる", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const roots = [join(import.meta.dirname, "../src/client"), join(import.meta.dirname, "../../studio-mobile/src/app")];
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.tsx?$/.test(e.name) && !e.name.startsWith("strings")) {
          readFileSync(p, "utf8").split("\n").forEach((line, i) => {
            if (/(^|[^.\w])confirm\(/.test(line.replace(/\/\/.*$/, "").replace(/^\s*\*.*$/, ""))) found.push(`${p}:${i + 1}`);
          });
        }
      }
    };
    roots.forEach(walk);
    expect(found).toEqual([]);
  });
});

describe("キーボードショートカットの一覧", () => {
  it("表のどのキーにも説明があり、Windows・Linux では Ctrl+ の書き方にする", async () => {
    const { SHORTCUTS, keyLabel } = await import("../src/client/shortcuts.tsx");
    expect(SHORTCUTS.filter((s) => !S.shortcuts.items[s.id] || !(S_EN.shortcuts.items as Record<string, string>)[s.id]).map((s) => s.id)).toEqual([]);
    expect(new Set(SHORTCUTS.map((s) => s.id)).size).toBe(SHORTCUTS.length);
    expect(keyLabel("⌘⇧F", false)).toBe("Ctrl+Shift+F");
    expect(keyLabel("⇧⌘K", false)).toBe("Ctrl+Shift+K");
    expect(keyLabel("⌘⌥P", false)).toBe("Ctrl+Alt+P");
    expect(keyLabel("?", false)).toBe("?");
    expect(keyLabel("⌘S", true)).toBe("⌘S");
  });
});

describe("コマンドの要約の頭（パーツの名前）", () => {
  it("日本語は最初の句点か括弧まで、英語で書いた要約は最初の文か括弧まで", async () => {
    const { specSummaryHead } = await import("../src/client/strings.ts");
    expect(specSummaryHead({ summary: "スタンプを押す。位置は at で決める" })).toBe("スタンプを押す");
    expect(specSummaryHead({ summary: "Stamp an image. Set the place with at" })).toBe("Stamp an image");
    expect(specSummaryHead({ summary: "Stamp an image (centered by default)" })).toBe("Stamp an image");
    expect(specSummaryHead({ summary: "Stamp an image." })).toBe("Stamp an image");
  });
});

describe("頭の大きさを揃えるの説明（2026-11-19 の r1）", () => {
  it("合わせた差分に書くもの（大きさ、位置、反転するときの軸）をすべて挙げ、「だけ」と言わない", () => {
    const ja = S.cast.head.applyHint("default/normal");
    const en = S_EN.cast.head.applyHint("default/normal");
    for (const word of ["大きさ", "位置", "反転", "軸"]) expect(ja).toContain(word);
    for (const word of ["size", "position", "flip"]) expect(en).toContain(word);
    expect(ja).not.toContain("だけ");
    expect(en).not.toMatch(/\bonly\b/);
  });
});
