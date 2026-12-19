import { describe, expect, it } from "vitest";
import { FOLLOW_UP_PREFIX } from "@liminalia/editor/agent-types";
import { answerText, appendTailOf, applyChoices, applyEdit, consultRange, consultTitle, hunkAt, isScenarioCodeLang, mergeCodeProposal, partEdit, placeProposal, proposalHunks, proposalRows, proposalTargetOf, restEdit, sceneLines } from "../src/client/model/consult.ts";
import { applyLineEdits } from "../src/client/script-writer.ts";

/** AI 相談の提案適用プラン（UI 非依存モデル）のテスト。生成された編集内容は planLineEdits / applyLineEdits に通して検証する。 */
const TEXT = ["# start", "@bg hill_dusk.webp", "　坂をのぼりきった先に、小さな天文台がある。", "アカリ「着いた」", "@se chime.wav", "# night", "　夜になった。"].join("\n");
const source = { file: "start", from: 3, to: 4, expect: "　坂をのぼりきった先に、小さな天文台がある。\nアカリ「着いた」" };

describe("案を入れる書き換え", () => {
  it("置き換えは選んだ行を案にし、追加は選んだ行のあとに案を足す", () => {
    expect(applyLineEdits(TEXT, [applyEdit(source, "　息を整えた。", "replace")])).toBe(["# start", "@bg hill_dusk.webp", "　息を整えた。", "@se chime.wav", "# night", "　夜になった。"].join("\n"));
    expect(applyLineEdits(TEXT, [applyEdit(source, "アカリ「……ふう」", "insert")])).toBe(["# start", "@bg hill_dusk.webp", "　坂をのぼりきった先に、小さな天文台がある。", "アカリ「着いた」", "アカリ「……ふう」", "@se chime.wav", "# night", "　夜になった。"].join("\n"));
  });

  it("案を作ったあとに選んだ行が書き換えられていたら、どちらも書かない", () => {
    const changed = TEXT.replace("アカリ「着いた」", "アカリ「着きました」");
    expect(applyLineEdits(changed, [applyEdit(source, "案", "replace")])).toBeNull();
    expect(applyLineEdits(changed, [applyEdit(source, "案", "insert")])).toBeNull();
    // ファイルの行数が減り、選択範囲の行自体が存在しなくなった場合
    expect(applyLineEdits("# start", [applyEdit(source, "案", "replace")])).toBeNull();
  });

  it("最後の行も、一行の選びも、空の行の選びも扱える", () => {
    const last = { file: "start", from: 7, to: 7, expect: "　夜になった。" };
    expect(applyLineEdits(TEXT, [applyEdit(last, "アカリ「夜だ」", "insert")])?.split("\n").slice(-2)).toEqual(["　夜になった。", "アカリ「夜だ」"]);
    const empty = { file: "a", from: 2, to: 2, expect: "" };
    expect(applyLineEdits("a\n\nb", [applyEdit(empty, "x", "insert")])).toBe("a\n\nx\nb");
  });

  it("改行が CRLF のファイルは、LF にそろえた本文なら書ける（開いているファイルの本文と同じ）", () => {
    expect(applyLineEdits(TEXT.replace(/\n/g, "\r\n"), [applyEdit(source, "案", "replace")])).toBeNull();
    expect(applyLineEdits(TEXT, [applyEdit(source, "案", "replace")])).not.toBeNull();
  });

  it("相談内容に応じて、勧める入れ方（先頭）と追加の可否を決める", () => {
    expect(applyChoices({ action: "continue" })).toEqual(["insert", "replace"]);
    expect(applyChoices({})).toEqual(["insert", "replace"]);
    for (const action of ["polish", "expand", "proofread"] as const) expect(applyChoices({ action })).toEqual(["replace"]);
    expect(applyChoices({ message: "ここ校正してほしい" })).toEqual(["replace", "insert"]);
    expect(applyChoices({ message: "デミグラスの匂いってちょっと微妙か？" })).toEqual(["replace", "insert"]);
    expect(applyChoices({ message: "この続きを書いて" })).toEqual(["insert", "replace"]);
    expect(applyChoices({ message: "後ろに足す台詞を考えて" })).toEqual(["insert", "replace"]);
    expect(applyChoices({ action: "consistency" })).toEqual(["replace", "insert"]);
    expect(applyChoices({ action: "direction", source: { file: "start", from: 1, to: 1, expect: "アカリ「着いた」" }, result: { lim: "@se chime.wav\nアカリ「着いた」" } })).toEqual(["replace", "insert"]);
  });

  it("案が選んだ行そのままの後ろに追加分を足した形なら、追加を主にし、置き換えは追加分のみへ置換する（後ろに追加で元行を重複させない）", () => {
    const withOrig = `${source.expect}\nアカリ「……ふう」`;
    expect(appendTailOf(source, withOrig)).toBe("アカリ「……ふう」");
    expect(appendTailOf(source, source.expect)).toBeNull();
    expect(appendTailOf(source, `@se chime.wav\n${source.expect}`)).toBeNull();
    expect(appendTailOf({ expect: "" }, "\n追加")).toBeNull();

    // 自由相談やキャラクター相談では「後ろに追加」が主ボタン、「置き換える」が副ボタン
    expect(applyChoices({ message: "ここどう思う？", source, result: { lim: withOrig } })).toEqual(["insert", "replace"]);
    // 置換専用アクションでも実態が純粋な後ろへの追記なら「後ろに追加」だけにする
    expect(applyChoices({ action: "expand", source, result: { lim: withOrig } })).toEqual(["insert"]);

    // 後ろに追加: 元の行を重複させず、追加分だけを後ろに足す
    expect(applyLineEdits(TEXT, [applyEdit(source, withOrig, "insert")])).toBe(
      ["# start", "@bg hill_dusk.webp", "　坂をのぼりきった先に、小さな天文台がある。", "アカリ「着いた」", "アカリ「……ふう」", "@se chime.wav", "# night", "　夜になった。"].join("\n"),
    );
    // 置き換える: 選んだ行を消して追加分だけで置き換える
    expect(applyLineEdits(TEXT, [applyEdit(source, withOrig, "replace")])).toBe(
      ["# start", "@bg hill_dusk.webp", "アカリ「……ふう」", "@se chime.wav", "# night", "　夜になった。"].join("\n"),
    );
    // 差分表示でも追加分だけを後ろの行番号で出す
    expect(proposalRows(source, withOrig, "insert")).toEqual([{ kind: "add", line: 5, text: "アカリ「……ふう」" }]);
  });
});

