import type { EndingScreenApi } from "../plugin.ts";
import type { ScreenTemplates } from "./template.ts";

/**
 * エンディングカード画面（@title-screen ending=）を画面テンプレート（標準または ui.templates.ending）から生成する。
 * 暗転背景の上にエンディング名と終幕表記を表示し、クリックや決定キー（Enter / Space / パッド A）でタイトル画面へ進む。
 * 配色やフォントはテーマ変数（--lm-title-bg / --lm-fg / --lm-accent / --lm-text-font）を参照し、プロジェクト CSS で .lm-ending を上書き可能。
 * 表示名（.lm-ending-name）は title=（未指定時は BAD END 等の種別ラベル）を表示し、title= 指定時は種別ラベルを上部に添える（.lm-ending-kind）。
 * 種別識別子は .lm-ending の data-kind 属性（"bad" 等）にも付与されるため、種別ごとのスタイル切り替えに利用できる。
 * カスタムスクリプト（ui/screens/ending/ending.js）があれば実行し、クローズ時は dispose() で破棄する。
 */
export function createEnding(templates: ScreenTemplates, api: EndingScreenApi): { el: HTMLElement; dispose(): void } {
  const kindLabel = api.title && api.label ? api.label : "";
  const view = templates.screen("ending", {
    fields: {
      name: api.name,
      kind: api.kind,
      "kind-label": kindLabel,
      mark: api.text,
      proceed: api.proceed,
      spoken: [kindLabel, api.name, api.text, api.proceed].filter(Boolean).join(" "),
    },
    roles: { proceed: () => api.close(), close: () => api.close() },
    // テンプレートスクリプトの api.result() 呼び出し時も同様に画面を閉じて進行する（戻り値は使用しない）
    result: () => api.close(),
  });
  const first = view.autofocus;
  if (first) requestAnimationFrame(() => first.focus({ preventScroll: true }));
  return { el: view.el, dispose: view.dispose };
}
