/**
 * コマンドリファレンスページ（日英の reference/[name].astro）のインタラクティブデモとコードコピー処理。
 *
 * - サンプルコードは直接編集でき、編集後はデバウンスを挟んでデモプレイヤー上で即座に再実行される
 * - パラメータ選択チップをクリックすると対象コマンド行のパラメータ値を書き換え、手動編集した値もチップの選択状態に反映する
 * - デモプレイヤーの iframe は待機状態（?standby=1）で 1 度だけ読み込み、実行のたびに postMessage でシナリオ行を送信する（scripts/ref-demo-run.js）。
 *   デモ領域へのホバーやフォーカス時に先行読み込みし、再生ボタン押下時の起動待ちを防ぐ
 */

interface Choice {
  name: string;
  values: string[];
  default?: string;
  required: boolean;
  positional: number;
  value: string | null;
}
interface Builder {
  index: number;
  line: string;
  params: Choice[];
}

/** コマンド行を空白区切りでトークンに分割する（ダブルクォート内の空白は維持。scripts/ref-demo-run.js と共通）。 */
const tokensOf = (line: string) => line.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];
const isNamed = (t: string) => /^[a-z][a-z0-9-]*=/.test(t);

/** コマンド行から選択可能な各パラメータの現在値を読み取る（未指定は null）。 */
function readState(b: Builder, line: string): Record<string, string | null> {
  const args = tokensOf(line).slice(1);
  const positional = args.filter((t) => !isNamed(t));
  const named = new Map(args.filter(isNamed).map((t) => [t.slice(0, t.indexOf("=")), t.slice(t.indexOf("=") + 1)]));
  return Object.fromEntries(b.params.map((p) => [p.name, named.get(p.name) ?? (p.positional >= 0 ? (positional[p.positional] ?? null) : null)]));
}

/**
 * 選択されたパラメータ値からコマンド行を再構築する。既定値と同じ値や未選択の値は省略する。
 * 名前なしのパラメータはその位置で置換し、行に無かったパラメータは既存の選択可能パラメータの末尾（無ければ名前付きパラメータの先頭）に追加する。
 */
function build(b: Builder, line: string, state: Record<string, string | null>): string {
  const [head, ...args] = tokensOf(line);
  const byName = new Map(b.params.map((p) => [p.name, p]));
  const byPosition = new Map(b.params.filter((p) => p.positional >= 0).map((p) => [p.positional, p]));
  const omit = (p: Choice) => state[p.name] === null || state[p.name] === p.default;
  const written = new Set<string>();
  const positional = args.filter((t) => !isNamed(t)).map((t, i) => {
    const p = byPosition.get(i);
    if (p) written.add(p.name);
    return { p, text: p ? (state[p.name] ?? t) : t };
  });
  // 末尾にある省略可能な名前なしパラメータを除去する
  while (positional.length > 0) {
    const { p } = positional.at(-1)!;
    if (!p || p.required || !omit(p)) break;
    positional.pop();
  }
  const named: string[] = [];
  let insertAt = 0;
  for (const t of args.filter(isNamed)) {
    const key = t.slice(0, t.indexOf("="));
    const p = byName.get(key);
    if (!p) {
      named.push(t);
      continue;
    }
    written.add(key);
    if (!omit(p)) named.push(`${key}=${state[key]}`);
    insertAt = named.length;
  }
  named.splice(insertAt, 0, ...b.params.filter((p) => !written.has(p.name) && !omit(p)).map((p) => `${p.name}=${state[p.name]}`));
  return [head, ...positional.map((x) => x.text), ...named].join(" ");
}

/** 選択中のチップを再クリックして指定を解除できるか判定する（必須・既定値あり・後続の名前なしパラメータがある位置指定値は解除不可）。 */
const removable = (p: Choice, line: string) => !p.required && p.default === undefined && !(p.positional >= 0 && tokensOf(line).slice(1).filter((t) => !isNamed(t)).length > p.positional);

