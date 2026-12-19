import { posix } from "node:path";
import { isProjectMcpRead, normalizeToolName, PROJECT_MCP_SERVER, READ_ONLY_REASON, UNKNOWN_KEY, WORKCOPY_KEY, type ApprovalSubject } from "@liminalia/editor/approval-rules";
import type { ApprovalKind, ApprovalRisk, ApprovalRiskLevel } from "./types.ts";

/**
 * 承認リクエストされた操作のリスク判定（作業コピー内で完結するか、外部ファイルに触れるか、ネットワーク通信を伴うか）。
 * 静的解析できる範囲のみで判定し、安全性を確定できない構文は unknown とする（解析不能な操作を inside と誤認しない）。
 *
 * - inside: パイプや && / ; で区切られた全セグメントの先頭が作業コピー内で完結する既知コマンドであり、
 *   引数パスとリダイレクト先がすべて作業コピー内に収まり、コマンド置換や変数展開を含まない場合のみ。
 *   ファイル読み取り・編集操作では、対象パスがすべて作業コピー内の場合。
 * - network: 既知のネットワーク通信コマンド（curl, git clone, npm install, npx 等）または URL が明示されている場合。
 * - outside: 作業コピー外の絶対パス、~、.. による上位参照、sudo 等の権限昇格が含まれる場合。
 * 作業コピーのパス判定は字句上のパス文字列で行う（realpath のみで比較すると macOS の /var と /private/var やシンボリックリンクで外部扱いになるため、
 * 呼び出し側は論理パスと実パスの両方を roots に渡す）。
 */

/** リスク判定に入力する承認イベントの情報。 */
export interface ApprovalInput {
  title: string;
  detail?: string;
  kind?: ApprovalKind;
  command?: string;
  paths?: readonly string[];
  tool?: string;
}

/** 引数パスとリダイレクト先が作業コピー内であれば作業コピー内で完結するとみなせる既知コマンド集合。 */
const INSIDE_COMMANDS = new Set(["lim", "cd", "cat", "ls", "head", "tail", "wc", "grep", "rg", "sort", "uniq", "diff", "echo", "pwd", "find", "sed", "true", "test", "file", "stat", "du", "tree", "basename", "dirname", "cmp", "nl", "cut", "tr"]);
/**
 * 読み取り専用コマンド集合（INSIDE_COMMANDS のうち、ファイル書き込みや任意コマンド実行を行わないもの）。
 * 作業コピー内のみを参照しリダイレクトもない場合は読み取り操作と同等に扱う（デフォルトで自動承認）。
 * lim（構文チェック時に作業コピー内のプラグインコードを実行しうる）、uniq（出力ファイル指定可）、tree（-o）、file（-C）は除外する。
 */
const READ_ONLY_COMMANDS = new Set(["cd", "cat", "ls", "head", "tail", "wc", "grep", "rg", "sort", "diff", "echo", "pwd", "find", "sed", "true", "test", "stat", "du", "basename", "dirname", "cmp", "nl", "cut", "tr"]);
/** 引数をファイルパスではなくテキストとして扱うコマンド。 */
const TEXT_ARGS = new Set(["echo", "pwd", "true"]);
/** 最初の非オプション引数が検索パターンやスクリプト文字列になるコマンド。 */
const PATTERN_FIRST = new Set(["grep", "rg", "sed", "tr", "cut"]);
/** コマンド単体でネットワーク通信を行うコマンド。 */
const NETWORK_COMMANDS = new Set(["curl", "wget", "nc", "ncat", "netcat", "ssh", "scp", "sftp", "telnet", "ftp", "npx", "bunx", "pnpx", "http", "https"]);
/** 特定のサブコマンド指定時にネットワーク通信を行うコマンド。 */
const NETWORK_SUB: Readonly<Record<string, readonly string[]>> = {
  git: ["clone", "fetch", "pull", "push", "ls-remote"],
  npm: ["install", "i", "add", "publish", "ci", "update", "exec", "create", "init"],
  pnpm: ["install", "i", "add", "publish", "update", "dlx", "create"],
  yarn: ["install", "add", "publish", "upgrade", "dlx", "create"],
  bun: ["install", "i", "add", "publish", "update", "x", "create"],
  pip: ["install", "download"],
  pip3: ["install", "download"],
  uv: ["add", "pip", "sync", "tool"],
  brew: ["install", "upgrade", "update", "tap"],
  apt: ["install", "update", "upgrade"],
  "apt-get": ["install", "update", "upgrade"],
  gem: ["install", "update"],
  cargo: ["install", "add", "update", "publish"],
  go: ["get", "install", "mod"],
  deno: ["install", "add"],
};
/** 権限昇格や別ユーザーでの実行を行うコマンド（作業コピー外への操作として扱う）。 */
const ESCALATE = new Set(["sudo", "su", "doas", "pkexec"]);
/** 承認ルールのキーにサブコマンド名まで含めるコマンド（`lim check`, `git status` 等）。 */
const SUBCOMMAND_TOOLS = new Set(["lim", "git", "npm", "pnpm", "yarn", "bun", "cargo", "pip", "pip3", "uv", "brew", "apt", "apt-get", "gem", "go", "deno", "docker", "gh", "kubectl"]);
/**
 * 承認ルールによる自動許可の対象外とするコマンド（シェル、スクリプト言語ランタイム、任意コマンド実行ラッパー）。
 * `sh -c "..."` のような引数内の実行内容を静的に固定できないため、コマンド名キーで自動許可すると任意の処理が通ってしまう。キーを生成せず毎回確認を求める。
 */
