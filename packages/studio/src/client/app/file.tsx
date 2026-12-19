import { useContext } from "solid-js";
import type { AutoLayoutRules } from "@liminalia/lang";
import { AppContext, ShellContext } from "./context.ts";
import { FlowHead } from "./desk.tsx";
import { S } from "../strings.ts";
import type { Look } from "../look.tsx";
import type { FactsVarEdit } from "../stage-vars-control.ts";
import { FilmList } from "../panes/filmstrip.tsx";
import { FlowView } from "../panes/flow.tsx";
import { FactsView } from "../panes/facts.tsx";
import { ImportTextDialog, type ImportTextHandle } from "../panes/import-text.tsx";

/** 開いているファイルに関連する各セクションが初期化層（app/assemble.ts）から受け取る操作とヘルパー群。 */
export interface FileParts {
  look: Look;
  /** 開いているファイルの指定行へジャンプする（フィルムストリップや演出フローからの移動用）。 */
  goto(line: number): void;
  /** ステージ状態パネルからプレビュー上の変数値を一時変更して試すためのインターフェース。 */
  varEdit: FactsVarEdit;
  /** プロジェクトの立ち絵自動配置ルール（liminalia.json の autoLayout）を返す。 */
  autoLayout(): AutoLayoutRules | undefined;
}

/**
 * 画面下部のフィルムストリップ（section.filmstrip）。
 * サムネイル列は store.file のデバウンス済み行テーブルと持続トラックから構築し、現在ページのハイライトのみカーソル行に追従させることでカーソル移動時の再生成を避ける。
 */
export function FilmSection() {
  const app = useContext(AppContext);
  const shell = useContext(ShellContext);
  const parts = shell.parts!.file;
  const f = app.store.file;
  return (
    <section class="filmstrip" aria-label={S.film.title} ref={(el) => (shell.refs.film = el)}>
      <FilmList table={f.filmTable} track={f.filmTrack} cursor={f.cursor} reveal={f.filmReveal} look={parts.look} goto={(line) => parts.goto(line)} />
    </section>
  );
}

/** 右ペイン末尾の演出フローセクション。本文ページ以外の行ではセクションごと非表示にし、ヘッダークリックで他のペインと同様に折りたたむ。 */
export function FlowSection() {
  const app = useContext(AppContext);
  const shell = useContext(ShellContext);
  const parts = shell.parts!.file;
  const flow = app.store.file.flow;
  return (
    <section class={["pane flow", { collapsed: shell.state().closed.includes("flow") }]} hidden={!flow().model || flow().line === null}>
      <FlowView
        model={() => flow().model}
        line={() => flow().line}
        now={() => flow().now}
        goto={(line) => parts.goto(line)}
        head={{ wrap: (heading) => <FlowHead heading={heading} />, toggle: () => shell.act.togglePanel("flow") }}
      />
    </section>
  );
}

/** 右ペインの「この行の状態」セクション（実プレイ状態かどうかの played 表示は内部コンポーネント側で付与する）。 */
export function FactsSection() {
  const app = useContext(AppContext);
  const shell = useContext(ShellContext);
  const parts = shell.parts!.file;
  const f = app.store.file;
  return (
    <section class="pane facts" aria-label={S.facts}>
      <FactsView
        line={f.facts}
        file={f.name}
        autoLayout={() => parts.autoLayout()}
        edit={() => parts.varEdit}
        usedSystem={app.store.project.variables.used}
        look={parts.look}
        goto={(file, line) => void app.dispatch({ type: "file/open", file, line })}
      />
    </section>
  );
}

/** テキスト・表インポートオーバーレイが初期化層から受け取るデータ取得・挿入操作インターフェース。 */
export interface ImportTextParts {
  speakers(): readonly string[];
  sourceLanguage(): string;
  language(): string;
  insert(lines: string[]): void;
  createFile(name: string, text: string): Promise<void>;
  addSpeakers(names: string[]): Promise<void>;
  notify(text: string): void;
  close(): void;
  /** マウント時にオーバーレイ表示制御ハンドルを一度だけ登録する。 */
  handle(h: ImportTextHandle): void;
}

/** テキスト・表の一括インポート用モーダルオーバーレイ（外側クリックで閉じる）。 */
export function ImportTextOverlay() {
  const app = useContext(AppContext);
  const shell = useContext(ShellContext);
  const parts = shell.parts!.importText;
  const f = app.store.file;
  return (
    <div class="overlay" hidden={!f.importOpen()} onMouseDown={(e) => e.target === e.currentTarget && parts.close()}>
      <ImportTextDialog
        open={f.importOpen}
        speakers={() => parts.speakers()}
        sourceLanguage={() => parts.sourceLanguage()}
        language={() => parts.language()}
        file={f.name}
        insert={(lines) => parts.insert(lines)}
        createFile={(name, text) => parts.createFile(name, text)}
        addSpeakers={(names) => parts.addSpeakers(names)}
        notify={(text) => parts.notify(text)}
        close={() => parts.close()}
        handle={(h) => parts.handle(h)}
      />
    </div>
  );
}