describe("対象の行", () => {
  const labels = [{ name: "start", line: 1 }, { name: "night", line: 6 }];

  it("行を選んでいればその行、シーンだけならシーンの行の範囲。決まらなければ null", () => {
    const scene = (file: string, label: string) => (file === "start" ? sceneLines(labels, 7, label) : null);
    expect(consultRange({ file: "start", line: 3 }, scene)).toEqual({ file: "start", from: 3, to: 3 });
    expect(consultRange({ file: "start", line: 3, to: 4 }, scene)).toEqual({ file: "start", from: 3, to: 4 });
    expect(consultRange({ file: "start", label: "night" }, scene)).toEqual({ file: "start", from: 6, to: 7 });
    expect(consultRange({ file: "start", label: "nothing" }, scene)).toBeNull();
    expect(consultRange({ file: "other", label: "start" }, scene)).toBeNull();
    expect(consultRange({ file: "start" }, scene)).toBeNull();
  });

  it("シーンの行の範囲は、ラベルの行から、次のラベルの前の行まで", () => {
    expect(sceneLines(labels, 7, "start")).toEqual({ from: 1, to: 5 });
    expect(sceneLines(labels, 7, "night")).toEqual({ from: 6, to: 7 });
    // ラベル配列の順序が前後していても行番号順に処理する
    expect(sceneLines([...labels].reverse(), 7, "start")).toEqual({ from: 1, to: 5 });
  });
});

