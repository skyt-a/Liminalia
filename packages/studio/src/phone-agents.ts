import { threadOf, type ApprovalKind, type ApprovalOption, type ChangedFile, type TaskRecord } from "@liminalia/editor/agent-types";
import { STUDIO_API } from "@liminalia/editor/protocol";

/**
 * LAN 接続およびリモート中継（Relay）経由のスマホ版に公開する AI エンドポイント定義。
 * HTTP メソッドとパスの完全一致で判定し、共有エンドポイントではさらにサーバー側で操作種別・承認種別・反映対象ファイルを検証する。
 */

export interface PhoneAgentRoute {
  method: "GET" | "POST";
  /** STUDIO_API からの相対パス。 */
  path: string;
  /** スマホ（中継経由のリクエスト）に公開するか。 */
  open: boolean;
  /** 公開または非公開とする理由。 */
  why: string;
}

/** 開発サーバー（server/index.ts）上の全 AI エンドポイント一覧。エンドポイント追加時は必ずここへ公開可否を登録する（未登録だとテストが失敗する）。 */
export const PHONE_AGENT_ROUTES: readonly PhoneAgentRoute[] = [
  // ---- スマホ専用エンドポイント（server/phone-agents.ts）。ハンドラ内でスマホ向けの制約を強制する ----
  { method: "GET", path: "/agents/phone/tasks", open: true, why: "依頼の一覧と状態を読む。記録だけを返し、エージェントの一覧（手元のコマンドの置き場所）は返さず、外の Registry にも問い合わせない。記録は、開発サーバーの知らせ（agent-task）でもスマホへ届いている" },
  { method: "GET", path: "/agents/phone/diff", open: true, why: "変更の確認。その仕事の変更に載っているファイルの、元と今と案の中身だけを返す。プロジェクトの中のほかのファイルは返さない" },
  { method: "POST", path: "/agents/phone/answer", open: true, why: "承認への答え。作業コピーの読み取りとシナリオの編集だけ、一回の許可か断るだけ答えられる。コマンドの実行（と種類の無い承認）は Mac で答える。以後は尋ねない許可（この依頼の間は許可）は出さない" },
  { method: "POST", path: "/agents/phone/cancel", open: true, why: "動いている仕事を止める。止めるだけで、何も起動しない" },
  { method: "POST", path: "/agents/phone/adopt", open: true, why: "反映。サーバーが、シナリオ（.lim）の追加と変更だけを選んで反映する（本文の paths は読まない）。設定やプラグインなど、コードの実行につながるファイルは Mac で反映する" },
  { method: "POST", path: "/agents/phone/discard", open: true, why: "案の破棄（作業コピーを消す。記録は残る）。エージェントは起動しない。作業コピーが git の worktree のときだけ、決まった git の操作（worktree remove と prune）を動かす。コマンドも引数も、スマホからは来ない（作業コピーの場所は記録が持つ）" },
  // ---- スマホからの AI 相談・依頼・AI テストプレイ（LAN 接続のスマホ UI からデスクトップ版 Studio と同等に利用可能） ----
  { method: "GET", path: "/agents", open: true, why: "LAN 接続スマホでスタジオ同等の AI 相談・依頼・AI テストプレイを使うため、利用可能なエージェント一覧と依頼一覧を取得する" },
  { method: "GET", path: "/agents/options", open: true, why: "LAN 接続スマホでエージェントのモデルや推論レベルなどの選択肢を表示する" },
  { method: "GET", path: "/agents/diff", open: true, why: "LAN 接続スマホのシナリオ上で AI の変更差分をインライン表示する" },
  { method: "POST", path: "/agents/tasks", open: true, why: "LAN 接続スマホから AI へシナリオ執筆・編集を依頼する" },
  { method: "POST", path: "/agents/consult", open: true, why: "LAN 接続スマホからシナリオ行の AI 相談・クイック操作を実行する" },
  { method: "POST", path: "/agents/character/reach", open: true, why: "LAN 接続スマホからキャラクターに聞く際の到達行を確認する" },
  { method: "GET", path: "/agents/character-knowledge", open: false, why: "本文の複数ルートを分析した記録は PC の確認画面で扱う" },
  { method: "POST", path: "/agents/character-knowledge", open: false, why: "複数ルートの比較は PC の確認画面からだけ実行する" },
  { method: "POST", path: "/agents/task", open: true, why: "LAN 接続スマホから依頼の承認・反映・破棄・中止・追加相談・削除を行う" },
  { method: "POST", path: "/agents/adopt/undo", open: true, why: "LAN 接続スマホから直前の AI 反映を元に戻す" },
  { method: "GET", path: "/agents/playtests", open: true, why: "LAN 接続スマホから AI でテストプレイの履歴一覧を読む" },
  { method: "GET", path: "/agents/playtests/run", open: true, why: "LAN 接続スマホから AI でテストプレイの記録・反応・評価を読む" },
  { method: "GET", path: "/agents/playtests/scene", open: true, why: "LAN 接続スマホから AI テストプレイの該当ページの舞台控えを読む" },
  { method: "POST", path: "/agents/playtests/start", open: true, why: "LAN 接続スマホから AI でテストプレイを開始する" },
  { method: "POST", path: "/agents/playtests/resume", open: true, why: "LAN 接続スマホから中断した AI でテストプレイを再開する" },
  { method: "POST", path: "/agents/playtests/pause", open: true, why: "LAN 接続スマホから実行中の AI でテストプレイを一時停止する" },
  { method: "POST", path: "/agents/playtests/unpause", open: true, why: "LAN 接続スマホから一時停止中の AI でテストプレイを再開する" },
  { method: "POST", path: "/agents/playtests/cancel", open: true, why: "LAN 接続スマホから実行中の AI でテストプレイを中止する" },
  { method: "POST", path: "/agents/playtests/ignore", open: true, why: "LAN 接続スマホから AI でテストプレイの指摘を無視する" },
  { method: "POST", path: "/agents/playtests/remove", open: true, why: "LAN 接続スマホから AI でテストプレイの記録を削除する" },
  { method: "POST", path: "/agents/playtests/evaluate", open: true, why: "LAN 接続スマホから AI シナリオ多観点評価を実行する" },
  { method: "POST", path: "/agents/playtests/chat", open: true, why: "LAN 接続スマホからテストプレイ後の AI 読者とチャットする" },
  { method: "POST", path: "/agents/playtests/chat/reset", open: true, why: "LAN 接続スマホからテストプレイ後の AI 読者チャットをリセットする" },
  // ---- 非公開エンドポイント（ローカル PC の Studio からのみ利用可能） ----
  { method: "GET", path: "/agents/draft-image", open: false, why: "PC で案をテストプレイするときに作業コピーの画像を読む口" },
  { method: "GET", path: "/agents/draft", open: false, why: "案のシナリオを読む口で、案で遊ぶ画面（PC の制作画面）が使う。スマホに、案で遊ぶ画面は無い" },
  { method: "POST", path: "/agents/play", open: false, why: "案の作業コピーで「ここからテストプレイ」のセーブを作る口。PC の制作画面の確認カードと素材確認が使い、スマホに案で遊ぶ画面は無い" },
  { method: "GET", path: "/agents/map", open: false, why: "案の作業コピーのシナリオから作った地図（案が足した、消したシーンと移り方）。フローチャート（PC の制作画面）が使う。スマホにフローチャートの画面は無い" },
  { method: "GET", path: "/agents/pauses", open: false, why: "プロジェクトをまたぐ利用制限の確認は PC の設定だけで行う" },
  { method: "POST", path: "/agents/resume", open: false, why: "アカウントの利用制限による停止の解除は PC の設定だけで行う" },
  { method: "POST", path: "/agents/local", open: false, why: "手元のコマンドをエージェントとして登録する。任意のコマンドの実行に届く" },
  { method: "POST", path: "/agents/local/remove", open: false, why: "登録した手元のコマンドを外す（登録の一覧のファイルを書き換える）。登録する口と対で、この機械の制作画面からだけにする" },
  { method: "GET", path: "/agents/preface", open: false, why: "AI に渡る前置きの全文（プロジェクトの指示が入る）。設定の画面の「全文を見る」が使う口で、スマホには AI の設定の画面が無い" },
  { method: "GET", path: "/agents/storage", open: false, why: "PC の使用容量はローカル設定でのみ表示する" },
  { method: "POST", path: "/agents/storage", open: false, why: "作業コピーの整理は PC のみ" },
  { method: "GET", path: "/agents/notice", open: false, why: "PC での AI 利用案内の確認状況は端末ごとに扱う" },
  { method: "POST", path: "/agents/notice", open: false, why: "PC の利用案内をスマートフォンから確認済みにしない" },
  { method: "POST", path: "/agents/routines/approval", open: false, why: "AI の自動送信は制作する PC からだけ許可できる" },
  { method: "GET", path: "/agents/routines", open: false, why: "定期実行の結果（履歴、無視した指摘、動いているもの）を読む。スマホには定期実行の画面が無い" },
  { method: "GET", path: "/agents/lore-harvest", open: false, why: "設定候補を読む。スマホには設定抽出の画面が無い" },
  { method: "POST", path: "/agents/lore-harvest/run", open: false, why: "設定を抽出するためにエージェントを起動する" },
  { method: "POST", path: "/agents/lore-harvest/ignore", open: false, why: "設定候補を無視する操作は設定抽出の画面から行う" },
  { method: "POST", path: "/agents/lore-harvest/apply", open: false, why: "設定候補から承認済みの資料に追記する" },
  { method: "POST", path: "/agents/routines/run", open: false, why: "保存した定期実行を動かす。エージェント（手元のコマンド）を起動する" },
  { method: "POST", path: "/agents/routines/ignore", open: false, why: "定期実行の指摘を無視する記録を書く（.liminalia）。スマホには定期実行の画面が無い" },
  { method: "GET", path: "/agents/assets", open: false, why: "案で増えた、変わった素材の一覧。スマホには素材の変更の面が無い" },
  { method: "GET", path: "/agents/assets/file", open: false, why: "案の素材の中身（見本の画像と音）を返す。スマホに返すのは、その仕事の変更に載っているシナリオの差分だけ（/agents/phone/diff）" },
  { method: "POST", path: "/agents/assets/adopt", open: false, why: "案の素材を作者の素材へ書く（上書きもする）。素材は作者の素材へのリンクのことがあるので、Mac で確かめて反映する" },
  { method: "POST", path: "/agents/assets/restore", open: false, why: "上書きした素材を元に戻す。素材の変更の面（Mac）の操作" },
  { method: "POST", path: "/agents/reveal", open: false, why: "案の作業コピーのフォルダを、Mac のファイルの画面で開く。Mac の前で行う操作で、スマホから開いても意味が無い" },
  { method: "POST", path: "/agents/plan", open: false, why: "計画を始める。親のエージェント（手元のコマンド）を起動する" },
  { method: "POST", path: "/agents/plan/update", open: false, why: "計画の子の仕事を直す。スマホには計画の画面が無い" },
  { method: "POST", path: "/agents/plan/start", open: false, why: "計画の子の仕事を動かし始める。エージェント（手元のコマンド）を起動する" },
  { method: "POST", path: "/agents/plan/stop", open: false, why: "計画の全体を止める。スマホに計画の画面は無い（動いている一つの仕事を止める口は、/agents/phone/cancel）" },
  { method: "POST", path: "/agents/plan/retry", open: false, why: "計画の失敗した子の仕事を再実行する。エージェント（手元のコマンド）を起動し、スマホには計画の画面が無い" },
  { method: "GET", path: "/agents/reference-info", open: false, why: "設定の「資料と指示」の表（資料の種類と大きさ）。送られたパスの先を調べる口で、スマホには AI の設定の画面が無い" },
  { method: "POST", path: "/agents/attachments", open: false, why: "この機械のファイル選択ダイアログやドラッグで渡されたプロジェクト外ファイルを添付用に保存する口。スマホからの任意ファイルアップロードには開けない" },
];

