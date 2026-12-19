import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ambient = new Set(["Date", "performance", "globalThis", "window", "document", "process", "fetch", "setTimeout", "setInterval"]);

function forbiddenReferences(root: ts.Node, source: ts.SourceFile): string[] {
  const found: string[] = [];
  function visit(node: ts.Node): void {
    if (ts.isIdentifier(node) && ambient.has(node.text) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) found.push(node.text);
    if (ts.isPropertyAccessExpression(node) && node.expression.getText(source) === "Math" && node.name.text === "random") found.push(node.getText(source));
    if (node.kind === ts.SyntaxKind.AwaitExpression || node.kind === ts.SyntaxKind.AsyncKeyword) found.push(node.getText(source));
    ts.forEachChild(node, visit);
  }
  visit(root);
  return found;
}

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(file, readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
}

describe("純粋な状態遷移の依存境界", () => {
  for (const file of ["src/transition.ts", "src/interaction.ts"]) {
    it(`${file} は時計、グローバルオブジェクト、非同期処理を使わない`, () => {
      const source = parse(file);
      expect(forbiddenReferences(source, source)).toEqual([]);
    });
  }

  for (const [file, name] of [
    ["../std/src/commands/investigate-interaction.ts", "investigationContract"],
    ["../std/src/commands/map-interaction.ts", "mapContract"],
    ["../std/src/commands/html.ts", "htmlContract"],
  ]) {
    it(`${name} の表示と遷移はホストの API に依存しない`, () => {
      const source = parse(file!);
      const declaration = source.statements.filter(ts.isVariableStatement).flatMap((s) => s.declarationList.declarations).find((decl) => decl.name.getText(source) === name);
      expect(declaration?.initializer).toBeDefined();
      expect(forbiddenReferences(declaration!.initializer!, source)).toEqual([]);
    });
  }
});