describe("組の見出し", () => {
  const actions = { continue: "続きを提案", command: "やりたいことからコマンド" };
  const consult = (c: object) => ({ prompt: "Japanese prompt", consult: { source, ...c } }) as Parameters<typeof consultTitle>[0];

  it("操作は画面の名前に添えた指示を足し、自由な相談は相談の文のまま出す", () => {
    expect(consultTitle(consult({ mode: "action", action: "continue" }), actions)).toBe("続きを提案");
    expect(consultTitle(consult({ mode: "action", action: "command", instruction: "画面を揺らす" }), actions)).toBe("やりたいことからコマンド: 画面を揺らす");
    expect(consultTitle(consult({ mode: "chat", message: "どう思う？" }), actions)).toBe("Japanese prompt");
    expect(consultTitle({ prompt: "依頼の文" }, actions)).toBe("依頼の文");
    // アクション定義一覧に存在しない操作キーの場合は、保存済みプロンプト文字列をタイトルに使う
    expect(consultTitle(consult({ mode: "action", action: "scenery" }), actions)).toBe("Japanese prompt");
  });
});

describe("答えの文と案の差分", () => {
  it("校閲した案の答えは、案の意図だけを出す。校閲していない答えは、そのまま", () => {
    const text = "### 案の意図\n息をつかせます。\n\n### 校閲結果\n修正推奨: なし";
    expect(answerText({ text, review: { automatic: true, changed: false } })).toBe("息をつかせます。");
    expect(answerText({ text: "### 案の意図\nだけ", review: { automatic: true, changed: true } })).toBe("だけ");
    expect(answerText({ text, review: null })).toBe(text);
    expect(answerText({ text: "自由な答え", review: { automatic: true, changed: false } })).toBe("自由な答え");
  });

  it("追加は選んだ行の後ろの番号で案を足し、置き換えはもとの行を消して案を足す", () => {
    const source = { file: "start", from: 58, to: 59, expect: "鐘が鳴った。\n光の帯が動く。" };
    expect(proposalRows(source, "風の音がした。", "insert")).toEqual([{ kind: "add", line: 60, text: "風の音がした。" }]);
    expect(proposalRows(source, "一。\n二。", "replace")).toEqual([
      { kind: "del", line: 58, text: "鐘が鳴った。" },
      { kind: "del", line: 59, text: "光の帯が動く。" },
      { kind: "add", line: 58, text: "一。" },
      { kind: "add", line: 59, text: "二。" },
    ]);
  });

  it("置き換えは、変わった行のまとまりだけを差分にし、間のそのままの行は省いた数で出す", () => {
    const source = { file: "start", from: 58, to: 63, expect: ["一。", "二。", "三。", "四。", "五。", "六。"].join("\n") };
    const lim = ["一。", "弐。", "三。", "四。", "伍。", "六。"].join("\n");
    expect(proposalRows(source, lim, "replace")).toEqual([
      { kind: "del", line: 59, text: "二。" },
      { kind: "add", line: 59, text: "弐。" },
      { kind: "gap", skipped: 2 },
      { kind: "del", line: 62, text: "五。" },
      { kind: "add", line: 62, text: "伍。" },
    ]);
    // 元テキストと同一の提案では差分行を生成しない
    expect(proposalRows(source, source.expect, "replace")).toEqual([]);
  });

  it("案を、変わった行のまとまりに分ける（行を足した案は、足した行の後ろの番号がずれる）", () => {
    const original = ["鐘が鳴った。", "光の帯が動く。", "風が吹く。", "波が寄せる。"];
    const proposal = ["鐘が鳴った。", "光の帯がゆっくり動く。", "海が光る。", "風が吹く。", "波が寄せた。"];
    const list = proposalHunks(original, proposal, 10);
    expect(list).toEqual([
      { del: { from: 11, to: 11 }, after: 11, add: ["光の帯がゆっくり動く。", "海が光る。"], addFrom: 11 },
      { del: { from: 13, to: 13 }, after: 13, add: ["波が寄せた。"], addFrom: 14 },
    ]);
    expect(proposalHunks(original, original, 10)).toEqual([]);
    // 追加のみのハンクは削除範囲を持たず、直前行の直後に配置される
    expect(proposalHunks(["一。", "三。"], ["一。", "二。", "三。"], 5)).toEqual([{ del: null, after: 5, add: ["二。"], addFrom: 6 }]);
  });

  it("指摘の行に当たるまとまりを見つける（追加だけのまとまりは、その前後の行で当たる）", () => {
    const list = [
      { del: { from: 11, to: 12 }, after: 12 },
      { del: null, after: 20 },
    ];
    expect(hunkAt(list, 11)).toBe(0);
    expect(hunkAt(list, 12)).toBe(0);
    expect(hunkAt(list, 13)).toBe(-1);
    expect(hunkAt(list, 20)).toBe(1);
    expect(hunkAt(list, 21)).toBe(1);
    expect(hunkAt(list, 22)).toBe(-1);
  });
});

