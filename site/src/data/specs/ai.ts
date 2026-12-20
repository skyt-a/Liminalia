import { bi, type SpecChapter } from "./types";

export const AI_CHAPTERS: SpecChapter[] = [
  {
    id: "ai",
    group: "ai",
    title: bi("Studio の AI エージェント基盤", "Studio AI agent architecture"),
    summary: bi(
      "Studio に統合された AI エージェントの接続プロトコル、相談と依頼、作業コピー分離、対象指定、計画と分割実行、承認とスマホ中継の仕様。",
      "Specifications for Studio's built-in AI agents: protocols, consultation vs. tasks, working-copy isolation, context targets, multi-task plans, and approval gates.",
    ),
    lead: bi(
      "Liminalia Studio は特定の AI サービスやサブスクリプションを同梱せず、作者が手元に導入、ログインしているエージェント（Claude Code、Codex、Antigravity CLI、各種 ACP 対応エージェント）をそのまま接続して動かします。シナリオ上部の「AI」で会話を開けます。会話を広く表示するには左の「AI」を選びます。",
      "Liminalia Studio connects to agents you have installed and signed in to, including Claude Code, Codex, Antigravity CLI and ACP agents. Select AI above the script to open a conversation, or AI in the left sidebar for a wider view.",
    ),
    packages: ["@liminalia/agents", "@liminalia/studio", "@liminalia/editor"],
    sections: [
      {
        id: "protocols",
        title: bi("対応エージェントと接続プロトコル", "Supported agents and connection protocols"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "`@liminalia/agents` は `PATH` 上の組み込み定義、作者が追加したローカルコマンド、および ACP Registry（`npx` / `uvx` 起動）から利用可能なエージェントを検出します。認証と課金は各エージェントの提供元の仕組みをそのまま使います。",
              "`@liminalia/agents` discovers installed binaries on `PATH`, user-registered local commands, and on-demand entries from the ACP Registry (`npx` / `uvx`). Authentication and billing remain strictly with each provider's official CLI.",
            ),
          },
          {
            kind: "table",
            columns: [bi("プロトコル", "Protocol"), bi("主な対象エージェント", "Agents"), bi("通信方式", "Transport")],
            monoCols: [0],
            rows: [
              [bi("claude", "claude"), bi("Claude Agent（`claude`）", "Claude Agent (`claude`)"), bi("公式 Claude Agent SDK による CLI 起動とツール承認", "Installed CLI via the official Claude Agent SDK, with tool approvals")],
              [bi("codex", "codex"), bi("Codex（`codex app-server`）", "Codex (`codex app-server`)"), bi("公式 App Server の双方向 JSON-RPC（モデル、推論レベル選択対応）", "Official App Server JSON-RPC with model and reasoning effort options")],
              [bi("acp", "acp"), bi("Antigravity CLI、Gemini CLI、Devin、Cursor、GitHub Copilot、OpenCode、Qwen Code、goose、Kiro、ACP Registry 各ツール", "Antigravity CLI, Gemini CLI, Devin, Cursor, GitHub Copilot, OpenCode, Qwen Code, goose, Kiro, and ACP Registry agents"), bi("Agent Client Protocol（標準入出力 JSON-RPC、プロジェクト MCP 自動接続）", "Agent Client Protocol over stdio with project MCP tool bridging")],
              [bi("cli", "cli"), bi("Aider および任意のローカルコマンド", "Aider and custom local CLI commands"), bi("引数（`argv`）または標準入力（`stdin`）へのプロンプト受け渡し", "One-shot prompt delivery via `argv` or `stdin`")],
            ],
          },
        ],
      },
      {
        id: "consult-and-tasks",
        title: bi("相談と依頼（作業コピー分離）", "Consultations and isolated tasks"),
        blocks: [
          {
            kind: "defs",
            items: [
              {
                term: bi("相談（読み取り専用）", "Consultation (read-only)"),
                meta: bi("空の一時フォルダ", "Temporary working directory"),
                desc: bi("通常の相談では、エージェントを空の一時フォルダで読み取り専用として起動し、プロジェクト MCP を接続しません。選択行とその前後、話者、立ち絵の差分、素材名、使用中のコマンドを文量の上限内で渡します。演出の提案、メモ展開、コマンドの相談には直前のプレビュー状態も添えます。シナリオの案は挿入前に構文を検査します。", "A regular consultation starts in a temporary folder in read-only mode with no project MCP connection. Studio sends a bounded excerpt, speakers, sprite variants, asset names and commands in use. Direction, memo expansion and command suggestions also include the preceding preview state. Studio checks script proposals before insertion."),
              },
              {
                term: bi("依頼（作業コピー分離と検証ゲート）", "Task (isolated working copy + gate)"),
                meta: bi("git worktree / copy", "git worktree / copy"),
                desc: bi("依頼の送信時に編集中のシナリオと分割表示の保存を待ちます。競合や保存エラーがあれば送信を中止します。新しい作業コピーには保存済みの未コミット原稿も含めます。Git の worktree が使えない場合はフォルダを複製します。素材は可能ならファイルシステムのクローン機能で複製し、使えない場合は通常のコピーを作ります。", "Studio waits for the active script and split editor to save before sending a task. A save conflict or error stops submission. Each new copy includes saved, uncommitted scripts. Studio uses a Git worktree when available and a directory copy otherwise. Assets use independent filesystem clones where supported, with a regular copy as the fallback."),
              },
              {
                term: bi("確認、反映、元に戻す", "Review, adopt, and undo"),
                meta: bi("3-way マージ対応", "3-way merge"),
                desc: bi("案をシナリオ上の差分やテストプレイで確認し、変更ごとに反映できます。複数の案を匿名で比較することもできます。同じ行を作者も編集した場合、競合箇所では「今の行を残す」「案の行を使う」を選べます。反映後は、対象ファイルに新たな編集が入るまで「元に戻す」で直前の反映を取り消せます。", "Review inline diffs, play a draft, compare anonymous alternatives and adopt individual changes. When both sides edit a line, keep the current lines or use the proposed lines. Undo can reverse the latest adoption while the affected files still match the adopted version."),
              },
            ],
          },
          {
            kind: "p",
            text: bi(
              "Studio が依頼用に接続する MCP の `--root` は作業コピーです。作業コピーの外を指すリンクや外部の素材を直接読み込む要求は拒否します。追加の依頼は同じ案で続けます。`cli` は PC での依頼専用です。ローカルコマンドは実行ユーザーの権限で動作し、Studio のツール承認には対応しません。",
              "Studio configures the task MCP server with the working copy as its only `--root`. It rejects links outside that copy and direct imports of external assets. Follow-ups continue on the same draft. The `cli` adapter is for local tasks only. Commands run with the operating system permissions of the user and have no Studio tool approvals.",
            ),
          },
          {
            kind: "p",
            text: bi(
              "変更したテキストがあると、`lim gate` が構文、シナリオテスト、追加行の到達状況を調べます。探索上限に達した行には未確認の印が付きます。チェックに失敗しても案は確認待ちに残り、差分を選んで反映したり、修正を依頼して再チェックしたりできます。",
              "For text changes, `lim gate` checks syntax, runs scenario tests and examines whether added lines can be reached. Lines affected by the exploration limit are marked uncertain. A failed check leaves the draft available for review, selective adoption, follow-up edits and rechecking.",
            ),
          },
        ],
      },
      {
        id: "targets-context",
        title: bi("対象指定、演出メモ展開、素材の AI 配置", "Context targets, stage memos, and AI asset placement"),
        blocks: [
          {
            kind: "list",
            items: [
              {
                key: bi("対象とプレビューの「要素を選択」", "Pinned targets and preview element picker"),
                text: bi("入力欄には現在の選択範囲（破線タグ）に加え、行範囲、シーン、キャラクター、素材、画面パーツ、チェックの指摘を複数固定（実線タグ）して渡せる。プレビュー上の「要素を選択」から立ち絵や背景、UI 要素を直接クリックして対象に追加することもできる。", "Pin multiple line ranges, scenes, characters, assets, screen parts, or diagnostics to a prompt, or click Pick element on the live preview to target any rendered sprite, background, or UI node."),
              },
              {
                key: bi("演出メモ（`// @memo`）の展開", "Expanding `// @memo` stage notes"),
                text: bi("シナリオ中に書いた `// @memo 少し寄って雨音を入れる` のような演出メモから、直前の舞台状態を踏まえて `@camera` や `@se` などの具体的なコマンド案を単体または一括で生成し、インライン差分で適用できる。", "Stage notes written as `// @memo ...` can be expanded individually or in batch into concrete `@camera` and `@se` commands informed by the preceding stage state."),
              },
              {
                key: bi("素材の「AIにおまかせ配置」と「AIで差し替え」", "AI asset placement and replacement"),
                text: bi("素材ドロップ時の追加ダイアログや素材一覧、キャラクター差分欄から、ファイル命名、適切なフォルダへの振り分け、立ち絵の位置合わせ、`cast.json` やシナリオ参照箇所の更新をまとめて依頼でき、追加や変更された素材は確認画面で見比べてから反映できる。", "Dropping or replacing assets can delegate naming, folder placement, sprite framing, and `cast.json` / `.lim` updates to an agent, with visual before/after review before adoption."),
              },
              {
                key: bi("参照資料と指示", "References and project instructions"),
                text: bi("「参照資料と指示」の内容は `.liminalia/shared.json` に保存されます。", "Studio stores shared references and instructions in `.liminalia/shared.json`."),
                items: [
                  {
                    text: bi("相談では有効な資料と指示を参照します。", "Consultations use enabled references and instructions."),
                  },
                  {
                    text: bi("依頼に共通の指示を添えるには、手元の Studio で「依頼のプロンプト前文にも含める」をオンにします。", "Enable the local option to include shared instructions in the task prompt."),
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        id: "plans",
        title: bi("計画と分割実行", "Multi-task plans"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "「計画して分割実行」では、親エージェントがシーン一覧、変数、シーン間の演出を読み、担当範囲と共有事項を提案します。内容を確認し、各タスクの指示、担当、実行順を調整して開始します。子タスクには共通の変数名、ラベル、シーン間で引き継ぐ背景、BGM、立ち絵などを渡します。依存先のタスクがある場合はその結果を作業コピーに重ねます。",
              "Plan and split gives the read-only planner a scene outline, variables and stage transitions. Review the shared instructions and edit each assignment, agent and dependency before starting. Children share variable names, labels and stage information such as backgrounds, BGM and sprites. A dependent task starts with its predecessors’ merged edits in its copy.",
            ),
          },
          {
            kind: "p",
            text: bi(
              "完了した子タスクを番号順に 3-way マージして `lim gate` を実行します。「まとめて確認」には、新しく参照先がなくなった変数やラベル、担当をまたぐシーンで引き継ぐ演出の変化を表示します。演出はコマンドと分岐から推定するため、合流や条件分岐がある箇所は案を再生して確認してください。",
              "Studio merges completed tasks in order using a three-way merge and runs `lim gate`. The review shows newly unresolved variables and destinations, and changes in the stage carried across assignments. Stage estimates use commands and script transitions. Check branching and converging routes in playthroughs.",
            ),
          },
        ],
      },
      {
        id: "approvals-phone",
        title: bi("権限と承認、スマートフォンからの接続", "Permissions, approvals and remote connections"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "エージェントの権限は「編集を自動許可」「毎回確認」「すべて自動許可」から既定値とエージェント別の設定を選べます。承認待ちは種類ごとにまとまり、実行中や承認待ちの途中でもその場で「すべて自動許可」へ切り替えて待機中の操作を再開できます。",
              "Approval policies (`Auto-allow edits`, `Ask every time`, or `Auto-allow all`) can be set globally or per agent, and switched mid-run to immediately resume pending operations.",
            ),
          },
          {
            kind: "p",
            text: bi(
              "0.14.0 以降、スマホでは画面下の「AI」から会話を開きます。定期実行は PC で設定します。LAN と `remote-connect` 経由の接続には、サーバーが同じ制限を適用します。相談、依頼、AI でテストプレイ、差分の確認ができます。依頼は「毎回確認」で始まり、端末から許可できるのは作業コピー内の読み取りとシナリオの編集に対する 1 回限りの承認です。反映できるのはシナリオフォルダ内の `.lim` の追加と変更です。コマンド実行の承認、設定や素材の反映、承認設定の変更は PC で行います。",
              "In 0.14.0 and later, tap AI at the bottom of the phone screen to open conversations. Configure scheduled runs on the computer. The server applies the same restrictions to LAN and `remote-connect` sessions. Both support consultations, tasks, AI test play and diffs. Tasks start with Ask every time. Remote users can approve individual reads inside the working copy and edits to scenario files. They can adopt added or modified `.lim` files in the scenario folder. Command approvals, settings or asset adoption and changes to approval policy require the local Studio session.",
            ),
          },
        ],
      },
    ],
  },
  {
    id: "ai-workflows",
    group: "ai",
    title: bi("AI でテストプレイと物語検証", "AI test play and story verification"),
    summary: bi(
      "AI でテストプレイ（反応、感想、多観点評価、読者チャット）、キャラクターに聞く、読み合わせ、定期実行、設定候補抽出の仕様。",
      "Specifications for AI test play (reactions, multi-axis evaluation, reader chat), Ask character, multi-character rehearsal, routines, and lore harvesting.",
    ),
    lead: bi(
      "Studio には執筆補助だけでなく、AI を「初見のプレイヤー」や「その時点までの記憶だけを持つ登場人物」として動かし、物語のテンポ、伏線、知識の矛盾を検証する専用ワークフローが組み込まれています。いずれも読み取り専用で動作し、プロジェクトのファイルを勝手に書き換えることはありません。",
      "Beyond authoring, Studio runs read-only verification workflows where AI acts as a first-time player or an in-story character constrained to their exact timeline knowledge, surfacing pacing issues, foreshadowing gaps, and continuity errors without modifying project files.",
    ),
    packages: ["@liminalia/studio", "@liminalia/agents", "@liminalia/editor"],
    sections: [
      {
        id: "ai-test-play",
        title: bi("AI でテストプレイ", "AI test play"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "チェック画面の「AI でテストプレイ」では、AI の読者（遊ぶ人の設定）が実際のランタイム上で作品を 1 ページずつ読み進め、選択肢を自分で選びながらページ単位の反応と読後の感想を記録します（保存先はローカルの `.liminalia/playtests.json`）。",
              "In the Check screen's AI test play tab, an AI reader steps through the real runtime page by page, picks choices with stated reasons, and logs inline reactions and post-run impressions to `.liminalia/playtests.json`.",
            ),
          },
          {
            kind: "table",
            columns: [bi("項目", "Aspect"), bi("仕様", "Specification")],
            rows: [
              [bi("モードとルート誘導", "Modes and route guidance"), bi("事前情報なしの初見プレイ（`blind`）と、指定エンディングへ向かうモード（`goal`：全分岐固定の `fixed` または必須分岐のみ誘導する `hybrid`）を選べる。バッドエンド到達時は前の選択肢へ自動で引き返して再開する", "Supports `blind` first-time play and `goal` runs toward a target ending (`fixed` route or `hybrid` essential-branch guidance), automatically backtracking from bad endings up to a retry limit")],
              [bi("8 種類の反応と指摘", "8 reaction types and findings"), bi("感動（`moved`）、笑い（`funny`）、驚き（`surprised`）、予想（`guess`）、答え合わせ（`guessed`）に加え、直す候補の指摘となる退屈（`bored`）、分かりにくい（`confused`）、違和感（`odd`）を行番号付きでシナリオ上に表示する", "Records `moved`, `funny`, `surprised`, `guess`, and `guessed`, plus actionable findings (`bored`, `confused`, `odd`) anchored to exact script lines")],
              [bi("画面キャプチャの併用", "Visual stage snapshots"), bi("テキストだけでなく各ページや選択肢の実際のゲーム画面スクリーンショットを読者 AI に見せてレイアウトや立ち絵の印象も確認できる", "Optionally passes rendered stage screenshots at pages and choices so the AI reader evaluates visual staging alongside text")],
              [bi("会話の引き継ぎ", "Session handoff"), bi("長編でコンテキストが長くなると、そこまでのあらすじと予想を要約して新しいセッションへ自動で引き継ぎ、最後まで完走する", "For long stories, automatically summarizes the plot so far and active predictions into a fresh session handoff")],
              [bi("多観点評価と読者チャット", "Multi-axis evaluation and reader chat"), bi("完走後に複数観点のスコア評価（レーダーチャート）を生成でき、さらにその読者 AI に対して「どこで犯人に気づいたか」などをチャットで質問できる", "Generates multi-axis evaluation scores with radar charts after a run and lets you interview the AI reader in follow-up chat")],
            ],
          },
        ],
      },
      {
        id: "character-ask",
        title: bi("キャラクターに聞くと読み合わせ", "Ask character and dialogue rehearsal"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "シナリオ行の右クリックや AI パネルから「（人物名）に聞く」を開くと、指定した「話の範囲」（選んだ行まで、カーソルの行まで、または台詞とメモだけ）に到達するルートをランタイムで実際に辿り、その時点までに起きた出来事とキャラクター自身のメモ、過去の口調サンプルだけを渡して人物本人として質問に答えさせます。",
              "Opening Ask (character) traces an actual playable route from New Game up to the chosen Story range, feeding only events witnessed up to that line, the character's cast notes, and their spoken line samples so they respond in-voice without future spoilers.",
            ),
          },
          {
            kind: "list",
            items: [
              {
                key: bi("知識境界の検証とルート比較", "Knowledge boundaries and multi-route diffs"),
                text: bi("まだ明かされていない設定を知っている前提で話していないかを確かめられるほか、複数の選択肢ルートでその行に到達したときにキャラクターが知っている情報の差を比較できる。", "Verifies that dialogue never leaks unrevealed plot points, and compares what a character knows across different choice routes reaching the same scene."),
              },
              {
                key: bi("読み合わせ", "Multi-character rehearsal"),
                text: bi("複数の登場人物と状況を指定して掛け合いの会話案を即興生成させ、気に入った台詞の行だけを選んで「シナリオで表示」から取り込める。キャラ別モードでは他キャラクターの非公開メモを互いに伏せた状態で掛け合いを行わせることもできる。", "Improvises back-and-forth dialogue among selected characters for a situation, with an option to isolate each character's private notes from the others, then lets you preview and pick lines to insert."),
              },
            ],
          },
        ],
      },
      {
        id: "routines-lore",
        title: bi("定期実行と設定候補の抽出", "Scheduled routines and lore harvesting"),
        blocks: [
          {
            kind: "defs",
            items: [
              {
                term: bi("定期実行", "Scheduled routines"),
                meta: bi("チェック画面", "Check workspace"),
                desc: bi("「口調のぶれを探す」「伏線の未回収を確認する」などの検査プロンプトをスケジュール登録し、Studio を開いている間に定期実行して指摘一覧へ蓄積する。不要な指摘は無視でき、直すものは「AI で修正」から依頼へ送れる。", "Runs saved inspection prompts on a schedule while Studio is open, collecting findings in the Check screen where each item can be ignored or sent to Fix with AI."),
              },
              {
                term: bi("設定候補の抽出（Lore harvest）", "Lore harvesting"),
                meta: bi(".liminalia/lore-harvest.json", ".liminalia/lore-harvest.json"),
                desc: bi("執筆済みのシナリオ（プロジェクト全体、ファイル、またはシーン単位）から固有名詞、人物関係、場所やルールの設定候補を抽出し、承認したものだけを `lore-notes.md` などの参照資料や `liminalia.json` の用語集（`extra.glossary`）へ追記する。", "Scans scripts by scene, file, or project to extract worldbuilding facts, character traits, and terms, appending approved entries to reference docs or `extra.glossary`."),
              },
            ],
          },
        ],
      },
    ],
  },
  {
    id: "mcp",
    group: "ai",
    title: bi("外部 AI アシスタント連携（MCP、CLI）", "External AI integration (MCP and CLI)"),
    summary: bi(
      "lim mcp が公開する全 MCP ツール仕様、行単位の競合防止編集、起動中の Studio 連携、lim ai-guide と lim context の仕様。",
      "Specification of all MCP tools exposed by lim mcp, conflict-safe line editing, live Studio bridging, lim ai-guide, and lim context.",
    ),
    lead: bi(
      "`lim mcp` は Model Context Protocol（標準入出力）に準拠したローカル MCP サーバーを起動します。Claude Desktop、Claude Code、Codex、Cursor などの外部 AI クライアントから、プロジェクト作成、行単位のシナリオ編集、構文チェック、ヘッドレス実行、スクリーンショット撮影、書き出しまでを一貫して操作できます。",
      "`lim mcp` runs a local Model Context Protocol server over stdio, allowing external assistants such as Claude Desktop, Claude Code, Codex, and Cursor to create projects, edit scripts line by line, run syntax checks, trace routes, capture screenshots, and build releases.",
    ),
    packages: ["@liminalia/cli", "@liminalia/editor"],
    sections: [
      {
        id: "connection",
        title: bi("接続方法とアクセス範囲（--root）", "Connecting and directory boundaries (--root)"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "MCP クライアントに `lim mcp --root <フォルダ>` を登録します。`--root` はプロジェクトを探す場所で、複数指定できます。既定は `~/Liminalia` です。外部クライアントからの素材取り込みでは、コピー元に手元のファイルの絶対パスを指定できます。",
              "Register `lim mcp --root <folder>` in your MCP client. Each `--root` specifies a directory for finding projects. You can specify several directories. The default is `~/Liminalia`. External clients can supply absolute source paths when importing local assets.",
            ),
          },
          {
            kind: "code",
            lang: "json",
            code: `{\n  "mcpServers": {\n    "liminalia": {\n      "command": "lim",\n      "args": ["mcp", "--root", "/Users/you/Liminalia"]\n    }\n  }\n}`,
          },
        ],
      },
      {
        id: "tools",
        title: bi("公開 MCP ツール一覧", "Available MCP tools"),
        blocks: [
          {
            kind: "table",
            columns: [bi("分類", "Category"), bi("ツール名", "Tools"), bi("主な動作", "Behavior")],
            rows: [
              [bi("プロジェクトと案内", "Projects and guides"), bi("`list_projects`、`create_project`、`list_files`、`scenario_guide`、`command_reference`、`open_studio`", "`list_projects`, `create_project`, `list_files`, `scenario_guide`, `command_reference`, `open_studio`"), bi("プロジェクト一覧と新規作成、`.lim` 文法手引きの取得、やりたい言葉からのコマンド検索、Studio の起動", "List or scaffold projects, read the `.lim` authoring guide, query commands by name or intent, and launch Studio")],
              [bi("シナリオの読み書き", "Script editing"), bi("`read_scenario`、`write_scenario`、`edit_scenario`、`restore_scenario`、`fmt`、`apply_fixes`", "`read_scenario`, `write_scenario`, `edit_scenario`, `restore_scenario`, `fmt`, `apply_fixes`"), bi("行番号付きの読み取り、競合防止付きの部分書き換え（`edit_scenario`）、書き込みと同時の全体構文チェック、自動整形と修正適用", "Read numbered lines, apply conflict-checked line edits, auto-run project syntax checks on every write, format, and apply quick fixes")],
              [bi("検査と構造照会", "Checks and queries"), bi("`check_text`、`check`、`query`、`search`、`story_map`、`list_variables`、`list_macros`、`text_stats`", "`check_text`, `check`, `query`, `search`, `story_map`, `list_variables`, `list_macros`, `text_stats`"), bi("保存前のテキスト検査、全体構文チェック、ラベルや変数の参照検索、分岐マップ取得、文字数集計", "Validate unsaved text, run project checks, query symbol references, inspect branch graphs, and count text")],
              [bi("実行、検証、撮影", "Execution and capture"), bi("`trace`、`line_state`、`scene_context`、`reach`、`coverage`、`run_tests`、`screenshot`、`record_video`、`playtest`、`read_playtest_log`、`read_crash_report`", "`trace`, `line_state`, `scene_context`, `reach`, `coverage`, `run_tests`, `screenshot`, `record_video`, `playtest`, `read_playtest_log`, `read_crash_report`"), bi("ヘッドレス進行、任意行の舞台状態と到達ルート取得、`.limtest` と全ルートテスト実行、画面キャプチャと動画録画、書き出し版の自動プレイ検証", "Headless execution, stage state and reaching route inspection, `.limtest` and all-routes runs, screenshots, video capture, and exported build playthroughs")],
              [bi("キャラクター、設定、画面", "Cast, settings, and screens"), bi("`read_cast`、`register_character`、`import_asset`、`read_settings`、`update_settings`、`set_theme`、`rename`、`rename_label`、`list_screens`、`screen_shot`、`copy_screen`、`read_screen_files`、`write_screen_file`、`diff_screen`", "`read_cast`, `register_character`, `import_asset`, `read_settings`, `update_settings`, `set_theme`, `rename`, `rename_label`, `list_screens`, `screen_shot`, `copy_screen`, `read_screen_files`, `write_screen_file`, `diff_screen`"), bi("立ち絵と素材の取り込み登録、`liminalia.json` とテーマの更新、プロジェクト横断リネーム、システム画面テンプレートの編集と撮影", "Register characters and assets, update settings and themes, rename symbols project-wide, and customize or screenshot system screens")],
              [bi("翻訳、収録、拡張、書き出し", "i18n, voice, plugins, and build"), bi("`i18n_sync`、`read_translation`、`write_translation`、`voice_script`、`install_plugin`、`create_plugin`、`migrate`、`build`", "`i18n_sync`, `read_translation`, `write_translation`, `voice_script`, `install_plugin`, `create_plugin`, `migrate`, `build`"), bi("翻訳ファイルの同期と編集、収録用台本の生成、プラグイン追加、書式移行、各プラットフォームへの書き出し", "Sync and edit translations, export voice scripts, scaffold plugins, run migrations, and build releases")],
            ],
          },
        ],
      },
      {
        id: "studio-coexistence",
        title: bi("行単位編集の競合防止と Studio 連携", "Conflict-safe line edits and live Studio sync"),
        blocks: [
          {
            kind: "p",
            text: bi(
              "`edit_scenario` は読み取り時の内容（または期待する元の行）を照合してから行範囲を書き換えるため、AI が読んだあとに作者が Studio 上で同じ箇所を編集していた場合は上書きせず競合を通知します。",
              "`edit_scenario` verifies expected source lines before applying line-range replacements, preventing the AI from silently overwriting edits made in Studio after the file was read.",
            ),
          },
          {
            kind: "p",
            text: bi(
              "外部クライアントで対象のプロジェクトを指定した場合、`screenshot` は起動中の Studio の開発サーバーを利用できます。設定変更とキャラクター登録は MCP 側で Studio と同じ保存処理を使います。Studio 内の依頼用 MCP は作業コピーだけを対象とし、起動中の Studio には接続しません。",
              "For external clients, `screenshot` can use the running Studio server for that project. Settings and character registration use the same save routines as Studio within the MCP process. Task MCP sessions target only their own working copy and do not connect to the running Studio server.",
            ),
          },
        ],
      },
      {
        id: "cli-helpers",
        title: bi("ターミナル連携（lim ai-guide と lim context）", "Terminal workflow helpers (lim ai-guide and lim context)"),
        blocks: [
          {
            kind: "defs",
            items: [
              {
                term: bi("`lim ai-guide [--claude] [--check]`", "`lim ai-guide [--claude] [--check]`"),
                meta: bi("AGENTS.md / CLAUDE.md", "AGENTS.md / CLAUDE.md"),
                desc: bi("ターミナル型のコーディングエージェント向けに、プロジェクトのパス構成と `lim` / `lim mcp` の使い方をまとめた最小限のガイドブロックを `AGENTS.md`（`--claude` 指定時は `CLAUDE.md` も）へ生成、更新する。管理マーカー外の作者の追記はそのまま保持される。", "Generates and updates a marker-delimited Liminalia guide block inside `AGENTS.md` (and `CLAUDE.md` with `--claude`) while preserving any custom instructions written outside the markers."),
              },
              {
                term: bi("`lim context <ファイル:行|ファイル#ラベル>`", "`lim context <file:line|file#label>`"),
                meta: bi("前提コンテキスト抽出", "scene & route extractor"),
                desc: bi("指定した行を含むシーン本文、登場人物、および「はじめから」その行へ到達する選択肢の道筋と到達時点の変数値を Markdown または `--json` で出力する。", "Extracts the surrounding scene lines, active speakers, a concrete choice route from New Game, and the variable values at arrival as Markdown or `--json`."),
              },
            ],
          },
        ],
      },
    ],
  },
];