/** POST /agents/task の中継時アクション定義。phone は同一制限を適用するスマホ専用エンドポイントのパス（null は PC 専用）。 */
export const PHONE_TASK_ACTIONS: Readonly<Record<string, { phone: string | null; why: string }>> = {
  answer: { phone: "/agents/phone/answer", why: "承認への答え。スマホには、答えてよい承認だけを通す口を足した" },
  cancel: { phone: "/agents/phone/cancel", why: "止める。止めるだけで、何も起動しない" },
  adopt: { phone: "/agents/phone/adopt", why: "反映。スマホには、シナリオの追加と変更だけを通す口を足した" },
  "rule-remove": { phone: null, why: "依頼ごとの規則（この依頼の間は許可）を外す。承認の受信箱の札の操作で、スマホには、規則を覚えさせる口も出していない" },
  "set-approval": { phone: null, why: "依頼の承認の設定を切り替える（「すべて自動許可」など。コマンド実行や作業コピー外の操作も自動許可されるため、Mac の制作画面からだけにする）" },
  discard: { phone: "/agents/phone/discard", why: "案の破棄。エージェントは起動しない（作業コピーが git の worktree のときだけ、決まった git の操作で外す）" },
  "follow-up": { phone: "/agents/task", why: "中継から毎回確認で始めた依頼にだけ続けて頼める" },
  recheck: { phone: null, why: "チェックし直す。作業コピーで lim gate を動かし、作業コピーのプラグインのコードも動く（2026-11-27 の点検の N-H3）" },
  remove: { phone: "/agents/task", why: "計画外の依頼を履歴から削除する" },
  applied: { phone: "/agents/task", why: "相談の案をシナリオに入れたことを記録する" },
};