describe("まとまりごとの採否（placeProposal、partEdit、restEdit）", () => {
  // ファイルの 3 行目から 10 行を選択した校正提案（1 行を 2 行に分割、語尾修正、1 行削除、末尾 1 行追加の 4 ハンク）
  const head = ["# start", "@bg street.webp"];
  const tail = ["# night", "　夜になった。"];
  const original = ["　雨が降っていた。", "　傘を持っていない。", "", "アカリ「濡れちゃう」", "　駅まで走った。", "", "　息が切れた。", "　ホームは静かだった。", "", "　電車が来た。"];
  const proposal = ["　雨が降っていた。", "　傘は無い。", "　手で頭をかばった。", "", "アカリ「濡れちゃう」", "　駅まで走る。", "", "　ホームは静かだった。", "", "　電車が来た。", "　乗りこんだ。"];
  const file = [...head, ...original, ...tail].join("\n");
  const place = (text: string) => placeProposal(original, proposal, 3, text.split("\n"));
  const brief = (text: string) => place(text)?.parts.map((p) => `${p.state}@${p.at}+${p.size}`) ?? null;
  /** i 番目のハンクを単体で適用するヘルパー。 */
  const take = (text: string, i: number) => applyLineEdits(text, [partEdit(place(text)!.parts[i]!, text.split("\n"))])!;

  it("手を付けていなければ、どのまとまりも入れていない様子で、いまの行の位置を返す", () => {
    expect(brief(file)).toEqual(["open@4+1", "open@7+1", "open@9+1", "open@13+0"]);
    expect(place(file)!.to).toBe(12);
  });

  it("行の数が変わるまとまりを入れると、そのあとのまとまりの位置がずれ、残りはそのまま入れられる", () => {
    const one = take(file, 0);
    expect(one.split("\n").slice(2, 6)).toEqual(["　雨が降っていた。", "　傘は無い。", "　手で頭をかばった。", ""]);
    expect(brief(one)).toEqual(["taken@4+2", "open@8+1", "open@10+1", "open@14+0"]);
    // 削除のみのハンクと末尾追加のみのハンクも個別に適用できる
    const two = take(take(one, 2), 3);
    expect(brief(two)).toEqual(["taken@4+2", "open@8+1", "taken@10+0", "taken@13+1"]);
    expect(two.split("\n").slice(-3)).toEqual(["　乗りこんだ。", "# night", "　夜になった。"]);
  });

  it("追加で相談した案などで別に直した所は、別に直した所として残し、残りのまとまりだけをまとめて入れる", () => {
    const one = take(file, 0);
    // 2 番目のハンク（現在の 8 行目）を追加相談の別案で手動編集した状態を作る
    const lines = one.split("\n");
    lines[7] = "　駅へ急いだ。";
    const edited = lines.join("\n");
    expect(brief(edited)).toEqual(["taken@4+2", "edited@8+1", "open@10+1", "open@14+0"]);
    // 3 番目のハンクは不採用として現在の行を残し、残る 4 番目のハンクのみを一括適用する
    const edit = restEdit(place(edited)!, 3, edited.split("\n"), new Set([2]))!;
    const done = applyLineEdits(edited, [edit])!;
    expect(done.split("\n").slice(2, 15)).toEqual(["　雨が降っていた。", "　傘は無い。", "　手で頭をかばった。", "", "アカリ「濡れちゃう」", "　駅へ急いだ。", "", "　息が切れた。", "　ホームは静かだった。", "", "　電車が来た。", "　乗りこんだ。", "# night"]);
    expect(brief(done)).toEqual(["taken@4+2", "edited@8+1", "open@10+1", "taken@14+1"]);
    expect(restEdit(place(done)!, 3, done.split("\n"), new Set([2]))).toBeNull();
  });

  it("選んだ行の終わりに接したまとまりを別に直していても、前のまとまりは読め、残りをまとめて入れても終わりの所は書き換えない", () => {
    // 選択範囲末尾に接するハンク（語尾修正）の対象行が、別の相談結果で 2 行に書き換えられたケース
    const last = [...original.slice(0, 9), "　電車が来た（直した）。"];
    const lines = file.split("\n");
    lines.splice(11, 1, "　電車が来る。", "　ドアが開いた。");
    const edited = lines.join("\n");
    const at = placeProposal(original, last, 3, edited.split("\n"))!;
    expect(at.parts.map((p) => `${p.state}@${p.at}+${p.size}`)).toEqual(["edited@12+0"]);
    const both = [...proposal.slice(0, 9), "　電車が来た（直した）。"];
    const place2 = placeProposal(original, both, 3, edited.split("\n"))!;
    expect(place2.parts.map((p) => `${p.state}@${p.at}+${p.size}`)).toEqual(["open@4+1", "open@7+1", "open@9+1", "edited@12+0"]);
    const done = applyLineEdits(edited, [restEdit(place2, 3, edited.split("\n"), new Set())!])!;
    expect(done.split("\n").slice(-5)).toEqual(["", "　電車が来る。", "　ドアが開いた。", "# night", "　夜になった。"]);
    expect(done.split("\n").slice(3, 5)).toEqual(["　傘は無い。", "　手で頭をかばった。"]);
  });

  it("何も決めていなければ、残りをまとめて入れる書き換えは、これまでの置き換えと同じ中身になる", () => {
    const edit = restEdit(place(file)!, 3, file.split("\n"), new Set())!;
    const whole = applyEdit({ file: "start", from: 3, to: 12, expect: original.join("\n") }, proposal.join("\n"), "replace");
    expect(applyLineEdits(file, [edit])).toBe(applyLineEdits(file, [whole]));
  });

  it("入れたまとまりを元に戻せば、また入れていない様子に戻り、そのままの行を直していれば null", () => {
    expect(brief(take(take(file, 0), 1))).toEqual(["taken@4+2", "taken@8+1", "open@10+1", "open@14+0"]);
    expect(brief(file)).toEqual(["open@4+1", "open@7+1", "open@9+1", "open@13+0"]);
    const lines = file.split("\n");
    lines[5] = "アカリ「濡れた」";
    expect(place(lines.join("\n"))).toBeNull();
    // 選択範囲より前の行に行追加があり開始行番号がずれた場合も null を返す
    expect(place(["# 前の行", file].join("\n"))).toBeNull();
  });

  it("差分の行は、出すまとまりだけにでき、出さないまとまりの行は省いた行に数える", () => {
    const rows = proposalRows({ file: "start", from: 3, to: 12, expect: original.join("\n") }, proposal.join("\n"), "replace", (i) => i === 1 || i === 3);
    expect(rows).toEqual([
      { kind: "del", line: 7, text: "　駅まで走った。" },
      { kind: "add", line: 8, text: "　駅まで走る。" },
      { kind: "gap", skipped: 5 },
      { kind: "add", line: 13, text: "　乗りこんだ。" },
    ]);
  });
});