const OPAQUE_COMMANDS = new Set([
  "sh", "bash", "zsh", "dash", "ksh", "csh", "tcsh", "fish", "python", "python2", "python3", "node", "ruby", "perl", "php", "lua", "osascript",
  "awk", "gawk", "xargs", "env", "eval", "exec", "nohup", "timeout", "time", "watch", "command", "builtin", "source", ".", "nice", "stdbuf", "script", "expect",
]);
/** サブコマンドの直後に実行スクリプト名が続くコマンド（承認ルールのキーにスクリプト名まで含める）。 */
const SCRIPT_RUNNERS: Readonly<Record<string, readonly string[]>> = {
  npm: ["run", "run-script", "exec", "x"],
  pnpm: ["run", "exec", "dlx"],
  yarn: ["run", "exec", "dlx"],
  bun: ["run", "x"],
  deno: ["run", "task"],
};
/** 作業コピー外であっても読み書きを許可する無害なスペシャルファイル。 */
const HARMLESS = new Set(["/dev/null", "/dev/stdout", "/dev/stderr"]);
const URL = /\bhttps?:\/\/\S/i;

type Where = "inside" | "outside" | "unknown";

/** パスが作業コピー内（roots）に収まるか字句的に判定する。シェル変数を含む場合は unknown を返す。 */
export function classifyPath(path: string, roots: readonly string[]): Where {
  const p = path.trim();
  if (p === "") return "inside";
  if (HARMLESS.has(p)) return "inside";
  if (p.startsWith("~") || /\$\{?HOME\b/.test(p)) return "outside";
  if (p.includes("$")) return "unknown";
  const slashed = p.replace(/\\/g, "/");
  if (/^[A-Za-z]:\//.test(slashed) || slashed.startsWith("/")) {
    const abs = posix.normalize(slashed).replace(/\/+$/, "");
    for (const r of roots) {
      const root = posix.normalize(r.replace(/\\/g, "/")).replace(/\/+$/, "");
      if (abs === root || abs.startsWith(`${root}/`)) return "inside";
    }
    return "outside";
  }
  const rel = posix.normalize(slashed);
  return rel === ".." || rel.startsWith("../") ? "outside" : "inside";
}

interface Segment {
  words: string[];
  redirects: { op: string; target: string }[];
}

interface Parsed {
  segments: Segment[];
  /** コマンド置換（$(...), `...`, <(...)）を含むか。 */
  substitution: boolean;
  /** シェル変数展開（$NAME 等）を含むか。 */
  variables: boolean;
  /** 静的解析できないシェル構文（未閉鎖クォート、サブシェル、ヒアドキュメント等）を含むか。 */
  broken: boolean;
  /** クォート外に glob 文字（*, ?, [）を含むトークン集合。シェルがファイル名へ展開する（クォート内の `*.lim` 等は `find -name` のようにリテラル引数として渡る）。 */
  globWords: Set<string>;
}

/** シェルコマンド文字列をセパレータ（|, &&, ||, ;, &, 改行）ごとのセグメントとリダイレクトに分解する。 */
export function parseCommand(src: string): Parsed {
  const out: Parsed = { segments: [], substitution: false, variables: false, broken: false, globWords: new Set() };
  let seg: Segment = { words: [], redirects: [] };
  let word: string | null = null;
  /** 現在組み立て中のトークンにクォート外の glob 文字が含まれるか。 */
  let globbed = false;
  let redirect: string | null = null;
  const flush = () => {
    if (word === null) return;
    if (globbed) out.globWords.add(word);
    globbed = false;
    if (redirect !== null) {
      if (!redirect.endsWith("&")) seg.redirects.push({ op: redirect, target: word });
      redirect = null;
    } else seg.words.push(word);
    word = null;
  };
  const end = () => {
    flush();
    if (redirect !== null) out.broken = true;
    redirect = null;
    if (seg.words.length > 0 || seg.redirects.length > 0) out.segments.push(seg);
    seg = { words: [], redirects: [] };
  };
  const dollar = (s: string, i: number) => {
    const n = s[i + 1];
    if (n === "(") out.substitution = true;
    else if (n !== undefined && /[\w{@*#?!$-]/.test(n)) out.variables = true;
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === "\\") {
      word = (word ?? "") + (src[i + 1] ?? "");
      i++;
    } else if (c === "'") {
      const close = src.indexOf("'", i + 1);
      if (close < 0) {
        out.broken = true;
        break;
      }
      word = (word ?? "") + src.slice(i + 1, close);
      i = close;
    } else if (c === '"') {
      let j = i + 1;
      let text = "";
      for (; j < src.length && src[j] !== '"'; j++) {
        if (src[j] === "\\" && j + 1 < src.length) {
          text += src[j + 1];
          j++;
          continue;
        }
        if (src[j] === "`") out.substitution = true;
        if (src[j] === "$") dollar(src, j);
        text += src[j];
      }
      if (j >= src.length) {
        out.broken = true;
        break;
      }
      word = (word ?? "") + text;
      i = j;
    } else if (c === "`") {
      out.substitution = true;
      word = (word ?? "") + c;
    } else if (c === "$") {
      dollar(src, i);
      word = (word ?? "") + c;
    } else if (c === " " || c === "\t") flush();
    else if (c === ";" || c === "\n") end();
    else if (c === "&") {
      if (src[i + 1] === "&") {
        end();
        i++;
      } else if (src[i + 1] === ">") {
        flush();
        redirect = src[i + 2] === ">" ? "&>>" : "&>";
        i += redirect.length - 1;
      } else end();
    } else if (c === "|") {
      if (src[i + 1] === "|" || src[i + 1] === "&") i++;
      end();
    } else if (c === "(" || c === ")" || c === "{" || c === "}") {
      // サブシェルやブレース展開（{a,b} 等）は静的解析対象外とし broken 扱いにする
      out.broken = true;
      word = (word ?? "") + c;
    } else if (c === ">" || c === "<") {
      // リダイレクト直前に隣接する数値のみのトークンはファイルディスクリプタ番号（2> 等）として扱う
      const fd = word !== null && /^\d+$/.test(word) && src[i - 1] === word.at(-1);
      if (fd) {
        word = null;
        globbed = false;
      } else flush();
      let op = c;
      if (src[i + 1] === c) {
        op += c;
        i++;
      }
      if (op === "<<") out.broken = true;
      if (src[i + 1] === "&") {
        op += "&";
        i++;
      } else if (src[i + 1] === "(") out.substitution = true;
      if (src[i + 1] === "|") i++;
      redirect = op;
    } else {
      if (c === "*" || c === "?" || c === "[") globbed = true;
      word = (word ?? "") + c;
    }
  }
  end();
  return out;
}

const base = (head: string) => head.split("/").at(-1) ?? head;
const isAssign = (w: string) => /^[A-Za-z_][\w]*=/.test(w);

/** 単一コマンドセグメントの承認ルール照合キー（`lim check`, `git status`, `cat` 等）を生成する。 */
function segmentKey(words: readonly string[]): string {
  const head = base(words[0]!);
  const sub = words[1];
  const key = SUBCOMMAND_TOOLS.has(head) && sub !== undefined && /^[a-z][\w:-]*$/.test(sub) ? `${head} ${sub}` : head;
  // `npm run build` のようなスクリプト実行はスクリプト名までキーに含める（`npm run` 単位で全スクリプトが許可されるのを防ぐ）
  if (sub !== undefined && SCRIPT_RUNNERS[head]?.includes(sub)) {
    const script = words.slice(2).find((w) => !w.startsWith("-"));
    if (script !== undefined && /^[\w:@./-]+$/.test(script)) return `${key} ${script}`;
  }
  return key;
}

/** コマンド文字列のリスク判定結果と、セグメントごとの承認ルール照合キー一覧を返す（コマンド置換・変数・解析不能構文がある場合はキーを空にする）。 */
export function assessCommand(command: string, roots: readonly string[]): { keys: string[]; risk: ApprovalRisk } {
  const parsed = parseCommand(command);
  // 単純な 1 段の `for NAME in ...; do ...; done` ループは要素ごとに展開して検査し、展開後に残った未解決変数のみを変数使用とみなす
  const unrolled = parsed.segments.some((s) => s.words[0] === "for") ? unrollLoops(parsed.segments, roots) : null;
  const p: Parsed = unrolled ? { ...parsed, segments: unrolled, variables: unrolled.some((s) => [...s.words, ...s.redirects.map((r) => r.target)].some((w) => /\$[\w{@*#?!$-]/.test(w))) } : parsed;
  const network: string[] = [];
  const outside: string[] = [];
  const unknown: string[] = [];
  if (p.substitution) unknown.push("substitution");
  if (p.variables) unknown.push("variables");
  if (p.broken) unknown.push("unparsed");
  if (URL.test(command)) network.push("url");
  const keys: string[] = [];
  /** 全セグメントが読み取り専用コマンドかつリダイレクトなしか。 */
  let readOnly = true;
  /** 承認ルール化を禁止する形式か（パス指定の実行ファイルや先頭の環境変数指定など、キー名と異なる挙動を取りうる場合）。 */
  let unruleable = false;
  for (const s of p.segments) {
    const words = [...s.words];
    let env = false;
    while (words.length > 0 && isAssign(words[0]!)) {
      env = true;
      unruleable = true;
      // 環境変数値に含まれるパスも検査する（`NODE_OPTIONS=--require=/outside/x.js` 等）
      const value = words[0]!.slice(words[0]!.indexOf("=") + 1);
      for (const part of value.split(/[=\s]/)) {
        if (!/[/~]/.test(part) || URL.test(part)) continue;
        const w = classifyPath(part, roots);
        if (w === "outside") outside.push(part);
      }
      words.shift();
    }
    if (words[0]?.includes("/") || OPAQUE_COMMANDS.has(base(words[0] ?? ""))) unruleable = true;
    if (s.redirects.length > 0) readOnly = false;
    for (const r of s.redirects) {
      const w = classifyPath(r.target, roots);
      if (w === "outside") outside.push(r.target);
      else if (w === "unknown") unknown.push(`redirect:${r.target}`);
    }
    if (words.length === 0) continue;
    const head = base(words[0]!);
    const sub = words.slice(1).find((w) => !w.startsWith("-"));
    if (env) unknown.push("env");
    if (ESCALATE.has(head)) outside.push(head);
    if (NETWORK_COMMANDS.has(head)) network.push(head);
    else if (NETWORK_SUB[head] && (sub === undefined ? head === "yarn" : NETWORK_SUB[head]!.includes(sub))) network.push(`${head} ${sub ?? ""}`.trim());
    keys.push(segmentKey(words));
    // 引数のうち検索パターンやテキスト引数を除いたパス候補を検査する（`--name=value` 形式は値部分を取り出す）
    const args = words.slice(1);
    const patternAt = PATTERN_FIRST.has(head) && !args.some((a) => a === "-e" || a === "-f" || a.startsWith("--regexp") || a.startsWith("--expression") || a.startsWith("--file")) ? args.findIndex((a) => !a.startsWith("-")) : -1;
    let afterValueOption = false;
    args.forEach((a, i) => {
      if (TEXT_ARGS.has(head) || i === patternAt) return;
      // `-e` 等の直後の引数はパターン文字列としてスキップする
      if (afterValueOption) {
        afterValueOption = false;
        if (PATTERN_FIRST.has(head)) return;
      }
      if ((a === "-e" || a === "--regexp" || a === "--expression") && PATTERN_FIRST.has(head)) {
        afterValueOption = true;
        return;
      }
      const value = a.startsWith("-") ? (a.includes("=") ? a.slice(a.indexOf("=") + 1) : null) : a;
      if (value === null || URL.test(value)) return;
      // ディレクトリ指定のないクォート外 glob（`*.lim` 等）は `-` 始まりのファイル名が存在するとオプション引数に化けうるため、読み取り専用扱いから外す
      if (parsed.globWords.has(a)) {
        const glob = value.search(/[*?[]/);
        if (glob >= 0 && !value.slice(0, glob).includes("/")) readOnly = false;
      }
      const w = classifyPath(value, roots);
      if (w === "outside") outside.push(value);
      else if (w === "unknown") unknown.push(value);
    });
    if (words[0]!.includes("/") || !READ_ONLY_COMMANDS.has(head)) readOnly = false;
    // このセグメントが作業コピー内完結（inside）と判定できるコマンド・オプションか検証する
    if (words[0]!.includes("/") || !INSIDE_COMMANDS.has(head)) unknown.push(`command:${head}`);
    else if (head === "find" && args.some((a) => /^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/.test(a))) unknown.push("find");
    else if (head === "sed" && !sedReadOnly(args) && !sedSubstituteOnly(args)) unknown.push("sed");
    else if (head === "sort" && args.some((a) => a === "-o" || a.startsWith("--output") || a.startsWith("--compress-program"))) unknown.push("sort");
    // `rg --pre` 等は検索前に任意の外部コマンドを実行できるため unknown とする
    else if (head === "rg" && args.some((a) => a === "--pre" || a.startsWith("--pre=") || a.startsWith("--hostname-bin"))) unknown.push("rg");
    // `cd` は移動先引数が 1 つだけのときのみパス検査で判定する（引数なしや `cd -` はホームや直前ディレクトリへ移動するため unknown）
    else if (head === "cd" && args.filter((a) => !a.startsWith("-")).length !== 1) unknown.push("cd");
  }
  const ruleable = !p.substitution && !p.variables && !p.broken && !unruleable;
  const risk = riskOf(network, outside, unknown, p.segments.length > 0);
  if (risk.level === "inside" && readOnly) risk.reasons.push(READ_ONLY_REASON);
  // ループ展開時は同一キーが反復回数分並ぶため重複を除去する
  return { keys: ruleable ? (unrolled ? [...new Set(keys)] : keys) : [], risk };
}

/** `for` ループ展開を許容する要素数の上限（超過時は展開せず変数扱いにする）。 */
const LOOP_MAX = 200;
/** `for` ループの要素として展開を許可する安全なトークン形式（空白、クォート、$、括弧、~、先頭ハイフンを含まない）。 */
const LOOP_ITEM = /^(?!-)[\w@%+=:,./*?-]+$/;

/**
 * 単純な 1 段の `for NAME in ...; do ...; done` を要素ごとに `$NAME` 置換してフラットなコマンド列へ展開する。展開できない場合は null を返す
 * （ネストしたループ、`in` 省略、要素内の変数・空白・作業コピー外パス、`done` 欠落などは対象外）。
 * 展開後の各セグメントは通常のコマンドとしてパス・リダイレクト・コマンド種別が個別に検証される。
 */
function unrollLoops(segments: readonly Segment[], roots: readonly string[]): Segment[] | null {
  const out: Segment[] = [];
  let loop: { name: string; items: string[]; body: Segment[]; doing: boolean } | null = null;
  const replace = (text: string, name: string, item: string) => text.replace(new RegExp(`\\$\\{${name}\\}|\\$${name}(?!\\w)`, "g"), () => item);
  for (const s of segments) {
    const head = s.words[0];
    if (head === "for") {
      const [, name, inWord, ...items] = s.words;
      if (loop || name === undefined || !/^[A-Za-z_]\w*$/.test(name) || inWord !== "in" || s.redirects.length > 0) return null;
      if (items.length === 0 || items.length > LOOP_MAX || items.some((x) => !LOOP_ITEM.test(x) || classifyPath(x, roots) !== "inside" || (/[*?]/.test(x) && !x.slice(0, x.search(/[*?]/)).includes("/")))) return null;
      loop = { name, items, body: [], doing: false };
    } else if (loop && head === "do" && !loop.doing) {
      loop.doing = true;
      const rest = s.words.slice(1);
      if (rest.length > 0 || s.redirects.length > 0) loop.body.push({ words: rest, redirects: s.redirects });
    } else if (loop && head === "done") {
      if (!loop.doing || s.words.length !== 1 || s.redirects.length > 0) return null;
      for (const item of loop.items) {
        for (const b of loop.body) out.push({ words: b.words.map((w) => replace(w, loop!.name, item)), redirects: b.redirects.map((r) => ({ op: r.op, target: replace(r.target, loop!.name, item) })) });
      }
      loop = null;
    } else if (loop) {
      if (!loop.doing) return null;
      loop.body.push(s);
    } else out.push(s);
  }
  return loop ? null : out;
}

/** `sed` の引数が標準出力への表示のみ（`-n` かつ `p` コマンドのみ、`-i` や `-f` なし）か判定する。 */
function sedReadOnly(args: readonly string[]): boolean {
  let quiet = false;
  const scripts: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "-n" || a === "--quiet" || a === "--silent") {
      quiet = true;
    } else if (a === "-E" || a === "-r" || a === "--regexp-extended") {
      continue;
    } else if (a === "-e" || a === "--expression") {
      const next = args[++i];
      if (next === undefined) return false;
      scripts.push(next);
    } else if (a.startsWith("--expression=")) {
      scripts.push(a.slice("--expression=".length));
    } else if (a === "--") {
      break;
    } else if (a.startsWith("-")) {
      if (!/^-[nEr]+$/.test(a)) return false;
      if (a.includes("n")) quiet = true;
    } else if (scripts.length === 0) {
      scripts.push(a);
    }
  }
  return quiet && scripts.length > 0 && scripts.every((script) => /^((\d+|\$)(,(\d+|\$))?|\/[^/]*\/(,\/[^/]*\/)?)p$/.test(script));
}

/**
 * `sed` の引数が標準出力への置換出力のみ（単一の `s` スクリプトで、`-i` による上書き・`w` フラグによるファイル出力・`e` フラグによるコマンド実行を含まない）か判定する。
 * 許可するオプションは `-E`, `-r`, `-n` のみとし、`-f`, `-s`, `--follow-symlinks` 等を含む場合は false を返す。
 */
function sedSubstituteOnly(args: readonly string[]): boolean {
  const flags = args.filter((a) => a.startsWith("-"));
  if (flags.some((a) => !["-E", "-r", "-n", "--regexp-extended", "--quiet", "--silent"].includes(a))) return false;
  const script = args.find((a) => !a.startsWith("-"));
  if (script === undefined) return false;
  const delimiter = /^s(.)/s.exec(script)?.[1];
  // `s` コマンドの区切り文字は一般的な記号のみ許可する（英数字、空白、バックスラッシュ、; { } は不可）
  if (delimiter === undefined || /[\w\s\\;{}]/.test(delimiter)) return false;
  const d = delimiter.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
  const part = `(?:\\\\.|[^\\\\${d}])*`;
  // `s<区切り><検索パターン><区切り><置換文字列><区切り><フラグ>` の形式を検証する（フラグは g, p, I, i, 数字のみ許可し、w と e は拒否）
  return new RegExp(`^s${d}${part}${d}${part}${d}[gpIi0-9]*$`, "s").test(script);
}

function riskOf(network: string[], outside: string[], unknown: string[], any: boolean): ApprovalRisk {
  const level: ApprovalRiskLevel = network.length > 0 ? "network" : outside.length > 0 ? "outside" : unknown.length > 0 || !any ? "unknown" : "inside";
  const reasons = [...network.map((r) => `network:${r}`), ...outside.map((r) => `outside:${r}`), ...(level === "unknown" ? unknown : [])].map((r) => r.slice(0, 200)).slice(0, 8);
  return { level, reasons };
}

/** 承認ルール照合用のツール識別キーを抽出する（title が `mcp_liminalia_check(...)` や `Run liminalia: scene_context` の形式でも正規化する）。 */
function toolKey(e: ApprovalInput): string {
  const name = e.tool ?? e.title;
  const whole = normalizeToolName(name);
  if (isProjectMcpRead(whole)) return whole;
  const head = /^\s*([\w.:/-]+(?:\s*:\s*[\w-]+)?)/.exec(name)?.[1];
  const first = head ? normalizeToolName(head) : whole;
  if (isProjectMcpRead(first)) return first;
  const embedded = new RegExp(`(?:mcp__${PROJECT_MCP_SERVER}__|mcp_${PROJECT_MCP_SERVER}_|\\b${PROJECT_MCP_SERVER}\\s*[:/.]\\s*)([\\w-]+)`, "i").exec(name);
  if (embedded) {
    const candidate = `${PROJECT_MCP_SERVER}.${embedded[1]!.toLowerCase()}`;
    if (isProjectMcpRead(candidate)) return candidate;
  }
  return whole;
}

const WEB_TOOLS = /^(webfetch|websearch|web_fetch|web_search|fetch|google_web_search|web\.fetch|web\.search)$/;

/**
 * 承認イベントから正規化した承認種別、承認ルール照合キー、リスク判定結果を生成する。roots には作業コピーの論理パスと実パスを渡す。
 * ツール名に基づいて種別を上書きするのは、`kind: "tool"` がプロジェクト MCP の読み取り専用ツールと一致して `"read"` に格上げできる場合のみ
 * （アダプタが edit や command と判定した操作をツール名だけで read に緩和しない）。
 */
export function assessApproval(e: ApprovalInput, roots: string | readonly string[]): ApprovalSubject {
  const where = typeof roots === "string" ? [roots] : roots;
  const kind: ApprovalKind = e.kind ?? "tool";
  const text = [e.title, e.detail ?? ""].join("\n");
  if (kind === "command") {
    if (!e.command?.trim()) return { kind, keys: [], risk: URL.test(text) ? { level: "network", reasons: ["network:url"] } : { level: "unknown", reasons: ["no-command"] } };
    const r = assessCommand(e.command, where);
    return { kind, keys: r.keys, risk: r.risk };
  }
  const paths = (e.paths ?? []).map((p) => classifyPath(p, where));
  const outside = (e.paths ?? []).filter((_, i) => paths[i] === "outside");
  if (kind === "read" || kind === "edit") {
    if (URL.test(text)) return { kind, keys: [], risk: { level: "network", reasons: ["network:url"] } };
    if (outside.length > 0) return { kind, keys: [], risk: { level: "outside", reasons: outside.map((p) => `outside:${p}`).slice(0, 8) } };
    // アダプタがプロジェクト MCP の読み取りツール（scene_context など）を kind: "read" で送ってきた場合も、パス有無にかかわらず読み取りとして通す
    if (kind === "read") {
      const key = toolKey(e);
      if (isProjectMcpRead(key)) return { kind: "read", keys: [key], risk: { level: "inside", reasons: ["project-mcp-read"] } };
    }
    const inside = paths.length > 0 && paths.every((w) => w === "inside");
    return { kind, keys: [inside ? WORKCOPY_KEY : UNKNOWN_KEY], risk: inside ? { level: "inside", reasons: ["paths"] } : { level: "unknown", reasons: [paths.length === 0 ? "no-paths" : "paths"] } };
  }
  // MCP・外部ツール呼び出し
  const key = toolKey(e);
  if (WEB_TOOLS.test(key) || URL.test(text)) return { kind, keys: [key], risk: { level: "network", reasons: [`network:${key}`] } };
  if (isProjectMcpRead(key) && outside.length === 0) return { kind: "read", keys: [key], risk: { level: "inside", reasons: ["project-mcp-read"] } };
  if (outside.length > 0) return { kind, keys: [key], risk: { level: "outside", reasons: outside.map((p) => `outside:${p}`).slice(0, 8) } };
  return { kind, keys: key ? [key] : [], risk: { level: "unknown", reasons: ["tool"] } };
}
