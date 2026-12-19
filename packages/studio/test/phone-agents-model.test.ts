import { describe, expect, it } from "vitest";
import type { AgentEvent, ApprovalOption, ChangedFile } from "@liminalia/editor/agent-types";
import type { AgentTaskView } from "../src/protocol.ts";
import type { AgentAlert } from "../src/client/model/agent-alerts.ts";
import { alertHead, approvalChoices, approvalText, lastMessage, mergeTasks, phoneBadgeText, reviewRows, shortPrompt, upsertTask } from "../src/client/model/phone-agents.ts";

/**
 * スマートフォン向け AI エージェント画面（docs/design/ai-mode.md 第21章）の UI 非依存モデルのテスト。
 * 承認リクエストごとの許可や拒否ボタンの選定、変更ファイルの端末別反映可否（スマホ反映 / Mac 専用）、実行中タスクの最新応答抽出を検証する。
 * 承認可否の判定基準はサーバー側の権限ロジック（src/phone-agents.ts）と共有する。
 */

const ok: ApprovalOption = { id: "ok", name: "Allow", kind: "allow_once" };
const always: ApprovalOption = { id: "always", name: "Allow always", kind: "allow_always" };
const no: ApprovalOption = { id: "no", name: "Reject", kind: "reject_once" };
const never: ApprovalOption = { id: "never", name: "Reject always", kind: "reject_always" };
const ask = (kind: "edit" | "command" | "tool" | "read" | undefined, options: ApprovalOption[] = [ok, always, no, never], detail?: string): Extract<AgentEvent, { type: "approval" }> => ({
  type: "approval",
  id: "a1",
  title: "assets/backgrounds/cape.png を読む",
  ...(detail ? { detail } : {}),
  options,
  ...(kind ? { kind } : {}),
});

describe("承認の箱: 出すボタン", () => {
  const ctx = { workcopy: "/store/work/abc", scenario: "scenario" };
  const choices = (kind: "edit" | "command" | "tool" | "read" | undefined, paths?: string[], options: ApprovalOption[] = [ok, always, no, never], detail?: string, c: typeof ctx | null = ctx) => approvalChoices({ ...ask(kind, options, detail), ...(paths ? { paths } : {}) }, c);

  it("作業コピーのシナリオの編集と、作業コピーの中の読み取りには、許可（一回だけ）と断るを出す。以後は尋ねない許可は出さない", () => {
    for (const [kind, paths] of [["edit", ["scenario/start.lim"]], ["read", ["assets/backgrounds/a.png"]]] as const) {
      const c = choices(kind, [...paths]);
      expect(c.macOnly, kind).toBe(false);
      expect(c.allow?.id, kind).toBe("ok");
      expect(c.reject?.id, kind).toBe("no");
    }
  });

  it("コマンドの承認、そのほかの道具、種類の無い承認、触るファイルが分からない、作業コピーの外は、押せない（Mac で答える）。ボタンの選択肢を持たない", () => {
    const cases: [string, ReturnType<typeof choices>][] = [
      ["command", choices("command", ["scenario/start.lim"])],
      ["tool", choices("tool", ["assets/a.png"])],
      ["種類なし", choices(undefined, ["scenario/start.lim"])],
      ["編集で書く先なし", choices("edit")],
      ["編集で設定", choices("edit", ["liminalia.json"])],
      ["編集で外", choices("edit", ["/etc/hosts"])],
      ["読み取りで読む先なし", choices("read")],
      ["読み取りで外", choices("read", ["/Users/me/.ssh/id_ed25519"])],
      ["作業コピーなし", choices("edit", ["scenario/start.lim"], undefined, undefined, null)],
    ];
    for (const [name, c] of cases) {
      expect(c.macOnly, name).toBe(true);
      expect(c.allow, name).toBeNull();
      expect(c.reject, name).toBeNull();
    }
  });

  it("断るの選択肢が一回だけの断るでなければ、そちらを使う。許可の選択肢が無ければ、断るだけ出す", () => {
    expect(choices("read", ["assets/a.png"], [always, never]).reject?.id).toBe("never");
    const only = choices("read", ["assets/a.png"], [always, no]);
    expect([only.allow, only.reject?.id, only.macOnly]).toEqual([null, "no", false]);
    // スマートフォンから選択可能な選択肢が 1 つも無い承認リクエストは Mac 専用（macOnly: true）とする
    expect(choices("read", ["assets/a.png"], [always]).macOnly).toBe(true);
  });

  it("承認の中身は、一行ずつの一覧にする（空の行は外す）", () => {
    expect(choices("read", ["assets/a.png"], undefined, "assets/a.png\n  assets/b.png \n\nassets/c.wav").lines).toEqual(["assets/a.png", "assets/b.png", "assets/c.wav"]);
    expect(choices("read", ["assets/a.png"]).lines).toEqual([]);
  });
});

