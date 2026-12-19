import { expect, it } from "vitest";
import { collectKnowledgeRoutes, parseKnowledge } from "../src/server/character/knowledge.ts";

it("collects both histories leading to the same line and checks evidence against each route", async () => {
  const source = [
    "# start",
    "@choice",
    "- Open the envelope -> #opened",
    "- Leave it shut -> #closed",
    "@end",
    "# opened",
    "The envelope contains a map.",
    "@jump #meeting",
    "# closed",
    "The envelope stays sealed.",
    "# meeting",
    "He arrives at the meeting.",
  ].join("\n");
  const { routes } = await collectKnowledgeRoutes({
    start: "start", target: { file: "start", line: 12 }, runtime: {}, loadSource: async () => source,
  });
  expect(routes.map((r) => r.choices[0]?.text)).toEqual(["Open the envelope", "Leave it shut"]);
  expect(routes.map((r) => r.pages.map((p) => p.text))).toEqual([["The envelope contains a map."], ["The envelope stays sealed."]]);
  const finding = { character: "reader", route: 1, known: ["A map"], unknown: [], address: "" };
  const response = {
    findings: [
      { ...finding, evidence: [{ file: "start", line: 7 }, { file: "start", line: 10 }] },
      { ...finding, route: 2, evidence: [{ file: "start", line: 7 }] },
      { ...finding, character: "missing", evidence: [{ file: "start", line: 7 }] },
    ],
    warnings: [{ character: "reader", routes: [1, 2], issue: "A false comparison", suggestion: "" }],
  };
  expect(parseKnowledge(JSON.stringify(response), new Set(["reader"]), routes)).toEqual({
    findings: [{ ...finding, evidence: [{ file: "start", line: 7 }] }],
    warnings: [],
  });
});

it("keeps different outcomes when choices have the same displayed text", async () => {
  const source = [
    "# start",
    "@choice",
    "- Continue -> #one",
    "- Continue -> #two",
    "@end",
    "# one",
    "A letter is open.",
    "@jump #end",
    "# two",
    "A letter is sealed.",
    "# end",
    "The meeting begins.",
  ].join("\n");
  const { routes } = await collectKnowledgeRoutes({
    start: "start", target: { file: "start", line: 12 }, runtime: {}, loadSource: async () => source,
  });
  expect(routes.map((route) => route.pages.map((page) => page.text))).toEqual([["A letter is open."], ["A letter is sealed."]]);
});