/** シンタックスハイライト用の背面レイヤーを描画する（行頭の @コマンド名 を色分けして textarea の背面に重ねる）。 */
function paint(target: HTMLElement, text: string): void {
  const lines = text.split("\n");
  target.replaceChildren(
    ...lines.map((line) => {
      const row = document.createElement("span");
      row.className = "code-line";
      const m = line.match(/^(@[\w-]+)(.*)$/);
      const name = document.createElement("span");
      name.className = "code-name";
      name.textContent = m ? m[1]! : "";
      row.append(name, m ? m[2]! : line);
      return row;
    }),
  );
}

for (const box of document.querySelectorAll<HTMLButtonElement>(".copy")) {
  const label = box.textContent;
  let timer = 0;
  box.addEventListener("click", () => {
    const edit = box.parentElement!.querySelector<HTMLTextAreaElement>("textarea");
    const text = edit ? edit.value : [...box.parentElement!.querySelectorAll(".code-line")].map((l) => l.textContent).join("\n");
    const show = (word: string) => {
      box.textContent = word;
      clearTimeout(timer);
      timer = window.setTimeout(() => (box.textContent = label), 1600);
    };
    if (!navigator.clipboard) return show(box.dataset.failed!);
    navigator.clipboard.writeText(text).then(() => show(box.dataset.copied!), () => show(box.dataset.failed!));
  });
}

/** テンプレート文字列内の {キー名} を値で置換する。 */
const fill = (text: string, values: Record<string, string>) => text.replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? "");

/**
 * 編集されたサンプルコードの簡易構文チェック。デモプレイヤーは未知のコマンドやパラメータを無視するため、
 * ページ側で未知のコマンド名・未知のパラメータ・無効な選択肢を検出し、最初に見つかったエラーメッセージを返す。
 */
function lint(demo: HTMLElement, text: string): string {
  const commands = new Set<string>(JSON.parse(demo.dataset.commands ?? "[]"));
  const params: Record<string, string[]> = JSON.parse(demo.dataset.params ?? "{}");
  const name = demo.dataset.name!;
  for (const line of text.split("\n")) {
    const [head, ...args] = tokensOf(line.trim());
    if (!head?.startsWith("@")) continue;
    const command = head.slice(1);
    if (!commands.has(command)) return fill(demo.dataset.msgCommand!, { name: command });
    if (command !== name) continue;
    for (const t of args.filter(isNamed)) {
      const param = t.slice(0, t.indexOf("="));
      const value = t.slice(t.indexOf("=") + 1);
      const values = params[param];
      if (!values) return fill(demo.dataset.msgParam!, { command, param });
      if (values.length > 0 && !values.includes(value) && !value.startsWith("(")) return fill(demo.dataset.msgValue!, { param, value, values: values.join(" / ") });
    }
  }
  return "";
}

/** テキスト編集からデモ再実行までのデバウンス時間（ミリ秒）。 */
const SETTLE_MS = 450;

