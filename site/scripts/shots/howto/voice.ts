// ボイスを付ける（@voice、話者ごとの連番の自動再生 @voice-auto）
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Studio } from "../lib.ts";
import { tr, who } from "../howto.ts";

/** サンプル用のダミー音声ファイル（短いトーン音）を生成する。 */
function tone(file: string, frequency: number): void {
  mkdirSync(join(file, ".."), { recursive: true });
  execFileSync("ffmpeg", [
    "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `sine=frequency=${frequency}:duration=1.2`,
    "-af", "tremolo=f=6:d=0.6,afade=t=in:d=0.05,afade=t=out:st=1:d=0.2,volume=0.4",
    "-c:a", "libopus", file,
  ]);
}

export default async function (s: Studio): Promise<void> {
  const voice = join(s.dir, "assets/voice");
  for (const [n, f] of [[1, 440], [2, 494], [3, 523]] as const) tone(join(voice, `akari/${String(n).padStart(3, "0")}.ogg`), f);
  tone(join(voice, "sou/welcome.ogg"), 330);
  s.writeScenario(
    tr(
      s,
      `# start
@bg hill_dusk.webp
@chara アカリ normal at=left
@chara ソウ normal at=right
アカリ「こんばんは。ここ、入ってもいいですか？」
ソウ「どうぞ。ここはもう、だれの物でもないから」
アカリ「ありがとうございます」
アカリ「この丘、夕焼けがきれいですね」
`,
      `# start
@bg hill_dusk.webp
@chara Akari normal at=left
@chara Sou normal at=right
Akari "Good evening. Is it all right if I come in?"
Sou "Go ahead. This place doesn't belong to anyone anymore."
Akari "Thank you."
Akari "The sunset looks beautiful from this hill."
`,
    ),
  );
  await s.open();
  await s.blocks();
  const facts = s.page.locator(".facts-stage");
  const close = () => s.page.locator(".pane.inspector header button").click();

  // 一つの台詞にボイスを付ける
  await s.searchParts(tr(s, "ボイス", "voice"));
  await s.addPart("ボイス", tr(s, "こんばんは", "Good evening"), "sound");
  await s.pickAsset("file", "sou/welcome.ogg");
  await s.save();
  await s.shot("h-voice-one", { mark: [s.part("ボイス", "sound"), s.field("file")] });

  // アカリの台詞に、連番のボイスを自動で付ける
  await s.addPart("ボイス自動", new RegExp(`${who(s, "ソウ")}.*normal`), "sound");
  await s.setText("who", who(s, "アカリ"));
  await s.setText("pattern", "akari/{n:3}.ogg");
  await s.save();
  await s.shot("h-voice-auto", { mark: [s.part("ボイス自動", "sound"), s.field("who"), s.field("pattern")] });
  await s.searchParts("");
  await close();
  await s.select(tr(s, "夕焼けがきれい", "sunset looks beautiful"));
  await s.settle();
  await s.shot("h-voice-facts", { mark: [facts], full: true });

  // ボイスの画面（「その他の画面」から）。台詞ごとのボイスの一覧と「番号を固定」
  await s.view("ボイス");
  await s.page.waitForTimeout(1500);
  await s.shot("h-voice-view", { mark: [s.page.getByRole("button", { name: s.t("番号を固定") }).first()], full: true });
  await s.view("シナリオ");

  // バックログからボイスを再生し直せることを確認する
  await s.play("h-voice-backlog", {
    skip: 4,
    before: async (g) => {
      await g.getByText(s.t("バックログ", "web.menu.backlog"), { exact: true }).first().click();
      await g.waitForTimeout(1500);
    },
  });
  console.log(s.scenario());
}
