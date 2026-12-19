import { createSignal, For, Show } from "solid-js";
import { closeOnOutside, openDialog } from "./confirm-dialog.tsx";
import { S, studioLanguage } from "./strings.ts";
import { Icon } from "./ui/icon.tsx";

/** Web 版 Studio で「書き出し」を実行した際に案内する CLI コマンド定数。 */
const CLI_INSTALL_COMMAND = "npm install -g @liminalia/cli";
const CHROMIUM_INSTALL_COMMAND = "npx playwright install chromium-headless-shell";
const BUILD_COMMAND = "lim build . browser --zip";

interface ExportGuidance {
  encrypted: boolean;
  studioOnly?: { plugins: string[]; save(plugins: string[]): Promise<void> };
}

interface ExportHelpActions extends ExportGuidance {
  retry(): void;
  openEncryption(): void;
}

export class ExportHelpError extends Error {
  constructor(message: string, readonly guidance: ExportGuidance) {
    super(message);
  }
}

/** Web 版での書き出し手順およびデスクトップ版・CLI を使った書き出し案内ダイアログを表示する。 */
export function showExportHelp(notify: (text: string) => void, reason?: string, guidance?: ExportHelpActions): void {
  const T = S.top.exportDialog;
  const copy = async (command: string) => {
    try {
      await navigator.clipboard.writeText(command);
      notify(T.copied);
    } catch {
      notify(T.copyFailed);
    }
  };
  void openDialog<"saved" | "encryption" | null>((answer, close) => (
    <ExportHelpDialog copy={(command) => void copy(command)} close={close} reason={reason} guidance={guidance}
      saved={() => answer("saved")} openEncryption={() => answer("encryption")} />
  ), {
    fallback: null,
    focus: (d) => d.querySelector<HTMLElement>(".export-help-plugins input, footer .primary"),
  }).then((action) => {
    if (action === "saved") {
      notify(T.pluginsSaved);
      guidance?.retry();
    } else if (action === "encryption") guidance?.openEncryption();
  });
}

function CopyCommand(props: { command: string; label: string; copy(command: string): void }) {
  return (
    <div class="export-help-command">
      <code class="mono">{props.command}</code>
      <button type="button" aria-label={props.label} title={props.label} onClick={() => props.copy(props.command)}>
        <Icon name="copy" />
        {S.top.exportDialog.copy}
      </button>
    </div>
  );
}

function ExportHelpDialog(props: {
  copy(command: string): void;
  close(): void;
  saved(): void;
  openEncryption(): void;
  reason?: string | undefined;
  guidance?: ExportGuidance | undefined;
}) {
  const T = S.top.exportDialog;
  const site = studioLanguage() === "en" ? "https://liminalia.skyta.dev/en" : "https://liminalia.skyta.dev";
  const [selected, setSelected] = createSignal<string[]>([]);
  const [saving, setSaving] = createSignal(false);
  const [saveError, setSaveError] = createSignal("");
  async function savePlugins() {
    const studioOnly = props.guidance?.studioOnly;
    if (!studioOnly || saving() || !selected().length) return;
    setSaving(true);
    setSaveError("");
    try {
      await studioOnly.save(selected());
      props.saved();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : T.pluginsSaveFailed);
    } finally {
      setSaving(false);
    }
  }
  return (
    <dialog class="dialog export-help" aria-labelledby="export-help-title"
      onMouseDown={(event) => { if (!saving()) closeOnOutside(event); }}
      onCancel={(event) => { if (saving()) event.preventDefault(); }}>
      <h3 id="export-help-title">{props.reason ? T.failed : T.title}</h3>
      <p class="export-help-intro" style={{ "white-space": "pre-wrap", "overflow-wrap": "anywhere" }}>{props.reason ?? T.intro}</p>
      <Show when={props.guidance?.encrypted}>
        <section class="export-help-way">
          <h4>{T.encryptedHead}</h4>
          <p>{T.encryptedBody}</p>
          <p>{T.encryptedNext}</p>
          <div class="export-help-links">
            <a class="primary" href={`${site}/download/`} target="_blank" rel="noopener noreferrer">{T.downloadStudio}</a>
            <button type="button" disabled={saving()} onClick={() => props.openEncryption()}>{T.encryptedSettings}</button>
          </div>
        </section>
      </Show>
      <Show when={props.guidance?.studioOnly}>
        {(studioOnly) => <section class="export-help-way">
          <h4>{T.pluginsHead}</h4>
          <p id="export-help-plugins-info">{T.pluginsBody}</p>
          <fieldset class="export-help-plugins" aria-label={T.pluginsHead} aria-describedby="export-help-plugins-info" disabled={saving()}>
            <For each={studioOnly().plugins}>{(plugin) => (
              <label>
                <input type="checkbox" checked={selected().includes(plugin)} onChange={(event) => {
                  setSelected((previous) => event.currentTarget.checked ? [...previous, plugin] : previous.filter((item) => item !== plugin));
                }} />
                <code class="mono">{plugin}</code>
              </label>
            )}</For>
          </fieldset>
          <div class="export-help-actions">
            <button type="button" class="primary" disabled={saving() || !selected().length} onClick={() => void savePlugins()}>
              {saving() ? T.pluginsSaving : T.pluginsSave}
            </button>
            <Show when={saveError()}><p role="alert">{saveError()}</p></Show>
          </div>
          <p>{T.pluginsEdit}</p>
        </section>}
      </Show>
      <Show when={!props.guidance?.encrypted}>
        <section class="export-help-way">
          <h4>{T.desktopHead}</h4>
          <p>{T.desktopBody}</p>
          <div class="export-help-links">
            <a class="primary" href={`${site}/download/`} target="_blank" rel="noopener noreferrer">{T.downloadStudio}</a>
          </div>
        </section>
      </Show>
      <section class="export-help-way">
        <details class="export-help-cli">
          <summary>{T.cliHead}</summary>
          <p>{T.cliSetup} <a href={`${site}/docs/start/`} target="_blank" rel="noopener noreferrer">{T.cliGuide}</a></p>
          <CopyCommand command={CLI_INSTALL_COMMAND} label={T.copyInstall} copy={props.copy} />
          <p class="export-help-build">{T.cliBody}</p>
          <CopyCommand command={BUILD_COMMAND} label={T.copyBuild} copy={props.copy} />
          <details class="export-help-chromium">
            <summary>{T.chromiumSummary}</summary>
            <p>{T.chromiumBody}</p>
            <CopyCommand command={CHROMIUM_INSTALL_COMMAND} label={T.copyChromium} copy={props.copy} />
          </details>
        </details>
      </section>
      <footer>
        <button type="button" class="primary" disabled={saving()} onClick={() => props.close()}>
          {T.close}
        </button>
      </footer>
    </dialog>
  );
}

export function chooseExportFormat<T>(
  title: string,
  choices: readonly { title: string; detail: string; value: T }[],
): Promise<T | null> {
  return openDialog<T | null>((choose, close) => (
    <dialog class="dialog portable-export" aria-labelledby="portable-export-title" onMouseDown={closeOnOutside}>
      <h3 id="portable-export-title">{title}</h3>
      <div class="portable-formats">
        <For each={choices}>{(choice) => (
          <button type="button" onClick={() => choose(choice.value)}>
            <strong>{choice.title}</strong>
            <span>{choice.detail}</span>
          </button>
        )}</For>
      </div>
      <footer><button type="button" onClick={close}>{S.confirm.cancel}</button></footer>
    </dialog>
  ), { fallback: null, back: true, focus: (dialog) => dialog.querySelector<HTMLElement>(".portable-formats button") });
}