/** AI 系エンドポイントのパスプレフィックス（STUDIO_API 配下の /agents。agentsx 等も対象外に漏れないよう前方一致で判定）。 */
export const PHONE_AGENTS_PREFIX = `${STUDIO_API}/agents`;

export const isAgentsPath = (path: string): boolean => path.startsWith(PHONE_AGENTS_PREFIX);

/**
 * 中継経由のリクエストに対して当該エンドポイントを許可するか判定する。
 * 許可リストで open: true かつ method・path が完全一致するもののみ通す（path はクエリ文字列を除いた正規化済み pathname）。未登録パスは拒否する。
 */
export function phoneAgentsAllowed(method: string, path: string): boolean {
  return PHONE_AGENT_ROUTES.some((r) => r.open && r.method === method && `${STUDIO_API}${r.path}` === path);
}

// ---- 承認ポリシー ----

/**
 * スマホから応答可能な承認リクエスト種別。ただし種別単独では許可せず（phoneCanAnswer）、対象ファイルパスが構造化データとして渡され、すべて作業コピー内にある場合のみ許可する。
 * - edit（ファイル編集）: 書き込み先がシナリオディレクトリ配下の .lim のみ。設定・プラグイン・クライアント JS・素材・作業コピー外は PC 側で応答する
 *   （コード変更は構文チェックや MCP ツール実行時に作業コピー上で動作し得るため。また素材は元プロジェクトへのシンボリックリンクの場合があり、書き込むと元素材が変更されるため）
 * - read（ファイル読み取り。ツール名または種別から読み取り専用と判別できるもの）: 読み取り先が作業コピー内の場合のみ許可し、外部ファイル（秘密情報など）は許可しない
 * - command（コマンド実行）・tool（ネットワーク・別エージェント・MCP ツールなど）・種別不明の承認: 対象パスが作業コピー内に見えても PC 側で応答する
 */
