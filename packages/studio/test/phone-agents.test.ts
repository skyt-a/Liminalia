import { describe, expect, it } from "vitest";
import { serverSource } from "./server-routes.ts";
import type { ApprovalKind, ApprovalOption, ChangedFile, TaskRecord } from "@liminalia/editor/agent-types";
import { STUDIO_API } from "../src/protocol.ts";
import { PHONE_AGENT_ROUTES, PHONE_APPROVAL_KINDS, PHONE_TASK_ACTIONS, insideWorkcopy, isAgentsPath, phoneActions, planMemberIds, phoneAdoptable, phoneAgentsAllowed, phoneCanAnswer, phoneCanSeeFile, phoneOption, phoneOptions } from "../src/phone-agents.ts";

/**
 * LAN 共有プロキシ経由で接続したスマートフォンに許可する AI エージェント API ルートと権限判定（src/phone-agents.ts）のテスト。
 * 相談や依頼の開始もプロキシ経由で許可し、共通 API ボディの制限は studio-phone-agents.test.ts で検証する。
 * オリジン境界ガード（packages/cli/src/origin-split.ts）はこのモジュールの判定関数のみを参照し、未許可ルートをすべて遮断する。
 */

const route = (method: string, path: string) => `${method} ${path}`;

describe("許可表: 通す口と通さない口", () => {
  const open = PHONE_AGENT_ROUTES.filter((r) => r.open);
  const closed = PHONE_AGENT_ROUTES.filter((r) => !r.open);

  it("通す口はスマホ専用の口に加え、AI 相談・依頼・差分・AI テストプレイの口を通す", () => {
    const allowed = [
      "GET /agents/phone/tasks",
      "GET /agents/phone/diff",
      "POST /agents/phone/answer",
      "POST /agents/phone/cancel",
      "POST /agents/phone/adopt",
      "POST /agents/phone/discard",
      "GET /agents",
      "GET /agents/options",
      "GET /agents/diff",
      "POST /agents/tasks",
      "POST /agents/consult",
      "POST /agents/character/reach",
      "POST /agents/task",
      "POST /agents/adopt/undo",
      "GET /agents/playtests",
      "GET /agents/playtests/run",
      "GET /agents/playtests/scene",
      "POST /agents/playtests/start",
      "POST /agents/playtests/resume",
      "POST /agents/playtests/pause",
      "POST /agents/playtests/unpause",
      "POST /agents/playtests/cancel",
      "POST /agents/playtests/ignore",
      "POST /agents/playtests/remove",
      "POST /agents/playtests/evaluate",
      "POST /agents/playtests/chat",
      "POST /agents/playtests/chat/reset",
    ];
    expect(open.map((r) => route(r.method, r.path)).sort()).toEqual(allowed.sort());
    for (const r of open) expect(phoneAgentsAllowed(r.method, `${STUDIO_API}${r.path}`), route(r.method, r.path)).toBe(true);
  });

  it("ローカルコマンド登録・Finder 表示・外部ファイル添付・定期実行・計画・素材操作などは引き続き通さない", () => {
    const denied = [
      "GET /agents/draft",
      "GET /agents/draft-image",
      "GET /agents/character-knowledge",
      "POST /agents/character-knowledge",
      "GET /agents/lore-harvest",
      "POST /agents/lore-harvest/run",
      "POST /agents/lore-harvest/ignore",
      "POST /agents/lore-harvest/apply",
      "POST /agents/play",
      "GET /agents/map",
      "GET /agents/pauses",
      "POST /agents/resume",
      "POST /agents/local",
      "POST /agents/local/remove",
      "GET /agents/preface",
      "GET /agents/reference-info",
      "POST /agents/attachments",
      "GET /agents/storage",
      "POST /agents/storage",
      "GET /agents/notice",
      "POST /agents/notice",
      "POST /agents/routines/approval",
      "GET /agents/routines",
      "POST /agents/routines/run",
      "POST /agents/routines/ignore",
      "GET /agents/assets",
      "GET /agents/assets/file",
      "POST /agents/assets/adopt",
      "POST /agents/assets/restore",
      "POST /agents/reveal",
      "POST /agents/plan",
      "POST /agents/plan/update",
      "POST /agents/plan/start",
      "POST /agents/plan/stop",
      "POST /agents/plan/retry",
    ];
    expect(closed.map((r) => route(r.method, r.path)).sort()).toEqual(denied.sort());
    for (const r of closed) expect(phoneAgentsAllowed(r.method, `${STUDIO_API}${r.path}`), route(r.method, r.path)).toBe(false);
  });

  it("ホスト側のコマンド登録やローカルファイル操作の口は通さない", () => {
    expect(phoneAgentsAllowed("POST", `${STUDIO_API}/agents/local`)).toBe(false);
    expect(phoneAgentsAllowed("POST", `${STUDIO_API}/agents/reveal`)).toBe(false);
    expect(phoneAgentsAllowed("POST", `${STUDIO_API}/agents/attachments`)).toBe(false);
  });

  it("通す口でも、method が違えば通さない（HEAD、PUT、DELETE、小文字も）", () => {
    for (const r of open) {
      const other = r.method === "GET" ? "POST" : "GET";
      for (const method of [other, "HEAD", "PUT", "DELETE", "PATCH", "OPTIONS", r.method.toLowerCase(), ""]) {
        expect(phoneAgentsAllowed(method, `${STUDIO_API}${r.path}`), `${method} ${r.path}`).toBe(false);
      }
    }
  });

  it("書いていない口は、断る側に倒れる（完全一致だけ。前方一致、末尾の斜線、二重の斜線、大文字、ドットの区間、問い合わせの文字列つきも通さない）", () => {
    const base = `${STUDIO_API}/agents/phone/answer`;
    for (const path of [
      `${STUDIO_API}/agents/new-route`,
      `${STUDIO_API}/agents/phone`,
      `${STUDIO_API}/agents/phone/`,
      `${STUDIO_API}/agents/phone/answer/`,
      `${STUDIO_API}/agents/phone/answer/x`,
      `${STUDIO_API}/agents/phone/answers`,
      `${STUDIO_API}/agents/phone/unknown`,
      `${STUDIO_API}/agents/phone//answer`,
      `${STUDIO_API}//agents/phone/answer`,
      `${STUDIO_API}/agents/PHONE/answer`,
      `${STUDIO_API}/AGENTS/phone/answer`,
      `${STUDIO_API}/agents/phone/../task`,
      `${STUDIO_API}/agents/./phone/answer`,
      `${STUDIO_API}/agents/phone/answer?x=1`,
      `${STUDIO_API}/agents/phone/answer#x`,
      `${STUDIO_API}/agents/%70hone/answer`,
      `${STUDIO_API}/agents/phone/answer%2F`,
      `${base} `,
      `/agents/phone/answer`,
      `${STUDIO_API}/agentsx`,
      `${STUDIO_API}/agents/tasks/`,
      `${STUDIO_API}/agents/task/`,
      "",
    ]) {
      expect(phoneAgentsAllowed("POST", path), path).toBe(false);
      expect(phoneAgentsAllowed("GET", path), path).toBe(false);
    }
  });

  it("AI の口の範囲は、制作画面の API の agents の下（それ以外は、この表の外）", () => {
    expect(isAgentsPath(`${STUDIO_API}/agents`)).toBe(true);
    expect(isAgentsPath(`${STUDIO_API}/agents/phone/tasks`)).toBe(true);
    expect(isAgentsPath(`${STUDIO_API}/agentsx`)).toBe(true);
    expect(isAgentsPath(`${STUDIO_API}/project`)).toBe(false);
    expect(isAgentsPath(`${STUDIO_API}/plugin/agents`)).toBe(false);
    expect(isAgentsPath("/agents")).toBe(false);
    // AI エージェント以外のエンドポイントは phoneAgentsAllowed では許可しない（他カテゴリのルートはオリジン境界ガード側の別規則で判定する）
    expect(phoneAgentsAllowed("GET", `${STUDIO_API}/project`)).toBe(false);
  });

  it("どの行にも、通す理由か通さない理由が書いてある", () => {
    for (const r of PHONE_AGENT_ROUTES) expect(r.why.length, route(r.method, r.path)).toBeGreaterThan(8);
    for (const [action, a] of Object.entries(PHONE_TASK_ACTIONS)) expect(a.why.length, action).toBeGreaterThan(8);
  });
});

