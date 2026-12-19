import { createSignal } from "solid-js";
import type { Api } from "./api.ts";
import { errorText } from "./errors.ts";
import { S } from "./strings.ts";

/** ローカル CLI / ACP コマンドをカスタムエージェントとして登録するフォーム（エージェント選択ポップオーバーと設定画面で共用）。 */
export function AddAgent(props: { api: Api; notify(text: string): void; done(): void }) {
  const [name, setName] = createSignal("");
  const [command, setCommand] = createSignal("");
  const [args, setArgs] = createSignal("acp");
  const [protocol, setProtocol] = createSignal<"acp" | "cli">("acp");
  return (
    <form
      class="agents-add"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name().trim() || !command().trim()) return;
        void props.api
          .addAgent({ name: name().trim(), protocol: protocol(), command: command().trim(), args: args().split(/\s+/).filter(Boolean) })
          .then(props.done, (err: unknown) => props.notify(S.agents.failed(errorText(err))));
      }}
    >
      <label>
        {S.agents.addName}
        <input type="text" value={name()} onInput={(e) => setName(e.currentTarget.value)} />
      </label>
      <label>
        {S.agents.addCommand}
        <input type="text" class="mono" value={command()} onInput={(e) => setCommand(e.currentTarget.value)} />
      </label>
      <label>
        {S.agents.addArgs}
        <input type="text" class="mono" value={args()} onInput={(e) => setArgs(e.currentTarget.value)} />
      </label>
      <label>
        {S.agents.addProtocol}
        <select value={protocol()} onChange={(e) => setProtocol(e.currentTarget.value as "acp" | "cli")}>
          <option value="acp">ACP</option>
          <option value="cli">CLI</option>
        </select>
      </label>
      <button type="submit" class="primary">
        {S.agents.add}
      </button>
    </form>
  );
}