export const PHONE_APPROVAL_KINDS: readonly ApprovalKind[] = ["edit", "read"];

/** 応答対象の承認リクエスト情報（種別・対象ファイルパス・選択肢のみ）。 */
export interface PhoneApproval {
  kind?: ApprovalKind;
  paths?: readonly string[];
  options: readonly ApprovalOption[];
}

/** 承認応答の可否判定に必要な作業コピーのパス情報。 */
export interface PhoneApprovalContext {
  /** 作業コピーディレクトリの絶対パス。 */
  workcopy: string;
  /** シナリオディレクトリのパス（プロジェクトルートからの相対パス）。 */
  scenario: string;
}

/** パスを絶対パスフラグとセグメント配列に分解する（バックスラッシュは / に統一し、`.` と `..` を順次正規化。ルートより上や先頭の `..` はそのまま残す）。 */
function segments(path: string): { abs: boolean; segs: string[] } {
  const s = path.replace(/\\/g, "/");
  const segs: string[] = [];
  for (const seg of s.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === ".." && segs.length > 0 && segs.at(-1) !== "..") segs.pop();
    else segs.push(seg);
  }
  return { abs: s.startsWith("/") || /^[A-Za-z]:(\/|$)/.test(s), segs };
}

/**
 * パスが作業コピー内を指していれば作業コピーからの相対セグメント配列を返し、範囲外（外部パス・親遡り・解釈不能）なら null を返す。
 * 文字列ベースで判定する（シンボリックリンクは解決しない。作業コピー内の素材は元素材へのリンクである場合があるが、読み取りは作業コピー内として扱う）。
 * ホームディレクトリや環境変数展開（`~`・`$`）および Windows ドライブ相対表記（`C:x`）はエージェント側で外部パスへ解決される恐れがあるため拒否する。
 */
