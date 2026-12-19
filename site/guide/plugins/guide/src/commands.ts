import { d, defineCommandPlugin, defineState, PLUGIN_API_VERSION, t, withEnglish, type CommandDefinition, type CommandEnglish } from "@liminalia/sdk";

/** 現在表示中のコードサンプル ID（data/code.json のキー）。セーブデータのロードや巻き戻し時にパネルを再表示するために保持する。 */
export const CODE_KEY = "guide.code";
export const guideCode = defineState<string | null>(CODE_KEY, () => null);

const code: CommandDefinition = {
  name: "code",
  summary: "シナリオの見本（data/code.json の名前）を画面の上に出す。@code-off で消す",
  positional: ["name"],
  params: { name: t.required(t.dataKey("code.json", "", "見本の名前（data/code.json の鍵）")) },
  example: "@code ruby",
  apply(args, extra) {
    guideCode.set(extra, String(args.name));
  },
};

const codeOff: CommandDefinition = {
  name: "code-off",
  summary: "@code で出した見本を消す",
  params: {},
  example: "@code-off",
  apply(_args, extra) {
    guideCode.clear(extra);
  },
};

const ENGLISH: Record<string, CommandEnglish> = {
  code: {
    summary: "Show a scenario sample (a key in data/code.json) at the top left of the screen until @code-off",
    params: { name: "Sample key in data/code.json" },
    example: "@code ruby",
  },
  "code-off": {
    summary: "Hide the sample shown by @code",
    example: "@code-off",
  },
};

export default defineCommandPlugin({
  name: "guide",
  apiVersion: PLUGIN_API_VERSION,
  commands: withEnglish([code, codeOff], ENGLISH),
  data: [
    {
      file: "code.json",
      title: "シナリオの見本",
      titleEn: "Scenario samples",
      root: d.map(
        d.record({
          file: d.required(d.string({ label: "見出し", labelEn: "Heading" })),
          lines: d.required(d.list(d.string({ label: "行", labelEn: "Line" }), { label: "本文", labelEn: "Lines" })),
        }),
      ),
    },
  ],
  check(project) {
    const ja = (project.data("code.json") ?? {}) as Record<string, unknown>;
    const en = (project.data("code.en.json") ?? {}) as Record<string, unknown>;
    return Object.keys(ja)
      .filter((k) => !(k in en))
      .map((k) => ({
        severity: "warning" as const,
        code: "guide-code-en-missing",
        message: `data/code.en.json に見本 ${k} がありません`,
        messageEn: `Sample "${k}" is missing from data/code.en.json`,
      }));
  },
});
