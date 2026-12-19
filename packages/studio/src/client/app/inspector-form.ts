import { normalizeBooleanArgs } from "@liminalia/lang";
import { referenceUrl, type ProjectInfo } from "../../protocol.ts";
import { uploadAsset } from "../asset-import.ts";
import { cameraTargetContext } from "../camera-gizmo.tsx";
import type { CardTarget } from "../editor/cards.tsx";
import { specFor } from "../editor/complete.tsx";
import { analysisField } from "../editor/context.ts";
import type { EditorState } from "@codemirror/state";
import { errorText } from "../errors.ts";
import { parseCommandLine } from "../model/cues.ts";
import { findInlineCommands } from "../model/rewrite.ts";
import type { InspectorBody } from "../panes/inspector.tsx";
import { S, studioLanguage } from "../strings.ts";
import type { StudioApp } from "./context.ts";

/** 指定コマンドの公式リファレンス URL を返す（組み込み・標準コマンドのみ対象とし、マクロやプラグインコマンドは null）。 */
export function docUrl(project: ProjectInfo, name: string): string | null {
  const source = project.commandSources[name];
  return source === "core" || source === "std" ? referenceUrl(name, studioLanguage()) : null;
}

/** 編集対象コマンドの現在のソース文字列を返す（該当行からコマンドが消えている場合は null）。 */
export function inspectedSource(state: EditorState, t: CardTarget | null): string | null {
  if (!t) return null;
  const doc = state.doc;
  if (t.line > doc.lines) return null;
  const text = doc.line(t.line).text;
  if (t.inline) {
    const found = findInlineCommands(text).find((c) => c.from === t.inline!.from);
    return found ? found.source : null;
  }
  const cmd = parseCommandLine(text);
  return cmd ? text.trim().replace(/^@/, "") : null;
}

/**
 * コマンド編集フォームの表示モデルを構築する（store.inspector.body の memo 内で対象やシナリオの変化時に評価される純粋処理）。
 * ファイル未オープン時は null を返し、revealAsset が有効な環境では素材をフォルダで開くコールバックを付与する。
 */
export function inspectorForm(app: StudioApp, t: CardTarget, revealAsset: boolean): InspectorBody | null {
  const { store, tools, dispatch } = app;
  const file = store.file.peekName();
  if (!file) return null;
  const state = tools.script.editor!.state;
  const source = inspectedSource(state, t);
  if (source === null) return { kind: "gone" };
  const project = store.project.peek()!;
  const name = /^([a-z][a-z0-9-]*)/.exec(source)?.[1] ?? "";
  const spec = specFor(state, name);
  const { lines, table } = state.field(analysisField);
  // target 型パラメータを持たないコマンドでは全ファイルのラベル一覧収集を省略する
  const needsTargets = spec ? Object.values(spec.params).some((p) => p.type.kind === "target") : false;
  const targets = needsTargets
    ? [
        ...table.flatMap((info) => (info.kind === "label" && info.name ? [`#${info.name}`] : [])),
        ...project.files.filter((f) => f.file !== file).flatMap((f) => [f.file, ...f.labels.map((l) => `${f.file}#${l.name}`)]),
      ]
    : [];
  return {
    kind: "form",
    src: {
      file: `${file}.lim`,
      line: t.line,
      source,
      spec,
      docUrl: docUrl(project, name),
      cast: project.cast,
      assets: project.assets,
      assetUrl: tools.look.assetUrl,
      ...(revealAsset ? { revealAsset: (kind: string, path: string) => void tools.api.revealAssetFile(kind, path).catch((e: unknown) => tools.notify(errorText(e))) } : {}),
      pluginActions: (asset) => tools.plugins.assetActions(asset),
      upload: async (folder, f) => {
        try {
          const written = await uploadAsset(tools.api, folder, f.name, f);
          if (!written) return null;
          tools.notify(S.assets.uploaded(1));
          // 新規追加した素材が補完候補と欠落チェックに即座に反映されるよう、プロジェクト情報を再取得してからパスを返す
          await dispatch({ type: "project/reload" });
          return written.path;
        } catch (e) {
          tools.notify(S.dropImport.failed(errorText(e)));
          return null;
        }
      },
      targets,
      look: tools.look,
      ...(name === "camera" ? { cameraContext: () => cameraTargetContext(app, t) } : {}),
      used: (param) => {
        const out = new Set<string>();
        if (!spec) return [];
        table.forEach((info, i) => {
          if (info.kind !== "command" || info.name !== name) return;
          const cmd = parseCommandLine(lines[i]!);
          if (!cmd) return;
          let position = 0;
          for (const a of normalizeBooleanArgs(spec, cmd.args)) {
            const n = a.key ?? spec.positional[position++];
            if (n === param && a.value.kind === "string") out.add(a.value.value);
          }
        });
        return [...out].sort();
      },
    },
  };
}