export function insideWorkcopy(workcopy: string, path: string): string[] | null {
  if (path === "" || path.includes("\0") || path.startsWith("~") || path.includes("$")) return null;
  const root = segments(workcopy);
  if (!root.abs || root.segs.length === 0 || root.segs.includes("..")) return null;
  const p = segments(path);
  if (!p.abs && /^[A-Za-z]:/.test(p.segs[0] ?? "")) return null;
  const full = p.abs ? p.segs : segments(`/${root.segs.join("/")}/${path}`).segs;
  if (full.includes("..") || full.length < root.segs.length || !root.segs.every((x, i) => full[i] === x)) return null;
  return full.slice(root.segs.length);
}

/** 作業コピーからの相対セグメント配列 rel がシナリオディレクトリ配下の .lim ファイルを指しているか判定する。 */
function scenarioLim(rel: readonly string[], scenario: string): boolean {
  const dir = segments(scenario).segs;
  return dir.length > 0 && !dir.includes("..") && rel.length > dir.length && dir.every((x, i) => rel[i] === x) && rel.at(-1)!.endsWith(".lim");
}

/**
 * スマホから応答可能な承認リクエストか判定する。
 * 種別が edit または read であり、対象パスが構造化されてすべて作業コピー内に収まり、edit の場合はさらにシナリオ配下の .lim に限定される場合のみ true。
 * それ以外（対象パス不明・作業コピー外・command・tool・種別なし・作業コピー位置不明）は PC 側で応答する。
 */
export function phoneCanAnswer(ask: Pick<PhoneApproval, "kind" | "paths">, ctx: PhoneApprovalContext | null): boolean {
  if (!ctx || (ask.kind !== "edit" && ask.kind !== "read") || !ask.paths || ask.paths.length === 0) return false;
  return ask.paths.every((p) => {
    const rel = insideWorkcopy(ctx.workcopy, p);
    return rel !== null && (ask.kind === "read" || scenarioLim(rel, ctx.scenario));
  });
}

/** スマホに表示する承認選択肢の種別（許可は 1 回のみ。拒否は 2 種類とも可。恒久許可 allow_always は提示しない）。 */
const PHONE_OPTION_KINDS: readonly ApprovalOption["kind"][] = ["allow_once", "reject_once", "reject_always"];

/** スマホ UI に提示する承認選択肢一覧を返す（スマホで応答不可の承認なら空配列）。 */
export function phoneOptions(ask: PhoneApproval, ctx: PhoneApprovalContext | null): ApprovalOption[] {
  return phoneCanAnswer(ask, ctx) ? ask.options.filter((o) => PHONE_OPTION_KINDS.includes(o.kind)) : [];
}

/** スマホから選択可能な承認オプションを ID で取得する（該当なし・応答不可なら null）。 */
export function phoneOption(ask: PhoneApproval, id: string, ctx: PhoneApprovalContext | null): ApprovalOption | null {
  return phoneOptions(ask, ctx).find((o) => o.id === id) ?? null;
}

// ---- 変更反映と差分閲覧 ----

/**
 * スマホから反映可能な変更と、PC 側で反映すべき残りの変更に仕分ける。シナリオフォルダ配下の .lim の追加・変更のみをスマホから反映可能とする。
 * 設定ファイル（liminalia.json）・プラグイン・HTML/JS・package.json 等はコード実行につながるため、また削除されたシナリオも PC 側で反映する。
 * paths は変更一覧の順を維持したプロジェクトルート相対パス（/ 区切り）。
 */