for (const demo of document.querySelectorAll<HTMLElement>(".demo")) {
  const b: Builder | null = demo.dataset.builder ? JSON.parse(demo.dataset.builder) : null;
  const edit = demo.querySelector<HTMLTextAreaElement>(".code-edit")!;
  const view = demo.querySelector<HTMLElement>(".code-view")!;
  const stage = demo.querySelector<HTMLElement>(".demo-stage")!;
  const play = demo.querySelector<HTMLButtonElement>(".demo-play")!;
  const status = demo.querySelector<HTMLElement>(".demo-error")!;
  const file = demo.dataset.file!;
  const name = demo.dataset.name!;

  /** チップ操作で書き換える対象コマンド行のインデックスを返す。行の追加・削除があっても対象コマンドの最初の行を追跡する。 */
  const commandLine = (): number => {
    const lines = edit.value.split("\n");
    if (b && tokensOf(lines[b.index] ?? "")[0] === `@${name}`) return b.index;
    return lines.findIndex((l) => tokensOf(l)[0] === `@${name}`);
  };

  /** 各パラメータ選択チップの aria-pressed 状態を現在のコマンド行の値に同期する。 */
  const mark = () => {
    if (!b) return;
    const at = commandLine();
    const state = at >= 0 ? readState(b, edit.value.split("\n")[at]!) : {};
    for (const p of b.params) {
      for (const v of demo.querySelectorAll<HTMLButtonElement>(`.pick[data-param="${p.name}"] .pick-value`)) v.setAttribute("aria-pressed", String(v.dataset.value === (state[p.name] ?? p.default)));
    }
  };

  // ---- デモプレイヤー iframe ----

  let frame: HTMLIFrameElement | null = null;
  let ready = false;
  /** プレイヤーの準備完了後に実行するかどうか。 */
  let wanted = false;

  /** デモプレイヤーの iframe を待機状態で生成する（まだシナリオは実行しない）。 */
  const open = () => {
    if (frame) return;
    frame = document.createElement("iframe");
    frame.title = demo.dataset.title!;
    frame.allow = "autoplay; fullscreen";
    frame.src = demo.dataset.src!;
    // 初回実行まではタイトル画面を非表示にする
    frame.style.visibility = "hidden";
    stage.replaceChildren(frame);
  };

  const send = () => {
    if (!frame?.contentWindow) return;
    status.textContent = lint(demo, edit.value);
    frame.style.visibility = "";
    frame.contentWindow.postMessage({ type: "ref-demo:play", file, name, code: edit.value }, location.origin);
  };

  /** サンプルコードをプレイヤーで実行する（未起動の場合は起動完了後に実行）。 */
  const run = () => {
    wanted = true;
    open();
    if (ready) send();
    if (play.dataset.again) play.textContent = play.dataset.again;
  };

  window.addEventListener("message", (e) => {
    // origin で送信元を検証する。iOS Safari（WebKit）では e.source が iframe.contentWindow と一致しない場合があるため比較しない
    // （インタラクティブデモは 1 ページにつき 1 つのみ）
    if (e.origin !== location.origin || !frame) return;
    if (e.data?.type === "ref-demo:ready") {
      ready = true;
      if (wanted) send();
    } else if (e.data?.type === "ref-demo:error" && e.data.message) status.textContent = String(e.data.message);
  });

  // デモ領域にポインタやフォーカスが入ったらプレイヤーを先行読み込みする
  for (const ev of ["pointerenter", "touchstart", "focusin"]) demo.addEventListener(ev, open, { once: true, passive: true });

  // ---- エディタ入力・チップ操作 ----

  let timer = 0;
  const changed = (now = false) => {
    paint(view, edit.value);
    mark();
    status.textContent = lint(demo, edit.value);
    clearTimeout(timer);
    // まだ一度も再生していない場合は、テキスト編集だけでは自動実行しない
    if (!wanted) return;
    if (now) run();
    else timer = window.setTimeout(run, SETTLE_MS);
  };
  edit.addEventListener("input", () => changed());

  for (const group of demo.querySelectorAll<HTMLElement>(".pick")) {
    const p = b!.params.find((x) => x.name === group.dataset.param)!;
    for (const v of group.querySelectorAll<HTMLButtonElement>(".pick-value")) {
      v.addEventListener("click", () => {
        const lines = edit.value.split("\n");
        const at = commandLine();
        if (at < 0) return;
        const state = readState(b!, lines[at]!);
        state[p.name] = (state[p.name] ?? p.default) === v.dataset.value && removable(p, lines[at]!) ? null : v.dataset.value!;
        lines[at] = build(b!, lines[at]!, state);
        edit.value = lines.join("\n");
        // チップ選択時はデバウンスせず即座に実行する
        wanted = true;
        changed(true);
      });
    }
  }

  play.addEventListener("click", () => {
    clearTimeout(timer);
    run();
    frame?.focus();
  });

  paint(view, edit.value);
  mark();
}