describe("許可表は、開発サーバーの口の一覧と合っている（口が増えたら、ここに書かないと落ちる）", () => {
  const cases = [...serverSource.matchAll(/case "(GET|POST|PUT|DELETE|PATCH|HEAD) (\/agents[^"]*)":/g)].map((m) => route(m[1]!, m[2]!));

  it("開発サーバーにある AI の口は、すべて許可表に（通す、通さないのどちらかで）載っている", () => {
    expect(cases.length).toBeGreaterThanOrEqual(12);
    const listed = new Set(PHONE_AGENT_ROUTES.map((r) => route(r.method, r.path)));
    expect(cases.filter((c) => !listed.has(c)), "許可表に無い口です。スマホに開けるか、開けないかを、理由とともに PHONE_AGENT_ROUTES に書いてください").toEqual([]);
  });

  it("許可表の行は、開発サーバーに実際にある口だけ（消えた口の行を残さない）", () => {
    const here = new Set(cases);
    expect(PHONE_AGENT_ROUTES.map((r) => route(r.method, r.path)).filter((c) => !here.has(c))).toEqual([]);
  });

  it("本文の action で分かれる口（POST /agents/task）の action は、すべて表に載っている", () => {
    const start = serverSource.indexOf('case "POST /agents/task": {');
    const end = serverSource.indexOf('case "GET /agents/draft"', start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const actions = [...serverSource.slice(start, end).matchAll(/^[ \t]*case "([\w-]+)":/gm)].map((m) => m[1]!);
    expect(actions.length).toBeGreaterThanOrEqual(8);
    expect(actions.sort()).toEqual(Object.keys(PHONE_TASK_ACTIONS).sort());
  });

  it("中継に開く action は許可した口を指し、PC 専用の action は null", () => {
    const openPaths = new Set(PHONE_AGENT_ROUTES.filter((r) => r.open).map((r) => r.path));
    for (const [action, a] of Object.entries(PHONE_TASK_ACTIONS)) {
      if (a.phone !== null) expect(openPaths.has(a.phone), action).toBe(true);
    }
    for (const action of ["follow-up", "remove", "applied"]) expect(PHONE_TASK_ACTIONS[action]?.phone, action).toBe("/agents/task");
    for (const action of ["recheck", "rule-remove", "set-approval"]) expect(PHONE_TASK_ACTIONS[action]?.phone, action).toBeNull();
    for (const action of ["answer", "cancel", "adopt", "discard"]) expect(PHONE_TASK_ACTIONS[action]?.phone, action).not.toBeNull();
  });

  it("スマホ専用の口は、開発サーバーの中に実際にある（通す口と、口の中身が合っている）", () => {
    for (const r of PHONE_AGENT_ROUTES.filter((x) => x.open)) expect(cases).toContain(route(r.method, r.path));
  });
});

describe("承認: スマホで答えてよいもの（触るファイルが分かり、作業コピーの中にあるものだけ）", () => {
  const options: ApprovalOption[] = [
    { id: "ok", name: "Allow", kind: "allow_once" },
    { id: "always", name: "Allow always", kind: "allow_always" },
    { id: "no", name: "Reject", kind: "reject_once" },
    { id: "never", name: "Reject always", kind: "reject_always" },
  ];
  const WORK = "/store/work/abc";
  const ctx = { workcopy: WORK, scenario: "scenario" };
  const ask = (kind?: ApprovalKind, paths?: string[]) => ({ id: "a1", title: "x", options, ...(kind ? { kind } : {}), ...(paths ? { paths } : {}) });
  const can = (kind: ApprovalKind | undefined, paths?: string[], c: typeof ctx | null = ctx) => phoneCanAnswer(ask(kind, paths), c);

  it("答えられる種類は、ファイルの編集と、ファイルの読み取りだけ", () => {
    expect([...PHONE_APPROVAL_KINDS]).toEqual(["edit", "read"]);
  });

  it("ファイルの編集は、書く先がすべて、作業コピーのシナリオのフォルダの .lim のときだけ答えられる", () => {
    expect(can("edit", ["scenario/start.lim"])).toBe(true);
    expect(can("edit", [`${WORK}/scenario/start.lim`])).toBe(true);
    expect(can("edit", ["scenario/part1/a.lim", `${WORK}/scenario/b.lim`])).toBe(true);
    expect(can("edit", ["./scenario/../scenario/a.lim"])).toBe(true);
    // 設定ファイル、プラグイン、UI テンプレートや CSS やスクリプト、アセット（シンボリックリンクを含む場合あり）などシナリオ以外の編集は Mac 側での承認を必須とする
    for (const path of ["liminalia.json", "cast.json", "plugins/x/commands.js", "ui/title.html", "ui/main.css", "assets/backgrounds/a.png", "assets/others/a.lim", "package.json", ".mcp.json", "scenario/notes.txt", "scenario/start.LIM", "scenario", "scenarioX/a.lim", "start.lim"]) {
      expect(can("edit", [path]), path).toBe(false);
    }
    // 対象パスに 1 つでも許可範囲外のファイルが含まれていればスマートフォンからは承認できない
    expect(can("edit", ["scenario/a.lim", "liminalia.json"])).toBe(false);
    expect(can("edit", ["scenario/a.lim", "/etc/hosts"])).toBe(false);
  });

  it("ファイルの読み取りは、読む先がすべて、作業コピーの中のときだけ答えられる（素材、設定、シナリオ）", () => {
    for (const path of ["assets/backgrounds/morning.png", `${WORK}/assets/se/bell.wav`, "liminalia.json", "scenario", ".", `${WORK}`]) expect(can("read", [path]), path).toBe(true);
    expect(can("read", ["assets/a.png", "assets/b.png", "assets/c.wav"])).toBe(true);
    // 作業コピー外のパス（SSH キー、ホームディレクトリ、別タスクの作業コピー、別プロジェクトなど）の読み取りは Mac 側での承認を必須とする
    for (const path of ["/etc/hosts", "/Users/me/.ssh/id_ed25519", "/store/work/abc2/scenario/a.lim", "/store/work", "/store", "../x", "scenario/../../abc2/a.lim", "~/.zshrc", "~", "$HOME/.zshrc", "C:\\Users\\me\\.ssh\\id_rsa", "\\\\server\\share\\a", "C:other", "", "a\0b"]) {
      expect(can("read", [path]), JSON.stringify(path)).toBe(false);
    }
    expect(can("read", ["assets/a.png", "/etc/hosts"])).toBe(false);
  });

  it("触るファイルが分からない（無い、空）承認は、編集も読み取りも答えさせない", () => {
    expect(can("edit")).toBe(false);
    expect(can("read")).toBe(false);
    expect(can("edit", [])).toBe(false);
    expect(can("read", [])).toBe(false);
  });

  it("コマンドの実行、そのほかの道具、種類の無い承認は、触るファイルが作業コピーの中に見えても答えさせない", () => {
    for (const kind of ["command", "tool", undefined] as const) expect(can(kind, ["scenario/start.lim"]), String(kind)).toBe(false);
    // コマンド実行、汎用ツール呼び出し、種別不明（将来の未知種別を含む）の承認リクエストは対象パスが作業コピー内でも許可しない
    expect(phoneCanAnswer({ kind: "network" as never, paths: ["scenario/a.lim"] }, ctx)).toBe(false);
  });

  it("作業コピーの場所が分からなければ、答えさせない（作業コピーの無い仕事）。シナリオのフォルダが作品の直下なら、編集は答えさせない", () => {
    expect(can("edit", ["scenario/a.lim"], null)).toBe(false);
    expect(can("read", ["assets/a.png"], null)).toBe(false);
    expect(can("edit", ["a.lim"], { workcopy: WORK, scenario: "" })).toBe(false);
    // 作業コピーのパスが相対パス、親ディレクトリ参照を含む不正パス、またはルート直下の場合は拒否する
    expect(can("read", ["assets/a.png"], { workcopy: "store/work/abc", scenario: "scenario" })).toBe(false);
    expect(can("read", ["assets/a.png"], { workcopy: "/../abc", scenario: "scenario" })).toBe(false);
    expect(can("read", ["assets/a.png"], { workcopy: "/", scenario: "scenario" })).toBe(false);
  });

  it("Windows の書き方（円記号、ドライブ）も、同じ決まりで見る", () => {
    const win = { workcopy: "C:\\Users\\me\\store\\work\\abc", scenario: "scenario" };
    expect(can("edit", ["scenario\\start.lim"], win)).toBe(true);
    expect(can("edit", ["C:\\Users\\me\\store\\work\\abc\\scenario\\start.lim"], win)).toBe(true);
    expect(can("edit", ["C:\\Users\\me\\store\\work\\abc\\liminalia.json"], win)).toBe(false);
    expect(can("read", ["D:\\work\\abc\\assets\\a.png"], win)).toBe(false);
    expect(can("read", ["C:\\Users\\me\\store\\work\\abc2\\assets\\a.png"], win)).toBe(false);
  });

  it("作業コピーの中の場所は、道をさかのぼる書き方を直してから見る", () => {
    expect(insideWorkcopy(WORK, "scenario/start.lim")).toEqual(["scenario", "start.lim"]);
    expect(insideWorkcopy(WORK, `${WORK}/scenario//start.lim`)).toEqual(["scenario", "start.lim"]);
    expect(insideWorkcopy(WORK, "../abc/scenario/a.lim")).toEqual(["scenario", "a.lim"]);
    expect(insideWorkcopy(WORK, `${WORK}/a/../b`)).toEqual(["b"]);
    expect(insideWorkcopy(WORK, "..")).toBeNull();
    expect(insideWorkcopy(WORK, `${WORK}/..`)).toBeNull();
    expect(insideWorkcopy(WORK, `${WORK}-x/a`)).toBeNull();
    expect(insideWorkcopy(WORK, `${WORK}/scenario/../../abc2/a`)).toBeNull();
  });

  it("答えは、許可は一回だけ、断るは二種類とも。この依頼の間は許可（以後は尋ねない許可）は出さない", () => {
    expect(phoneOptions(ask("edit", ["scenario/a.lim"]), ctx).map((o) => o.id)).toEqual(["ok", "no", "never"]);
    expect(phoneOption(ask("edit", ["scenario/a.lim"]), "ok", ctx)?.kind).toBe("allow_once");
    expect(phoneOption(ask("edit", ["scenario/a.lim"]), "no", ctx)?.kind).toBe("reject_once");
    expect(phoneOption(ask("edit", ["scenario/a.lim"]), "never", ctx)?.kind).toBe("reject_always");
    expect(phoneOption(ask("edit", ["scenario/a.lim"]), "always", ctx)).toBeNull();
    expect(phoneOption(ask("edit", ["scenario/a.lim"]), "nothing", ctx)).toBeNull();
    expect(phoneOption(ask("edit", ["scenario/a.lim"]), "", ctx)).toBeNull();
    expect(phoneOptions(ask("read", ["assets/a.png"]), ctx).map((o) => o.id)).toEqual(["ok", "no", "never"]);
  });

  it("答えさせない承認には、どの答えも無い（画面は押せない状態にし、サーバーも断る）", () => {
    for (const a of [ask("command", ["scenario/a.lim"]), ask("tool", ["assets/a.png"]), ask(), ask("edit", ["liminalia.json"]), ask("read", ["/etc/hosts"]), ask("edit")]) {
      expect(phoneOptions(a, ctx)).toEqual([]);
      expect(phoneOption(a, "ok", ctx)).toBeNull();
    }
  });

  it("エージェントが許可の選択肢を出さない承認は、断るだけ答えられる", () => {
    const onlyAlways: typeof options = [{ id: "always", name: "Allow always", kind: "allow_always" }, { id: "no", name: "Reject", kind: "reject_once" }];
    expect(phoneOptions({ ...ask("read", ["assets/a.png"]), options: onlyAlways }, ctx).map((o) => o.id)).toEqual(["no"]);
  });
});

describe("反映: スマホで反映してよい変更（シナリオの .lim の追加と変更だけ）", () => {
  const change = (path: string, kind: ChangedFile["kind"] = "modified"): ChangedFile => ({ path, kind, text: true, added: 1, removed: 0 });

  it("シナリオのフォルダの .lim の追加と変更だけ選ぶ。ほかは、Mac で反映する分に残す", () => {
    const r = phoneAdoptable(
      [
        change("scenario/start.lim"),
        change("scenario/part1/a.lim", "added"),
        change("scenario/old.lim", "deleted"),
        change("cast.json"),
        change("liminalia.json"),
        change("package.json"),
        change("plugins/x/commands.js"),
        change("ui/title.html"),
        change(".mcp.json"),
        change("scenario/notes.txt"),
        change("scenarioX/a.lim"),
        change("assets/others/a.lim"),
      ],
      "scenario",
    );
    expect(r.paths).toEqual(["scenario/start.lim", "scenario/part1/a.lim"]);
    expect(r.rest).toEqual(["scenario/old.lim", "cast.json", "liminalia.json", "package.json", "plugins/x/commands.js", "ui/title.html", ".mcp.json", "scenario/notes.txt", "scenarioX/a.lim", "assets/others/a.lim"]);
  });

  it("シナリオのフォルダが別の場所のプロジェクトでも、その場所の .lim だけ", () => {
    const r = phoneAdoptable([change("story/ja/start.lim"), change("scenario/start.lim"), change("story/ja/data.json")], "story/ja");
    expect(r.paths).toEqual(["story/ja/start.lim"]);
    expect(r.rest).toEqual(["scenario/start.lim", "story/ja/data.json"]);
  });

  it("道をさかのぼる名前や、絶対パスの名前は、シナリオの .lim として扱わない", () => {
    const r = phoneAdoptable([change("scenario/../liminalia.lim"), change("scenario/a/../../x.lim"), change("/etc/x.lim"), change("scenario\\start.lim"), change("scenario/start.LIM")], "scenario");
    expect(r.paths).toEqual([]);
    expect(r.rest.length).toBe(5);
  });

  it("変更が無ければ、何も選ばない", () => {
    expect(phoneAdoptable([], "scenario")).toEqual({ paths: [], rest: [] });
  });
});

describe("差分: その仕事の変更に載っているファイルだけ", () => {
  const task = { changes: [{ path: "scenario/start.lim", kind: "modified", text: true, added: 1, removed: 0 }] } as Pick<TaskRecord, "changes">;

  it("変更に載っていないファイルは、プロジェクトの中でも読ませない", () => {
    expect(phoneCanSeeFile(task, "scenario/start.lim")).toBe(true);
    expect(phoneCanSeeFile(task, "liminalia.json")).toBe(false);
    expect(phoneCanSeeFile(task, ".env")).toBe(false);
    expect(phoneCanSeeFile(task, "scenario/start.lim/../../.env")).toBe(false);
    expect(phoneCanSeeFile(task, "")).toBe(false);
    expect(phoneCanSeeFile({ changes: [] }, "scenario/start.lim")).toBe(false);
  });
});

describe("操作: その仕事に、スマホでできること（画面のボタンと、サーバーの口が同じ決まりを読む）", () => {
  const change = (path: string, kind: ChangedFile["kind"] = "modified"): ChangedFile => ({ path, kind, text: true, added: 1, removed: 0 });
  const copy = { kind: "copy", path: "/store/work/x" } as const;
  const ready = { status: "ready", workcopy: copy, changes: [change("scenario/start.lim")] } as Pick<TaskRecord, "status" | "stage" | "workcopy" | "changes" | "adopted">;
  const can = (task: typeof ready) => phoneActions(task, "scenario");

  it("確認待ちで、スマホで反映できる変更があれば、反映と案の破棄ができる。止めることはできない", () => {
    expect(can(ready)).toEqual({ cancel: false, discard: true, adopt: true });
  });

  it("動いている仕事（準備中、作業中、承認待ち、チェック中）は、止められるだけ", () => {
    for (const status of ["preparing", "running", "waiting", "checking"] as const) expect(can({ ...ready, status }), status).toEqual({ cancel: true, discard: false, adopt: false });
  });

  it("失敗した仕事と止めた仕事は、案の破棄だけできる", () => {
    for (const status of ["failed", "cancelled"] as const) expect(can({ ...ready, status }), status).toEqual({ cancel: false, discard: true, adopt: false });
  });

  it("反映できる変更を全部反映したら、もう反映できない（残りの変更が Mac に残っていても）", () => {
    const rest = { ...ready, changes: [change("scenario/start.lim"), change("liminalia.json")] };
    expect(can(rest).adopt).toBe(true);
    expect(can({ ...rest, adopted: { written: ["scenario/start.lim"], conflicts: [], merged: [] } }).adopt).toBe(false);
    // 競合により未書き込みとなったファイルが残っているタスクは引き続き反映操作を実行できる
    expect(can({ ...rest, adopted: { written: [], conflicts: ["scenario/start.lim"], merged: [] } }).adopt).toBe(true);
  });

  it("スマホで反映できる変更が無い（設定だけ、消したシナリオだけ、変更なし）仕事は、反映できない", () => {
    expect(can({ ...ready, changes: [change("liminalia.json")] }).adopt).toBe(false);
    expect(can({ ...ready, changes: [change("scenario/old.lim", "deleted")] }).adopt).toBe(false);
    expect(can({ ...ready, changes: [] }).adopt).toBe(false);
  });

  it("反映したあと、案の破棄をしたあと（作業コピーが無い）は、反映も破棄もできない", () => {
    expect(can({ ...ready, status: "adopted" })).toEqual({ cancel: false, discard: true, adopt: false });
    expect(can({ ...ready, status: "discarded", workcopy: null })).toEqual({ cancel: false, discard: false, adopt: false });
    expect(can({ ...ready, workcopy: null }).adopt).toBe(false);
  });

  it("相談の記録は読むだけ。動いている間に止められるだけ", () => {
    const consult = { ...ready, stage: "consult", workcopy: null, changes: [] } as typeof ready;
    expect(can(consult)).toEqual({ cancel: false, discard: false, adopt: false });
    expect(can({ ...consult, status: "running" })).toEqual({ cancel: true, discard: false, adopt: false });
  });

  it("計画の親と子は、どの状態でも、スマホでは止める、反映、破棄ができない（承認に答えるだけ。まとめ直しで lim gate が動くため）", () => {
    for (const status of ["preparing", "running", "waiting", "checking", "ready", "failed", "cancelled", "adopted"] as const) {
      expect(phoneActions({ ...ready, status }, "scenario", true), status).toEqual({ cancel: false, discard: false, adopt: false });
    }
    // 分割実行（計画タスク）でない通常タスクでは従来どおり破棄と反映を許可する
    expect(phoneActions(ready, "scenario", false)).toEqual({ cancel: false, discard: true, adopt: true });
  });
});

describe("計画の親と子を見分ける（TaskManager の parentOf と同じ見分け方）", () => {
  const plan = (group: string) => ({ phase: "running", jobs: [], parallel: 2, group }) as unknown as NonNullable<TaskRecord["plan"]>;
  const rec = (id: string, extra: Partial<Pick<TaskRecord, "thread" | "group" | "plan">>) => ({ id, group: id, ...extra }) as Pick<TaskRecord, "id" | "thread" | "group" | "plan">;

  it("親は plan を持つ記録。子は、親と同じ thread を持ち、親の plan.group と同じ group に並ぶ記録", () => {
    const parent = rec("p", { plan: plan("g1") });
    const child1 = rec("c1", { thread: "p", group: "g1" });
    const child2 = rec("c2", { thread: "p", group: "g1" });
    expect([...planMemberIds([parent, child1, child2])].sort()).toEqual(["c1", "c2", "p"]);
  });

  it("同じ thread でも group が違う記録（続けて頼んだ別の組）と、ふつうの依頼は入らない", () => {
    const parent = rec("p", { plan: plan("g1") });
    const other = rec("o", { thread: "p", group: "g2" });
    const plain = rec("x", {});
    const stranger = rec("s", { thread: "q", group: "g1" });
    expect([...planMemberIds([parent, other, plain, stranger])]).toEqual(["p"]);
    expect(planMemberIds([plain, stranger]).size).toBe(0);
  });

  it("親が一覧に無ければ（子だけを渡したとき）、子とは見分けない", () => {
    expect(planMemberIds([rec("c1", { thread: "p", group: "g1" })]).size).toBe(0);
  });
});
