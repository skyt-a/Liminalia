import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collectTranslatable, CORE_COMMANDS, createRegistry, parse, projectTextKey, SCRIPT_FORMAT, translationKey, voiceLines, type Diagnostic } from "@liminalia/lang";
import { runCheck } from "../src/commands/check.ts";
import { planMigration, runMigrate } from "../src/commands/migrate.ts";
import { BEHAVIOR_CHANGES } from "../src/behavior-changes.ts";

const TEMPLATE = resolve(import.meta.dirname, "../../../templates/default");
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "liminalia-migrate-"));
  cpSync(TEMPLATE, dir, { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function quiet<T>(run: () => Promise<T>): Promise<{ value: T; lines: string[] }> {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    const value = await run();
    return { value, lines: log.mock.calls.map((c) => String(c[0])) };
  } finally {
    log.mockRestore();
  }
}

const start = () => join(dir, "scenario", "start.lim");
const config = () => JSON.parse(readFileSync(join(dir, "liminalia.json"), "utf8")) as Record<string, unknown>;

describe("lim migrate", () => {
  it("前の版の命令の名前を今の名前にし、format を今の版にする。--check は書き換えずに失敗にする", async () => {
    writeFileSync(start(), `${readFileSync(start(), "utf8")}\n# old\n@show アカリ normal\n@scene night.webp\n`);
    const json = config();
    json.commandDefaults = { scene: { fade: "900ms" } };
    writeFileSync(join(dir, "liminalia.json"), JSON.stringify(json, null, 2));
    // lim check では renamed-command エラーになる
    const before = await quiet(() => runCheck(dir, true, "ja"));
    const found = JSON.parse(before.lines.join("\n")) as { diagnostics: { code: string }[] };
    expect(found.diagnostics.filter((d) => d.code === "renamed-command")).toHaveLength(2);

    const plan = (await planMigration(dir)).report;
    expect(plan.files[0]!.changes.map((c) => `${c.from}→${c.to}`)).toEqual(["show→chara", "scene→scene-change"]);
    expect(plan.commandDefaults).toEqual([
      { from: "scene", to: "scene-change" },
      { from: "scene-change.fade", to: "scene-change.time" },
    ]);
    const checked = await quiet(() => runMigrate(dir, { check: true, json: false }));
    expect(checked.value).toBe(false);
    expect(readFileSync(start(), "utf8")).toContain("@show アカリ normal");

    const done = await quiet(() => runMigrate(dir, { check: false, json: false }));
    expect(done.value).toBe(true);
    expect(readFileSync(start(), "utf8")).toContain("@chara アカリ normal\n@scene-change night.webp");
    expect(config()).toMatchObject({ format: SCRIPT_FORMAT, commandDefaults: { "scene-change": { time: "900ms" } } });
    expect((await quiet(() => runMigrate(dir, { check: true, json: false }))).value).toBe(true);
  });

  it("同じ名前のマクロがあれば変えず、format だけを version の次の行に足す（ほかの書き方はそのまま）", async () => {
    writeFileSync(start(), `@define scene(image: string)\n@bg (image)\n@end\n${readFileSync(start(), "utf8")}\n# old\n@scene image=night.webp\n`);
    const raw = readFileSync(join(dir, "liminalia.json"), "utf8");
    await quiet(() => runMigrate(dir, { check: false, json: false }));
    expect(readFileSync(start(), "utf8")).toContain("@scene image=night.webp");
    const after = readFileSync(join(dir, "liminalia.json"), "utf8");
    expect(after).toBe(raw.replace(/("version": "[^"]*",\n)/, `$1  "format": ${SCRIPT_FORMAT},\n`));
  });

  it("0.1.17 までの整形の設定（format の中の indent と expressions）は fmt に移し、format を数にする。--check もそのあと通る", async () => {
    const raw = readFileSync(join(dir, "liminalia.json"), "utf8");
    writeFileSync(join(dir, "liminalia.json"), raw.replace(/("version": "[^"]*",\n)/, '$1  "format": { "indent": 2, "expressions": false },\n'));
    // lim check では bad-config になり、修正方法として lim migrate を案内する
    const before = await quiet(() => runCheck(dir, true, "ja"));
    const bad = (JSON.parse(before.lines.join("\n")) as { diagnostics: { code: string; hint?: string }[] }).diagnostics.find((d) => d.code === "bad-config");
    expect(bad?.hint).toBe("整形の設定は fmt に移します（lim migrate）");
    expect((await quiet(() => runMigrate(dir, { check: true, json: false }))).value).toBe(false);
    const done = await quiet(() => runMigrate(dir, { check: false, json: false }));
    expect(done.lines).toEqual(expect.arrayContaining(["liminalia.json  format.indent → fmt.indent", "liminalia.json  format.expressions → fmt.expressions", `liminalia.json  format: {"indent":2,"expressions":false} → ${SCRIPT_FORMAT}`]));
    const after = readFileSync(join(dir, "liminalia.json"), "utf8");
    // 移行後に "format" キーが重複しないことを確認する
    expect(after.match(/"format"/g)).toHaveLength(1);
    expect(config()).toMatchObject({ format: SCRIPT_FORMAT, fmt: { indent: 2, expressions: false } });
    expect(Object.keys(config()).indexOf("fmt")).toBeLessThan(Object.keys(config()).indexOf("build"));
    expect((await quiet(() => runMigrate(dir, { check: true, json: false }))).value).toBe(true);
    const checked = await quiet(() => runCheck(dir, true, "ja"));
    expect((JSON.parse(checked.lines.join("\n")) as { diagnostics: { code: string }[] }).diagnostics.filter((d) => d.code === "bad-config")).toEqual([]);
  });

  it("fmt がすでにあれば足りない鍵だけ移し、fmt の値を残す", async () => {
    const json = config();
    writeFileSync(join(dir, "liminalia.json"), JSON.stringify({ ...json, format: { indent: 4, expressions: false }, fmt: { indent: "tab" } }, null, 2));
    const plan = (await planMigration(dir)).report;
    expect(plan.fmt).toEqual({ moved: ["expressions"], dropped: ["indent"] });
    await quiet(() => runMigrate(dir, { check: false, json: false }));
    expect(config()).toMatchObject({ format: SCRIPT_FORMAT, fmt: { indent: "tab", expressions: false } });
  });

  it("lim check は format がエンジンより新しければ警告する", async () => {
    const json = config();
    json.format = SCRIPT_FORMAT + 1;
    writeFileSync(join(dir, "liminalia.json"), JSON.stringify(json, null, 2));
    const r = await quiet(() => runCheck(dir, true, "ja"));
    const found = JSON.parse(r.lines.join("\n")) as { diagnostics: { code: string; severity: string }[] };
    expect(found.diagnostics.filter((d) => d.code === "newer-format").map((d) => d.severity)).toEqual(["warning"]);
  });
});

describe("lim migrate の版 4（fade= を time= に）", () => {
  it("台本と commandDefaults を移し、行の中の命令を書き換えた本文の行の訳を今の鍵へ移す", async () => {
    writeFileSync(start(), `${readFileSync(start(), "utf8")}\n# fade4\n@bg night.webp fade=1s\nアカリ「{@chara-hide ソウ fade=300ms}行こう」\n地の文。\n`);
    const json = config();
    json.format = 3;
    json.languages = ["ja", "en"];
    json.commandDefaults = { chara: { fade: "400ms" } };
    writeFileSync(join(dir, "liminalia.json"), JSON.stringify(json, null, 2));
    mkdirSync(join(dir, "lang"), { recursive: true });
    const oldKey = translationKey("start", "line", "「{@chara-hide ソウ fade=300ms}行こう」");
    const plain = translationKey("start", "line", "地の文。");
    writeFileSync(
      join(dir, "lang", "en.json"),
      JSON.stringify({ language: "en", lines: { [oldKey]: { source: "「{@chara-hide ソウ fade=300ms}行こう」", text: "\"{@chara-hide ソウ fade=300ms}Let's go\"", speaker: "アカリ" }, [plain]: { source: "地の文。", text: "Narration." } } }, null, 2),
    );
    const done = await quiet(() => runMigrate(dir, { check: false, json: false }));
    expect(done.value).toBe(true);
    const text = readFileSync(start(), "utf8");
    expect(text).toContain("@bg night.webp time=1s\nアカリ「{@chara-hide ソウ time=300ms}行こう」");
    expect(config()).toMatchObject({ format: SCRIPT_FORMAT, commandDefaults: { chara: { time: "400ms" } } });
    const en = JSON.parse(readFileSync(join(dir, "lang", "en.json"), "utf8")) as { lines: Record<string, { source: string; text: string }> };
    const newKey = translationKey("start", "line", "「{@chara-hide ソウ time=300ms}行こう」");
    expect(en.lines[oldKey]).toBeUndefined();
    expect(en.lines[newKey]).toMatchObject({ source: "「{@chara-hide ソウ time=300ms}行こう」", text: "\"{@chara-hide ソウ time=300ms}Let's go\"" });
    expect(en.lines[plain]?.text).toBe("Narration.");
    expect(done.lines.join("\n")).toContain(`${oldKey} → ${newKey}`);
  });
});

describe("lim migrate の版 4 の取りこぼし（2026-11-19 の L3、L10、L11、L14、T19）", () => {
  const speakers = ["アカリ", "ソウ", "ラジオ"];
  const registry = createRegistry(CORE_COMMANDS);
  const version3 = (extra: Record<string, unknown> = {}) => writeFileSync(join(dir, "liminalia.json"), JSON.stringify({ ...config(), format: 3, ...extra }, null, 2));
  /** インラインの @chara-hide を含むセリフについて、翻訳キー・原文と voice-lock 用のキー・原文を取得する。 */
  const said = (path: string, name: string) => {
    const script = parse(readFileSync(path, "utf8"), name, { speakers });
    const item = collectTranslatable(script, registry).find((t) => t.kind === "line" && t.source.includes("{@chara-hide"))!;
    const voice = voiceLines(script).find((l) => l.source.includes("{@chara-hide"))!;
    return { key: item.key, source: item.source, voice: voice.key, said: voice.source };
  };
  async function diagnostics(): Promise<Diagnostic[]> {
    const r = await quiet(() => runCheck(dir, true));
    return (JSON.parse(r.lines.at(-1)!) as { diagnostics: Diagnostic[] }).diagnostics;
  }

  it("行の中の命令を書き換えた台詞のボイスの番号の固定を移し、要再収録の印を付けない（行 ID の有り無し）", async () => {
    const added = '\n# voiced\n@voice-auto アカリ pattern="akari/{n:3}.wav"\nアカリ「ふたつめ{@chara-hide アカリ fade=300ms}です」\nアカリ「みっつめ{@chara-hide アカリ fade=300ms}です」 #line:abc12345\n';
    writeFileSync(start(), `${readFileSync(start(), "utf8")}${added}`);
    version3();
    const before = voiceLines(parse(readFileSync(start(), "utf8"), "start", { speakers })).filter((l) => l.source.includes("fade="));
    expect(before).toHaveLength(2);
    const lock = { lines: Object.fromEntries(before.map((l, i) => [l.key, { speaker: l.speaker, n: i + 2, source: l.source }])) };
    writeFileSync(join(dir, "voice-lock.json"), JSON.stringify(lock, null, 2));
    const done = await quiet(() => runMigrate(dir, { check: false, json: false }));
    expect(done.lines.join("\n")).toContain("voice-lock.json  原文が変わった 2 行の鍵を移しました");
    const after = voiceLines(parse(readFileSync(start(), "utf8"), "start", { speakers })).filter((l) => l.source.includes("time=300ms"));
    const moved = JSON.parse(readFileSync(join(dir, "voice-lock.json"), "utf8")) as { lines: Record<string, { n: number; source: string; rerecord?: true }> };
    expect(after.map((l) => moved.lines[l.key])).toEqual([
      { speaker: "アカリ", n: 2, source: after[0]!.source },
      { speaker: "アカリ", n: 3, source: after[1]!.source },
    ]);
    expect((await diagnostics()).filter((d) => d.code === "voice-unlocked" || d.code === "voice-lock-outdated")).toEqual([]);
  });

  it("行 ID のある行の訳も、原文と訳の中の命令を time= にする（訳のあとで原文が変わった項目にしない）", async () => {
    writeFileSync(start(), `${readFileSync(start(), "utf8")}\n# lined\nアカリ「こんにちは{@chara-hide アカリ fade=1s}さようなら」 #line:abc1\n`);
    version3({ languages: ["ja", "en"] });
    const item = collectTranslatable(parse(readFileSync(start(), "utf8"), "start", { speakers }), registry).find((t) => t.source.includes("fade=1s"))!;
    mkdirSync(join(dir, "lang"), { recursive: true });
    writeFileSync(join(dir, "lang", "en.json"), JSON.stringify({ language: "en", lines: { [item.key]: { source: item.source, text: "\"Hello{@chara-hide アカリ fade=1s}bye\"" } } }, null, 2));
    await quiet(() => runMigrate(dir, { check: false, json: false }));
    const en = JSON.parse(readFileSync(join(dir, "lang", "en.json"), "utf8")) as { lines: Record<string, { source: string; text: string }> };
    expect(en.lines[item.key]).toEqual({ source: item.source.replace("fade=", "time="), text: "\"Hello{@chara-hide アカリ time=1s}bye\"" });
    expect((await diagnostics()).filter((d) => d.code === "outdated-translation")).toEqual([]);
  });

  it("commandDefaults に fade と time の両方があれば fade を外し、そのあとの検査に renamed-param が残らない", async () => {
    version3({ commandDefaults: { chara: { fade: "300ms", time: "500ms" } } });
    expect((await diagnostics()).find((d) => d.code === "renamed-param")?.message).toContain("使われていません");
    const done = await quiet(() => runMigrate(dir, { check: false, json: false }));
    expect(done.lines.join("\n")).toContain("commandDefaults.chara.fade: 外します（chara.time があり、使われていません）");
    expect(config()).toMatchObject({ commandDefaults: { chara: { time: "500ms" } } });
    expect((config().commandDefaults as { chara: Record<string, unknown> }).chara.fade).toBeUndefined();
    expect((await diagnostics()).filter((d) => d.code === "renamed-param")).toEqual([]);
    expect((await quiet(() => runMigrate(dir, { check: true, json: false }))).value).toBe(true);
  });

  it("組み込みと同じ名前のマクロは、そのマクロを呼べるファイル（自分と @use した先）でだけ残し、ほかのファイルの組み込みの命令は移す", async () => {
    writeFileSync(join(dir, "scenario", "m.lim"), "@define mask(fade: duration = 1s)\n@wait (fade)\n@end\n");
    writeFileSync(join(dir, "scenario", "t1.lim"), "# t1\n@mask fade=1s\n　一。\n");
    writeFileSync(join(dir, "scenario", "t2.lim"), "@use m\n# t2\n@mask fade=1s\n　二。\n");
    version3();
    await quiet(() => runMigrate(dir, { check: false, json: false }));
    expect(readFileSync(join(dir, "scenario", "t1.lim"), "utf8")).toContain("@mask time=1s");
    expect(readFileSync(join(dir, "scenario", "t2.lim"), "utf8")).toContain("@mask fade=1s");
    expect((await diagnostics()).filter((d) => d.code === "renamed-param")).toEqual([]);
  });

  it("パックの台本と取り込みの命令の型も移し、format が変わらなければ format の行を出さない", async () => {
    mkdirSync(join(dir, "packs", "extra", "scenario"), { recursive: true });
    writeFileSync(join(dir, "packs", "extra", "pack.json"), JSON.stringify({ id: "extra", title: "おまけ" }));
    writeFileSync(join(dir, "packs", "extra", "scenario", "bonus.lim"), "# bonus\n@bg hill_dusk.webp fade=1s\n　おまけ。\n");
    version3({ import: { ink: { commands: { flash: "@mask fade={1:s}" } }, yarn: { commands: { fade_out: "@stop-bgm fade={1:s}", keep: null } } } });
    const done = await quiet(() => runMigrate(dir, { check: false, json: false }));
    expect(readFileSync(join(dir, "packs", "extra", "scenario", "bonus.lim"), "utf8")).toContain("@bg hill_dusk.webp time=1s");
    expect(done.lines.join("\n")).toContain("packs/extra/scenario/bonus.lim:2");
    expect(config().import).toEqual({ ink: { commands: { flash: "@mask time={1:s}" } }, yarn: { commands: { fade_out: "@stop-bgm time={1:s}", keep: null } } });
    // 再実行すると移行対象は無くなる。現行フォーマットのまま別項目のみ移行する場合も format: 4 → 4 とは出力しない
    expect((await quiet(() => runMigrate(dir, { check: true, json: false }))).value).toBe(true);
    writeFileSync(join(dir, "liminalia.json"), JSON.stringify({ ...config(), commandDefaults: { chara: { fade: "1s" } } }, null, 2));
    const again = await quiet(() => runMigrate(dir, { check: true, json: false }));
    expect(again.lines.join("\n")).not.toContain("format: 4 → 4");
    expect(again.lines.join("\n")).toContain("commandDefaults.chara.fade → chara.time");
  });

  it("パックの台本の台詞も、訳（本体の lang と packs/<id>/lang）とボイスの番号の固定を移す。パックの訳には本体の台本の分も移す（2026-11-19 の X6）", async () => {
    const packDir = join(dir, "packs", "extra");
    mkdirSync(join(packDir, "scenario"), { recursive: true });
    mkdirSync(join(packDir, "lang"), { recursive: true });
    mkdirSync(join(dir, "lang"), { recursive: true });
    writeFileSync(join(packDir, "pack.json"), JSON.stringify({ id: "extra", title: "おまけ" }));
    const bonusPath = join(packDir, "scenario", "bonus.lim");
    writeFileSync(bonusPath, '# bonus\n@voice-auto アカリ pattern="akari/{n:3}.wav"\nアカリ「おまけ{@chara-hide アカリ fade=300ms}です」\n@title-screen ending="BAD END"\n');
    writeFileSync(start(), `${readFileSync(start(), "utf8")}\n# fade4\nアカリ「本体{@chara-hide アカリ fade=300ms}です」\n`);
    version3({ languages: ["ja", "en"] });
    const pack = said(bonusPath, "bonus");
    const main = said(start(), "start");
    const lines = { [pack.key]: { source: pack.source, text: "\"Bonus{@chara-hide アカリ fade=300ms}\"" }, [main.key]: { source: main.source, text: "\"Main{@chara-hide アカリ fade=300ms}\"" } };
    // パック内シナリオのエンディング文言の翻訳は、パック側の翻訳ファイルにのみ存在する
    const badKey = translationKey("bonus", "arg", "BAD END");
    // パック適用時はパック側の翻訳ファイルが本体側を丸ごと置き換えるため本体の翻訳も含む。パック側に翻訳ファイルが無ければ本体の翻訳がパックのシナリオにも使われる
    writeFileSync(join(dir, "lang", "en.json"), JSON.stringify({ language: "en", lines }, null, 2));
    writeFileSync(join(packDir, "lang", "en.json"), JSON.stringify({ language: "en", lines: { ...lines, [badKey]: { source: "BAD END", text: "Bad Ending", note: "@title-screen" } } }, null, 2));
    // ボイス番号の固定は本体の voice-lock.json のみで管理する（パック側は持たず、実行時はパックのセリフにも本体の定義を使う）
    writeFileSync(join(dir, "voice-lock.json"), JSON.stringify({ lines: { [pack.voice]: { speaker: "アカリ", n: 7, source: pack.said }, [main.voice]: { speaker: "アカリ", n: 8, source: main.said } } }, null, 2));
    const done = await quiet(() => runMigrate(dir, { check: false, json: false }));
    expect(done.value).toBe(true);
    const packNow = said(bonusPath, "bonus");
    const mainNow = said(start(), "start");
    expect(packNow.source).toContain("time=300ms");
    for (const file of [join(dir, "lang", "en.json"), join(packDir, "lang", "en.json")]) {
      const en = JSON.parse(readFileSync(file, "utf8")) as { lines: Record<string, { source: string; text: string }> };
      expect(Object.keys(en.lines).sort(), file).toEqual([packNow.key, mainNow.key].sort());
      expect(en.lines[badKey], file).toBeUndefined();
      expect(en.lines[packNow.key], file).toEqual({ source: packNow.source, text: "\"Bonus{@chara-hide アカリ time=300ms}\"" });
      expect(en.lines[mainNow.key], file).toEqual({ source: mainNow.source, text: "\"Main{@chara-hide アカリ time=300ms}\"" });
    }
    expect(done.lines.join("\n")).toContain(`packs/extra/lang/en.json  ${pack.key} → ${packNow.key}`);
    // エンディング文言の翻訳も本体のシナリオと同様に移行する（ending=bad に書き換え、翻訳はエンディング種別の ui キーへ移す）
    expect(readFileSync(bonusPath, "utf8")).toContain("@title-screen ending=bad");
    expect((JSON.parse(readFileSync(join(packDir, "lang", "en.json"), "utf8")) as { ui?: Record<string, string> }).ui).toEqual({ "ending.kinds.bad": "Bad Ending" });
    const lock = JSON.parse(readFileSync(join(dir, "voice-lock.json"), "utf8")) as { lines: Record<string, unknown> };
    expect(lock.lines).toEqual({ [packNow.voice]: { speaker: "アカリ", n: 7, source: packNow.said }, [mainNow.voice]: { speaker: "アカリ", n: 8, source: mainNow.said } });
    expect(done.lines.join("\n")).toContain("voice-lock.json  原文が変わった 2 行の鍵を移しました");
    // 再実行すると移行対象が無いことを確認する
    expect((await quiet(() => runMigrate(dir, { check: true, json: false }))).value).toBe(true);
  });

  /**
   * 本体とパックに同名のシナリオ side があり、同一のセリフを持つケース。
   * 片方のシナリオにのみ組み込みコマンドと同名のマクロ（@define chara-hide）がある場合、そのシナリオ内の {@chara-hide … fade=} は移行されない。
   * 未移行側が引き続き参照する翻訳キーと voice-lock のキーは残したまま、移行後用の新しいキーを追加する。
   */
  for (const unmoved of ["pack", "main"] as const) {
    it(`本体とパックの同じ名前の台本で${unmoved === "pack" ? "パック" : "本体"}の側だけが移らないとき、両方の台本の台詞が移したあとも訳とボイスを引ける`, async () => {
      const packDir = join(dir, "packs", "extra");
      mkdirSync(join(packDir, "scenario"), { recursive: true });
      mkdirSync(join(packDir, "lang"), { recursive: true });
      mkdirSync(join(dir, "lang"), { recursive: true });
      writeFileSync(join(packDir, "pack.json"), JSON.stringify({ id: "extra", title: "おまけ" }));
      const body = '# side\n@voice-auto アカリ pattern="akari/{n:3}.wav"\nアカリ「同じ{@chara-hide アカリ fade=300ms}台詞」\n';
      const macro = "@define chara-hide(who: string, fade: string)\n@wait 1ms\n@end\n";
      const mainPath = join(dir, "scenario", "side.lim");
      const packPath = join(packDir, "scenario", "side.lim");
      writeFileSync(mainPath, unmoved === "main" ? macro + body : body);
      writeFileSync(packPath, unmoved === "pack" ? macro + body : body);
      writeFileSync(start(), `${readFileSync(start(), "utf8")}\n# to-side\n@jump side\n`);
      version3({ languages: ["ja", "en"] });
      const before = said(mainPath, "side");
      // 移行前はシナリオ名と原文から生成される同一のキーになる
      expect(said(packPath, "side")).toEqual(before);
      const lines = { [before.key]: { source: before.source, text: "\"Same{@chara-hide アカリ fade=300ms}line\"" } };
      writeFileSync(join(dir, "lang", "en.json"), JSON.stringify({ language: "en", lines }, null, 2));
      writeFileSync(join(packDir, "lang", "en.json"), JSON.stringify({ language: "en", lines }, null, 2));
      writeFileSync(join(dir, "voice-lock.json"), JSON.stringify({ lines: { [before.voice]: { speaker: "アカリ", n: 7, source: before.said } } }, null, 2));

      const done = await quiet(() => runMigrate(dir, { check: false, json: false }));
      expect(done.value).toBe(true);
      const moved = said(unmoved === "pack" ? mainPath : packPath, "side");
      const kept = said(unmoved === "pack" ? packPath : mainPath, "side");
      expect(moved.source).toContain("time=300ms");
      expect(kept).toEqual(before);
      // 本体の翻訳ファイルは新旧両方のセリフのキーを保持する（パックに翻訳が無い場合、実行時はパックのシナリオにも本体の翻訳を使うため）
      const linesOf = (file: string) => (JSON.parse(readFileSync(file, "utf8")) as { lines: Record<string, { source: string; text: string }> }).lines;
      const main = linesOf(join(dir, "lang", "en.json"));
      expect(main[kept.key]).toEqual({ source: kept.source, text: "\"Same{@chara-hide アカリ fade=300ms}line\"" });
      expect(main[moved.key]).toEqual({ source: moved.source, text: "\"Same{@chara-hide アカリ time=300ms}line\"" });
      // パックの翻訳ファイルは、パック適用時（本体の side がパックの side に差し替わる状態）に必要なキーのみを保持する
      const packSide = unmoved === "pack" ? kept : moved;
      const mainSide = unmoved === "pack" ? moved : kept;
      const pack = linesOf(join(packDir, "lang", "en.json"));
      expect(pack[packSide.key]).toEqual({ source: packSide.source, text: `"Same{@chara-hide アカリ ${unmoved === "pack" ? "fade" : "time"}=300ms}line"` });
      expect(pack[mainSide.key]).toBeUndefined();
      // voice-lock のボイス番号は新旧両方のキーから参照でき、同じ番号を指す
      const lock = JSON.parse(readFileSync(join(dir, "voice-lock.json"), "utf8")) as { lines: Record<string, { n: number; source: string }> };
      expect(lock.lines[kept.voice]).toEqual({ speaker: "アカリ", n: 7, source: kept.said });
      expect(lock.lines[moved.voice]).toEqual({ speaker: "アカリ", n: 7, source: moved.said });
      expect(done.lines.join("\n")).toContain(`lang/en.json  ${before.key} → ${moved.key}（前の鍵も残します。移らない台本がまだ使います）`);
      // lim check では、複製されたボイス番号を重複エラーにせず、残した旧キーもパック内シナリオを含めて判定するため未使用扱いにならない
      const checked = JSON.parse((await quiet(() => runCheck(dir, true, "ja"))).lines.join("\n")) as { diagnostics: { code: string }[] };
      expect(checked.diagnostics.filter((d) => ["voice-lock-duplicate", "voice-lock-outdated", "unused-translation"].includes(d.code))).toEqual([]);
      // 再実行すると移行対象が無いことを確認する
      expect((await quiet(() => runMigrate(dir, { check: true, json: false }))).value).toBe(true);
    });
  }
});

describe("lim migrate のエンディング（ending= の文言を種類と title= に）", () => {
  const lang = () => join(dir, "lang", "en.json");
  const check = async () => (JSON.parse((await quiet(() => runCheck(dir, true, "ja"))).lines.join("\n")) as { diagnostics: { code: string; severity: string; line: number; hint?: string; file: string }[] }).diagnostics;
  /** 旧記法のエンディング 3 パターン（種別名のみ、種別不明の独自文言、先頭が種別名の文言）とその英訳を用意する。 */
  const setup = (format = 2) => {
    writeFileSync(start(), `${readFileSync(start(), "utf8")}\n# e_bad\n@title-screen ending="BAD END"\n\n# e_rain\n@title-screen ending="通り雨" text="完"\n\n# e_true\n@title-screen ending="True Ending ～約束～"\n`);
    writeFileSync(join(dir, "liminalia.json"), JSON.stringify({ ...config(), format, languages: ["ja", "en"], playtest: { avoidEndings: ["BAD END", "通り雨"] } }, null, 2));
    mkdirSync(join(dir, "lang"), { recursive: true });
    const lines = {
      [translationKey("start", "arg", "BAD END")]: { source: "BAD END", text: "Bad Ending", note: "@title-screen" },
      [translationKey("start", "arg", "通り雨")]: { source: "通り雨", text: "Passing Shower", note: "@title-screen" },
      [translationKey("start", "arg", "True Ending ～約束～")]: { source: "True Ending ～約束～", text: "True Ending ~Promise~", note: "@title-screen" },
    };
    writeFileSync(lang(), JSON.stringify({ language: "en", lines }, null, 2));
  };

  it("種類が分かるものは種類に、分からないものは other と title= に分け、訳の鍵と避ける指定も移す。--check は書き換えずに失敗にする", async () => {
    setup();
    // 移行前は legacy-ending 警告が出て、修正方法として lim migrate が案内される
    const before = (await check()).filter((d) => d.code === "legacy-ending");
    expect(before.map((d) => d.severity)).toEqual(["warning", "warning", "warning"]);
    expect(before[0]!.hint).toContain("lim migrate");
    const raw = readFileSync(start(), "utf8");
    const checked = await quiet(() => runMigrate(dir, { check: true, json: false }));
    expect(checked.value).toBe(false);
    expect(readFileSync(start(), "utf8")).toBe(raw);

    const done = await quiet(() => runMigrate(dir, { check: false, json: false }));
    expect(done.value).toBe(true);
    const text = readFileSync(start(), "utf8");
    expect(text).toContain("# e_bad\n@title-screen ending=bad\n");
    expect(text).toContain('# e_rain\n@title-screen ending=other title="通り雨" text="完"\n');
    expect(text).toContain('# e_true\n@title-screen ending=true title="～約束～"\n');
    expect(done.lines.some((l) => l.includes("種類は文言の頭から読みました"))).toBe(true);
    // format バージョン、avoidEndings、エンディング種別表示名を確認する（"True Ending" はデフォルトの "TRUE END" と異なるため endingKinds に残す）
    expect(config()).toMatchObject({ format: SCRIPT_FORMAT, playtest: { avoidEndings: ["bad", "通り雨"] }, endingKinds: { true: "True Ending" } });
    // 翻訳の移行: 「通り雨」は title 用の同一キーを維持し、「BAD END」のカスタム訳は ui へ、先頭が種別名の文言は後半部分の訳を title のキーへ移す
    const en = JSON.parse(readFileSync(lang(), "utf8")) as { lines: Record<string, { source: string; text: string }>; ui?: Record<string, string> };
    expect(en.lines[translationKey("start", "arg", "通り雨")]?.text).toBe("Passing Shower");
    expect(en.lines[translationKey("start", "arg", "BAD END")]).toBeUndefined();
    expect(en.ui?.["ending.kinds.bad"]).toBe("Bad Ending");
    expect(en.lines[translationKey("start", "arg", "True Ending ～約束～")]).toBeUndefined();
    expect(en.lines[translationKey("start", "arg", "～約束～")]).toMatchObject({ source: "～約束～", text: "~Promise~" });
    // 移行対象が残り 0 件になり、lim check でも旧記法の警告が出ないことを確認する
    expect((await quiet(() => runMigrate(dir, { check: true, json: false }))).value).toBe(true);
    const after = await check();
    expect(after.filter((d) => ["legacy-ending", "unknown-ending-kind", "bad-translation"].includes(d.code))).toEqual([]);
  });

  it("文言の表記が種類の既定と違えば endingKinds に残して画面を変えず、その訳は作品の設定の文字の鍵へ移す", async () => {
    writeFileSync(start(), `${readFileSync(start(), "utf8")}\n# e1\n@title-screen ending="バッドエンド"\n\n# e2\n@title-screen ending="バッドエンド"\n`);
    writeFileSync(join(dir, "liminalia.json"), JSON.stringify({ ...config(), languages: ["ja", "en"] }, null, 2));
    mkdirSync(join(dir, "lang"), { recursive: true });
    writeFileSync(lang(), JSON.stringify({ language: "en", lines: { [translationKey("start", "arg", "バッドエンド")]: { source: "バッドエンド", text: "Bad End" } } }, null, 2));
    await quiet(() => runMigrate(dir, { check: false, json: false }));
    expect(readFileSync(start(), "utf8").match(/@title-screen ending=bad\n/g)).toHaveLength(2);
    expect(config()).toMatchObject({ endingKinds: { bad: "バッドエンド" } });
    const en = JSON.parse(readFileSync(lang(), "utf8")) as { lines: Record<string, { source: string; text: string }> };
    expect(en.lines[projectTextKey("バッドエンド")]).toMatchObject({ source: "バッドエンド", text: "Bad End" });
    expect(en.lines[translationKey("start", "arg", "バッドエンド")]).toBeUndefined();
  });

  it("書式の版 3 の作品では、種類でない ending= はエラー（近い種類か lim migrate を案に出す）", async () => {
    writeFileSync(start(), `${readFileSync(start(), "utf8")}\n# e1\n@title-screen ending=bda\n\n# e2\n@title-screen ending="BAD END"\n\n# e3\n@title-screen ending=true\n`);
    writeFileSync(join(dir, "liminalia.json"), JSON.stringify({ ...config(), format: SCRIPT_FORMAT }, null, 2));
    const errors = (await check()).filter((d) => d.code === "unknown-ending-kind" || d.code === "bad-value");
    expect(errors.map((d) => [d.code, d.severity, d.hint?.includes("bad のことですか") || d.hint?.includes("lim migrate")])).toEqual([
      ["unknown-ending-kind", "error", true],
      ["unknown-ending-kind", "error", true],
    ]);
  });
});

describe("lim migrate --keep-behavior", () => {
  it("前の書式の作品で既定の動きが変わったものを並べ、--keep-behavior で前の動きにする設定を書く", async () => {
    writeFileSync(start(), `${readFileSync(start(), "utf8")}\n# e1\n@title-screen ending=bad\n`);
    const plan = (await planMigration(dir)).report;
    const ids = plan.behavior.map((b) => b.id);
    expect(ids).toEqual(expect.arrayContaining(["line-break", "chara-swap", "chara-keep-text", "choice-position", "ending-card", "movie-skip"]));
    // プロジェクトで本文フォントを指定していなければ、エンディング画面のフォント挙動は変わらないため対象外になる
    expect(ids).not.toContain("ending-font");
    // 設定で旧挙動に戻せない変更項目は setting を持たない
    expect(plan.behavior.find((b) => b.id === "movie-skip")!.setting).toBeUndefined();
    expect(plan.behavior.every((b) => !b.kept)).toBe(true);
    // オプション未指定時は、旧挙動を維持する --keep-behavior オプションを案内する
    const plain = await quiet(() => runMigrate(dir, { check: true, json: false }));
    expect(plain.lines.join("\n")).toContain("--keep-behavior");

    const done = await quiet(() => runMigrate(dir, { check: false, json: false, keepBehavior: true }));
    expect(done.value).toBe(true);
    expect(config()).toMatchObject({
      format: SCRIPT_FORMAT,
      ui: { text: { lineBreak: "auto" }, chara: { keepText: true }, choice: { position: "center" } },
      commandDefaults: { "scene-change": { time: "1200ms" }, chara: { swap: "cross" }, "title-screen": { card: "false" } },
    });
    expect(done.lines.join("\n")).toContain("commandDefaults.chara.swap");
    // 移行後は最新フォーマットになるため、挙動変更の一覧は空になる
    expect((await planMigration(dir)).report.behavior).toEqual([]);
  });

  it("書式の版 3 の作品には 0.4.1 の改ページの消去と 0.5.0 の画面効果の廃止を出し、--keep-behavior で ui.message.keepText を書く（2026-11-19 の L13、T12）", async () => {
    writeFileSync(join(dir, "liminalia.json"), JSON.stringify({ ...config(), format: 3 }, null, 2));
    const plan = (await planMigration(dir)).report.behavior;
    expect(plan.map((b) => b.id)).toEqual(["page-keep-text", "reduce-motion"]);
    expect(plan.find((b) => b.id === "reduce-motion")!.setting).toBeUndefined();
    await quiet(() => runMigrate(dir, { check: false, json: false, keepBehavior: ["page-keep-text"] }));
    expect(config()).toMatchObject({ format: SCRIPT_FORMAT, ui: { message: { keepText: true } } });
  });

  it("CHANGELOG の要対応で前の動きに戻す設定を書いたものは、すべて --keep-behavior の表にある", () => {
    const changelog = readFileSync(resolve(import.meta.dirname, "../../../CHANGELOG.md"), "utf8");
    const settings = changelog
      .split("\n")
      .filter((l) => l.startsWith("- 要対応") && l.includes("前の動き"))
      .flatMap((l) => [...l.matchAll(/`((?:ui|commandDefaults)(?:\.[A-Za-z-]+)+)`/g)].map((m) => m[1]!));
    expect(settings.length).toBeGreaterThan(0);
    const context = { config: { languages: ["ja"], ui: { text: { font: "serif" } } }, scripts: new Map([["a", "@title-screen ending=bad"]]) };
    const kept = new Set(BEHAVIOR_CHANGES.flatMap((b) => (b.keep ? [b.keep(context)?.path.join(".")] : [])));
    expect(settings.filter((s) => !kept.has(s))).toEqual([]);
    // ドキュメントの一覧表にもすべての挙動変更 ID が記載されていることを確認する
    for (const doc of ["docs/design/format.md"]) {
      const text = readFileSync(resolve(import.meta.dirname, "../../..", doc), "utf8");
      expect(BEHAVIOR_CHANGES.filter((b) => !text.includes(`| \`${b.id}\` |`)).map((b) => b.id), doc).toEqual([]);
    }
  });

  it("書くものを選べ、作品がすでに決めた設定と、その版より後の書式の作品には出さない", async () => {
    const json = config();
    json.format = 2;
    json.ui = { text: { font: "monospace" }, choice: { y: 40 } };
    writeFileSync(join(dir, "liminalia.json"), JSON.stringify(json, null, 2));
    writeFileSync(start(), `${readFileSync(start(), "utf8")}\n# e1\n@title-screen ending=bad\n`);
    const ids = (await planMigration(dir)).report.behavior.map((b) => b.id);
    // format 2（0.1.18）時点の変更は対象外とし、ui.choice.y を明示しているプロジェクトでは choice-position も除外する
    expect(ids).not.toContain("chara-swap");
    expect(ids).not.toContain("choice-position");
    expect(ids).toEqual(expect.arrayContaining(["ending-card", "ending-font"]));
    await expect(runMigrate(dir, { check: false, json: false, keepBehavior: ["nothing"] })).rejects.toThrow(/ending-card/);
    await quiet(() => runMigrate(dir, { check: false, json: true, keepBehavior: ["ending-font"] }));
    const after = config() as { ui: { ending?: { font?: string } }; commandDefaults: Record<string, unknown> };
    expect(after.ui.ending?.font).toContain("Mincho");
    expect(after.commandDefaults["title-screen"]).toBeUndefined();
  });
});