describe("確認: 変わったファイルの並び", () => {
  const change = (path: string, kind: ChangedFile["kind"] = "modified", added = 1, removed = 0): ChangedFile => ({ path, kind, text: true, added, removed });

  it("シナリオの追加と変更はスマホで反映する。ほかは Mac で反映する（理由の種類つき）", () => {
    const rows = reviewRows(
      [change("scenario/start.lim", "modified", 4, 1), change("scenario/new.lim", "added", 9), change("scenario/old.lim", "deleted", 0, 5), change("liminalia.json"), change("plugins/x/commands.js"), change("assets/others/a.json")],
      "scenario",
    );
    expect(rows.map((r) => [r.path, r.phone])).toEqual([
      ["scenario/start.lim", true],
      ["scenario/new.lim", true],
      ["scenario/old.lim", false],
      ["liminalia.json", false],
      ["plugins/x/commands.js", false],
      ["assets/others/a.json", false],
    ]);
    expect(rows[0]).toMatchObject({ kind: "modified", added: 4, removed: 1 });
  });

  it("コードのファイルは、Mac でも反映しない（差分を見て自分で写す）。印を付ける", () => {
    const rows = reviewRows([change("plugins/x/commands.js"), change("ui/a.mjs"), change("x.ts"), change("liminalia.json")], "scenario");
    expect(rows.map((r) => r.code)).toEqual([true, true, true, false]);
  });
});

describe("最後の返事", () => {
  const task = (events: AgentEvent[]) => ({ events }) as Pick<AgentTaskView, "events">;

  it("出来事のいちばん後ろの、空でない返事を出す（前後の空白は外す）", () => {
    expect(lastMessage(task([{ type: "message", text: "一つ目" }, { type: "tool", id: "t", title: "x", status: "done" }, { type: "message", text: "  二つ目。\n" }, { type: "message", text: "   " }]))).toBe("二つ目。");
    expect(lastMessage(task([{ type: "status", text: "準備" }]))).toBe("");
    expect(lastMessage(task([]))).toBe("");
  });
});

describe("記録の差し替え", () => {
  const t = (id: string, updated: string) => ({ id, updated }) as AgentTaskView;

  it("同じ id の記録は差し替え、無ければ先頭に足す（一覧を作り直さない）", () => {
    const list = [t("a", "1"), t("b", "1")];
    expect(upsertTask(list, t("b", "2")).map((x) => `${x.id}${x.updated}`)).toEqual(["a1", "b2"]);
    expect(upsertTask(list, t("c", "1")).map((x) => x.id)).toEqual(["c", "a", "b"]);
    // 元の配列は破壊的に変更しない
    expect(list.map((x) => `${x.id}${x.updated}`)).toEqual(["a1", "b1"]);
  });

  it("持っている記録より古い記録は捨てる（答えの返事は、答えた時点の記録なので、仕事が進んだ知らせより遅れて届くことがある）。同じ時刻なら、届いたほうで差し替える", () => {
    const at = (id: string, updated: string, status: AgentTaskView["status"]) => ({ id, updated, status }) as AgentTaskView;
    const list = [at("a", "2026-11-29T02:00:00.100Z", "ready"), at("b", "2026-11-29T02:00:00.100Z", "running")];
    // 保持中のレコードより古いタイムスタンプのイベントは無視し、順序も内容も維持する
    const stale = upsertTask(list, at("a", "2026-11-29T02:00:00.050Z", "waiting"));
    expect(stale.map((x) => `${x.id}:${x.status}`)).toEqual(["a:ready", "b:running"]);
    // 同一または新しいタイムスタンプのイベントでレコードを更新する
    expect(upsertTask(list, at("a", "2026-11-29T02:00:00.100Z", "adopted")).map((x) => x.status)).toEqual(["adopted", "running"]);
    expect(upsertTask(list, at("b", "2026-11-29T02:00:00.200Z", "ready")).map((x) => x.status)).toEqual(["ready", "ready"]);
    // 未登録のタスク ID はタイムスタンプが古くても一覧へ追加する
    expect(upsertTask(list, at("c", "2026-11-29T01:00:00.000Z", "ready")).map((x) => x.id)).toEqual(["c", "a", "b"]);
  });
});