export function phoneAdoptable(changes: readonly ChangedFile[], scenario: string): { paths: string[]; rest: string[] } {
  const paths: string[] = [];
  const rest: string[] = [];
  for (const c of changes) (c.kind !== "deleted" && phoneScenarioPath(c.path, scenario) ? paths : rest).push(c.path);
  return { paths, rest };
}

export function phoneScenarioPath(path: string, scenario: string): boolean {
  const dir = scenario.replace(/\/+$/, "");
  if (!path.startsWith(`${dir}/`) || !path.endsWith(".lim") || path.includes("\\")) return false;
  return path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

/** 指定パスが当該タスクの変更ファイル一覧に含まれているか判定する（スマホの差分 API では無関係なプロジェクトファイルを返さない）。 */
export function phoneCanSeeFile(task: Pick<TaskRecord, "changes">, path: string): boolean {
  return task.changes.some((c) => c.path === path);
}

// ---- タスク操作 ----

/** 実行中（停止可能。承認待ち・チェック中を含む）のタスクステータス一覧。 */
const ACTIVE_STATUS: readonly TaskRecord["status"][] = ["preparing", "running", "waiting", "checking"];

/** 当該タスクに対してスマホから実行可能な操作フラグ。 */
export interface PhoneActions {
  /** 停止（実行中のタスク）。 */
  cancel: boolean;
  /** 案の破棄（停止済みかつ作業コピーが残っているタスク）。 */
  discard: boolean;
  /** 反映（レビュー待ちかつスマホで反映可能な未反映変更があるタスク）。 */
  adopt: boolean;
}

/**
 * 計画実行（親エージェントによるサブタスク分割。設計書 第 21 章「計画」）に属する親タスク・サブタスクの ID セットを返す。
 * サブタスクは親と同一 thread を持ち、親の plan.group と同じ group に属する（TaskManager.parentOf と同一基準）。tasks は単一 thread 分でも全件でもよい。
 */
export function planMemberIds(tasks: readonly Pick<TaskRecord, "id" | "thread" | "group" | "plan">[]): Set<string> {
  const groups = new Map<string, Set<string>>();
  const ids = new Set<string>();
  for (const t of tasks) {
    if (!t.plan) continue;
    ids.add(t.id);
    if (t.plan.group === undefined) continue;
    const thread = threadOf(t);
    let own = groups.get(thread);
    if (!own) groups.set(thread, own = new Set());
    own.add(t.plan.group);
  }
  for (const t of tasks) if (t.thread && groups.get(t.thread)?.has(t.group)) ids.add(t.id);
  return ids;
}

/**
 * 当該タスクに対してスマホで実行可能な操作を判定する。クライアントのボタン表示とサーバー API（server/phone-agents.ts）の双方で同一ロジックを使用する。
 * 相談タスク（consult）は閲覧専用のため全操作不可。scenario はシナリオディレクトリ（プロジェクト相対）。
 * inPlan が true（計画の親またはサブタスク）の場合は承認応答以外の操作を公開しない。
 */
export function phoneActions(task: Pick<TaskRecord, "status" | "stage" | "workcopy" | "changes" | "adopted">, scenario: string, inPlan = false): PhoneActions {
  // 計画の親・サブタスクはスマホからは承認応答のみ。停止・反映・破棄はサブタスク結果の再統合（統合用作業コピーでの lim gate 実行）や計画全体に波及するため PC 専用とする
  if (inPlan) return { cancel: false, discard: false, adopt: false };
  if (task.stage === "consult") return { cancel: ACTIVE_STATUS.includes(task.status), discard: false, adopt: false };
  const active = ACTIVE_STATUS.includes(task.status);
  const { paths } = phoneAdoptable(task.changes, scenario);
  // スマホで反映可能な変更がすべて反映済みか（残りは PC で反映）。adopted は直近の反映結果を参照する
  const reflected = paths.length > 0 && paths.every((p) => task.adopted?.written.includes(p) && !task.adopted.partial?.includes(p));
  return { cancel: active, discard: !active && task.workcopy !== null, adopt: task.status === "ready" && task.workcopy !== null && paths.length > 0 && !reflected };
}