describe("返事のコードブロック提案の適用", () => {
  it("シナリオ向けの言語指定（lim / liminalia / ks）だけ適用対象にし、言語なしや text は除外する", () => {
    for (const lang of ["lim", "LIM", "liminalia", "ks"]) expect(isScenarioCodeLang(lang)).toBe(true);
    for (const lang of ["", "text", "txt", "plain", "plaintext", "prompt", "json", "css", "ts", "tsx", "js", "sh", "diff", "markdown"]) expect(isScenarioCodeLang(lang)).toBe(false);
  });

  it("コマンド行と空行を含む範囲へ本文だけの同数行提案を当てるとき、コマンド行と空行を残す", () => {
    const orig = ["@chara アカリ normal", "アカリ「おはよう」", "", "@chara ソウ smile", "ソウ「来たな」", "朝の風が吹いた。"];
    const proposal = ["アカリ「おはよう、早いね」", "ソウ「待ってたぞ」", "冷たい朝の風が頬を撫でた。"].join("\n");
    expect(mergeCodeProposal(orig, proposal)).toBe(
      ["@chara アカリ normal", "アカリ「おはよう、早いね」", "", "@chara ソウ smile", "ソウ「待ってたぞ」", "冷たい朝の風が頬を撫でた。"].join("\n"),
    );
  });

  it("提案にコマンド行が含まれる場合や本文行数が異なる場合は、そのまま置き換える", () => {
    const orig = ["@chara アカリ normal", "アカリ「おはよう」", "ソウ「来たな」"];
    const withCmd = ["@chara アカリ smile", "アカリ「やあ」"].join("\n");
    expect(mergeCodeProposal(orig, withCmd)).toBe(withCmd);
    const diffCount = "アカリ「一行にまとめた」";
    expect(mergeCodeProposal(orig, diffCount)).toBe(diffCount);
  });

  it("元の範囲に構造行が無いときは提案の空行をそのまま活かす", () => {
    const orig = ["一行目。", "", "二行目。"];
    const proposal = "書き換え一。\n書き換え二。";
    expect(mergeCodeProposal(orig, proposal)).toBe(proposal);
  });

  it("適用先は相談の source、または依頼の最新追加依頼・初期対象から取る", () => {
    const scene = (file: string, label: string) => (file === "start" && label === "night" ? { from: 6, to: 10 } : null);
    expect(proposalTargetOf({ stage: "consult", consult: { mode: "chat", source }, events: [] }, scene)).toEqual({ file: "start", from: 3, to: 4 });
    expect(proposalTargetOf({ target: { file: "start", line: 10, to: 20 }, events: [] }, scene)).toEqual({ file: "start", from: 10, to: 20 });
    expect(
      proposalTargetOf(
        {
          target: { file: "start", line: 10, to: 20 },
          events: [{ type: "status", text: `${FOLLOW_UP_PREFIX}後半を直して`, targets: [{ kind: "lines", file: "ch2", line: 50, to: 60 }] }],
        },
        scene,
      ),
    ).toEqual({ file: "ch2", from: 50, to: 60 });
    expect(proposalTargetOf({ targets: [{ kind: "scene", file: "start", label: "night" }], events: [] }, scene)).toEqual({ file: "start", from: 6, to: 10 });
  });
});