describe("記録の読み込みと、最中に届いた知らせの合わせ方", () => {
  const at = (id: string, updated: string, status: AgentTaskView["status"]) => ({ id, updated, status }) as AgentTaskView;

  it("同じ id は新しいほう、読み込みの返事に無い記録（最中に届いた新しい仕事）は先頭に残す。返事の並びは変えない", () => {
    const local = [at("new", "5", "waiting"), at("a", "5", "ready"), at("b", "1", "running")];
    const fetched = [at("a", "3", "waiting"), at("b", "4", "ready"), at("c", "2", "ready")];
    expect(mergeTasks(local, fetched).map((x) => `${x.id}:${x.updated}:${x.status}`)).toEqual(["new:5:waiting", "a:5:ready", "b:4:ready", "c:2:ready"]);
  });

  it("手元に無ければ、読み込みの返事のまま。読み込みの返事が空なら、手元の記録だけ", () => {
    const fetched = [at("a", "3", "ready"), at("b", "2", "ready")];
    expect(mergeTasks([], fetched)).toEqual(fetched);
    expect(mergeTasks([at("a", "1", "ready")], []).map((x) => x.id)).toEqual(["a"]);
  });
});

describe("承認待ちを知らせる文（画面に出るお知らせ。PC の依頼の画面と同じ文）", () => {
  const task = (over: Partial<AgentTaskView> = {}) => ({ id: "t1", prompt: "雨のシーンを直して", group: "g", agent: { id: "a", name: "Alpha", protocol: "acp" }, status: "waiting", events: [], changes: [], ...over }) as AgentTaskView;
  const who = (t: AgentTaskView) => t.agent.name;

  it("頼みの文は、一行目の頭だけ出す（長ければ切る）", () => {
    expect(shortPrompt("  雨のシーンを直して\n二行目")).toBe("雨のシーンを直して");
    expect(shortPrompt("あ".repeat(41))).toBe(`${"あ".repeat(40)}…`);
    expect(shortPrompt("あ".repeat(40))).toBe("あ".repeat(40));
    expect(shortPrompt("")).toBe("");
  });

  it("承認で求められていること（見出しと、中身の一行目）を出す。長ければ切る", () => {
    const ask = (detail?: string): AgentAlert & { kind: "approval" } => ({ kind: "approval", task: task({ events: [{ type: "approval", id: "a1", title: "scenario/start.lim に書く", ...(detail ? { detail } : {}), options: [] }] }), approval: "a1", title: "scenario/start.lim に書く" });
    expect(approvalText(ask("scenario/start.lim\nscenario/b.lim"))).toBe("scenario/start.lim に書く scenario/start.lim");
    expect(approvalText(ask())).toBe("scenario/start.lim に書く");
    expect(approvalText(ask("あ".repeat(100)))).toHaveLength(81);
    // 該当する承認イベントがタスク記録内に見つからない場合はタイトルのみを返す
    expect(approvalText({ kind: "approval", task: task(), approval: "zz", title: "見出し" })).toBe("見出し");
  });

  it("知らせの見出し: 承認待ち、終わった（変更あり、答えただけ、失敗）、組がそろった。案の名前は、渡した出し方を通す（目隠しは明かさない）", () => {
    const approval: AgentAlert = { kind: "approval", task: task(), approval: "a1", title: "x" };
    expect(alertHead(approval, who)).toBe("Alpha が承認待ちです");
    expect(alertHead(approval, () => "案 1")).toBe("案 1 が承認待ちです");
    const done = (...tasks: AgentTaskView[]): AgentAlert => ({ kind: "done", group: "g", tasks });
    expect(alertHead(done(task({ status: "ready", changes: [{ path: "a.lim", kind: "modified", text: true, added: 1, removed: 0 }] })), who)).toBe("Alpha の作業が完了しました");
    expect(alertHead(done(task({ status: "ready" })), who)).toBe("Alpha が回答しました");
    expect(alertHead(done(task({ status: "failed" })), who)).toBe("Alpha が失敗しました");
    expect(alertHead(done(task({ status: "ready" }), task({ id: "t2", status: "ready" })), who)).toBe("2 案が完了しました");
    expect(alertHead(done(task({ status: "ready" }), task({ id: "t2", status: "failed" })), who)).toBe("2 案が完了しました（1 案失敗）");
  });

  it("下の帯の「その他」に付ける丸: 承認待ちの仕事の数と、見ていないあいだに終わった頼みの数の合計。見ている間と、0 のときは出さない", () => {
    expect(phoneBadgeText(0, 0, false)).toBe("");
    expect(phoneBadgeText(2, 1, false)).toBe("3");
    expect(phoneBadgeText(0, 1, false)).toBe("1");
    expect(phoneBadgeText(2, 1, true)).toBe("");
  });
});
