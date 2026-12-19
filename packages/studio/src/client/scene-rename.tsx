import { NAME_PATTERN } from "@liminalia/lang";
import { createSignal, For, Show } from "solid-js";
import { Portal, type JSX } from "@solidjs/web";
import { pushLayer } from "./ui/layers.tsx";
import type { LabelLeftRef, TestRenameResult } from "../protocol.ts";
import { openDialog } from "./confirm-dialog.tsx";
import { S } from "./strings.ts";

/**
 * シーン（ラベル）名変更・移動用のフローティング入力 UI。
 * シーン一覧などの再描画に巻き込まれないよう、入力ポップオーバーを画面上のレイヤーに浮かべて表示する。
 */

/**
 * フローティング入力ポップオーバー（div.scene-rename）を Studio ルートのレイヤーへ追加して body 直下に描画し、
 * 指定座標（x, y）付近へ配置してフォーカスを当てる。finish 呼び出し時にレイヤーを破棄する。
 */
function floatBox(x: number, y: number, make: (finish: (name: string | null) => void) => JSX.Element): Promise<string | null> {
  return new Promise((resolve) => {
    let finished = false;
    let box!: HTMLElement;
    let remove: () => void = () => undefined;
    // DOM 除去時に blur イベントが再度発火する場合があるため、一度だけ確定処理を行う
    const finish = (name: string | null) => {
      if (finished) return;
      finished = true;
      remove();
      resolve(name);
    };
    // Studio ルートのレイヤースタック（ui/layers.tsx）に積み、Portal で body 直下へ描画完了後に位置計測を行う
    remove = pushLayer(() => {
      box = make(finish) as HTMLElement;
      return <Portal>{box}</Portal>;
    });
    const r = box.getBoundingClientRect();
    box.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
    box.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 64))}px`;
    const input = box.querySelector<HTMLInputElement>("input.scene-rename-input");
    input?.focus();
    input?.select();
  });
}

/** シーン名入力ポップオーバーを開く（Enter で確定、Esc または外側クリックでキャンセル）。無効な名前や同一ファイル内での重複時はエラー理由を下部に表示して閉じない。 */
export function askSceneName(x: number, y: number, current: string, taken: readonly string[], title: string = S.scenes.rename): Promise<string | null> {
  return floatBox(x, y, (finish) => <SceneNameBox title={title} current={current} taken={taken} finish={finish} />);
}

export function SceneNameBox(props: { title: string; current: string; taken: readonly string[]; finish(name: string | null): void }) {
  const [problem, setProblem] = createSignal<string | null>(null);
  let input!: HTMLInputElement;
  return (
    <div class="scene-rename" role="dialog" aria-label={props.title}>
      <label class="scene-rename-title">{props.title}</label>
      <input
        ref={(el) => {
          input = el;
          el.value = props.current;
        }}
        type="text"
        class="scene-rename-input mono"
        placeholder={S.scenes.name}
        aria-label={props.title}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") {
            e.preventDefault();
            props.finish(null);
          } else if (e.key === "Enter" && !e.isComposing) {
            e.preventDefault();
            const current = props.current;
            const name = input.value.trim().replace(/^#\s*/, "");
            const why = name === current || name === "" ? null : !NAME_PATTERN.test(name) ? S.scenes.badName(name) : props.taken.includes(name) ? S.scenes.taken(name) : null;
            if (why) {
              setProblem(why);
              return;
            }
            props.finish(name === current || name === "" ? null : name);
          }
        }}
        onBlur={() => props.finish(null)}
      />
      <p class="scene-rename-problem" hidden={problem() === null}>
        {problem()}
      </p>
    </div>
  );
}

/** シナリオファイル名の許容パターン（英数字・_・- およびディレクトリ区切りの /）。 */
const FILE_NAME = /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/;

/**
 * シーンの移動先ファイルを指定するポップオーバーを開く（既存ファイルを候補表示し、未存在の名前なら新規ファイル作成と案内する）。
 * Enter で確定、Esc または外側クリックでキャンセル。except には選択不可とする移動元ファイルを渡す。
 */
export function askSceneFile(x: number, y: number, title: string, files: readonly string[], value: string, except: string): Promise<string | null> {
  return floatBox(x, y, (finish) => <SceneFileBox title={title} files={files} value={value} except={except} finish={finish} />);
}

export function SceneFileBox(props: { title: string; files: readonly string[]; value: string; except: string; finish(name: string | null): void }) {
  const listId = `scene-file-${Math.random().toString(36).slice(2, 8)}`;
  const clean = (text: string) => text.trim().replace(/\.lim$/, "").replace(/^\/+|\/+$/g, "");
  let input!: HTMLInputElement;
  const [name, setName] = createSignal(() => clean(props.value));
  // バリデーションエラー文言は再入力時に非表示にするだけで保持する
  const [problem, setProblem] = createSignal("");
  const [problemShown, setProblemShown] = createSignal(false);
  return (
    <div class="scene-rename" role="dialog" aria-label={props.title}>
      <label class="scene-rename-title">{props.title}</label>
      <input
        ref={(el) => {
          input = el;
          el.value = props.value;
        }}
        type="text"
        class="scene-rename-input mono"
        list={listId}
        placeholder={S.files.name}
        aria-label={props.title}
        autocomplete="off"
        onInput={() => {
          setName(clean(input.value));
          setProblemShown(false);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") {
            e.preventDefault();
            props.finish(null);
          } else if (e.key === "Enter" && !e.isComposing) {
            e.preventDefault();
            const name = clean(input.value);
            const why = name === "" ? null : name === props.except ? S.scenes.moveSame : !FILE_NAME.test(name) ? S.files.badName(name) : null;
            if (why) {
              setProblem(why);
              setProblemShown(true);
              return;
            }
            props.finish(name === "" ? null : name);
          }
        }}
        onBlur={() => props.finish(null)}
      />
      <datalist id={listId}>
        <For each={props.files.filter((f) => f !== props.except)}>{(f) => <option value={f} />}</For>
      </datalist>
      <p class="scene-rename-note" hidden={name() === "" || props.files.includes(name())}>
        {S.scenes.newFile}
      </p>
      <p class="scene-rename-problem" hidden={!problemShown()}>
        {problem()}
      </p>
    </div>
  );
}

/** リネーム時に自動更新できなかったシナリオテストや章ワイルドカード参照を、未更新参照ダイアログ用の形式へ変換する。 */
export function moreLeftRefs(tests: TestRenameResult | undefined, chapters: readonly string[] = []): LabelLeftRef[] {
  return [
    ...(tests?.left ?? []).map((l): LabelLeftRef => ({ file: l.file, line: l.line, reason: "test", config: String(l.line) })),
    ...chapters.map((c): LabelLeftRef => ({ file: "liminalia.json", line: 0, reason: "chapter", config: c })),
  ];
}

/**
 * 自動更新できなかった参照箇所をダイアログで一覧表示する（クリックで該当行へジャンプ）。
 * liminalia.json やテスト定義内の項目は行ジャンプできないため箇所のみ表示する。title 省略時はシーン名変更用の見出しを使う。
 */
export function showLeftRefs(name: string, left: readonly LabelLeftRef[], goto: (file: string, line: number) => void, intro: string = S.scenes.leftIntro, title: string = S.scenes.leftTitle(name)): void {
  void openDialog<void>((_answer, close) => <LeftRefsDialog title={title} intro={intro} left={left} goto={goto} close={close} />, { fallback: undefined });
}

export function LeftRefsDialog(props: { title: string; intro: string; left: readonly LabelLeftRef[]; goto(file: string, line: number): void; close(): void }) {
  return (
    <dialog class="dialog scene-left" aria-labelledby="scene-left-title">
      <h3 id="scene-left-title">{props.title}</h3>
      <p>{props.intro}</p>
      <ul class="scene-left-list">
        <For each={props.left}>
          {(l) => (
            <li>
              {/* liminalia.json 内の項目はエディタ行へジャンプできないため参照箇所のテキストのみ表示する */}
              <Show
                when={l.config}
                fallback={
                  <button
                    type="button"
                    class="ghost mono"
                    onClick={() => {
                      props.close();
                      props.goto(l.file, l.line);
                    }}
                  >
                    {S.lineAt(`${l.file}.lim`, l.line)}
                  </button>
                }
              >
                <span class="mono">{`${l.file}: ${l.config}`}</span>
              </Show>
              <span>{S.scenes.leftReason[l.reason]}</span>
            </li>
          )}
        </For>
      </ul>
      <footer>
        <button type="button" class="primary" onClick={() => props.close()}>
          {S.scenes.leftClose}
        </button>
      </footer>
    </dialog>
  );
}
