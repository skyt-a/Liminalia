import { describe, expect, it } from "vitest";
import { silentCatches } from "../silent-catch.mjs";

/** エラーを握り潰す catch 検出器（scripts/silent-catch.mjs、`pnpm run lint` の liminalia/noSilentCatch）の単体テスト。 */

const lines = (code, file = "a.ts") => silentCatches(file, code).map((c) => `${c.line}:${c.form}`);

describe("失敗を捨てる catch", () => {
  it("理由も記録も無く捨てるものを数える", () => {
    expect(lines("try {\n  a();\n} catch {\n  return null;\n}\n")).toEqual(["3:catch"]);
    expect(lines("p.catch(() => undefined);\n")).toEqual(["1:.catch"]);
    expect(lines("const x = await f().catch(() => null);\n")).toEqual(["1:.catch"]);
    expect(lines("try { a(); } catch (e) { return 1; }\n")).toEqual(["1:catch"]);
  });

  it("理由のコメントがあれば数えない（受ける処理の中、catch の行、その一つ前の行）", () => {
    expect(lines("try {\n  a();\n} catch {\n  // 無ければ既定の値\n  return null;\n}\n")).toEqual([]);
    expect(lines("try { a(); } catch { /* 読めなければ空 */ return null; }\n")).toEqual([]);
    expect(lines("// 閉じかけているときは何もしない\np.catch(() => undefined);\n")).toEqual([]);
    expect(lines("f()\n  // 取れなければ null\n  .catch(() => null)\n  .then(g);\n")).toEqual([]);
  });

  it("文字列やテンプレートの中の // はコメントとみなさない", () => {
    expect(lines('try {\n  x(`${a}//b`);\n} catch {\n  return "http://example.com";\n}\n')).toEqual(["3:catch"]);
  });

  it("失敗を使う、投げ直す、知らせる・記録するものは数えない", () => {
    expect(lines("try { a(); } catch (e) { if (code(e) !== 1) throw e; }\n")).toEqual([]);
    expect(lines("try { a(); } catch { throw new Error('x'); }\n")).toEqual([]);
    expect(lines("try { a(); } catch { console.warn('x'); }\n")).toEqual([]);
    expect(lines("p.catch((e) => log(e.message));\n")).toEqual([]);
    expect(lines("p.catch(() => this.notify('x'));\n")).toEqual([]);
    expect(lines("p.catch(report);\n")).toEqual([]);
  });

  it("中の関数の throw や引数の名前は、外の catch のものと数えない", () => {
    expect(lines("try { a(); } catch { setTimeout(() => { throw new Error('x'); }); }\n")).toEqual(["1:catch"]);
  });

  it("CommonJS（関数の外の return がある .cjs）も読む", () => {
    expect(lines("if (x) return;\ntry { a(); } catch {\n  b();\n}\n", "main.cjs")).toEqual(["2:catch"]);
  });
});
