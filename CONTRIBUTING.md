# 開発への参加 / Contributing

不具合の再現手順、ドキュメントの修正、機能の提案を歓迎します。公開の Issue や Pull Request には、公開してよい短い再現例だけを添えてください。未公開の原稿、個人名、ログイン情報、署名鍵は含めないでください。

Please use a minimal example that you can share publicly. Remove personal data, unpublished work, credentials and signing keys from examples, screenshots and logs.

## ローカルでの確認 / Local checks

Use Node.js from `.nvmrc` and pnpm from the root `packageManager` field. Run `corepack enable pnpm` once, or install the pinned pnpm version directly. Run these commands at the repository root.

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run lint
pnpm run public:check
pnpm test
```

To run the editor against a disposable project, create the project next to the repository.

```sh
pnpm run lim new ../sample-game
pnpm run lim studio ../sample-game
```

The site keeps its own pnpm lockfile to isolate Astro from the engine dependencies. For website changes, run these commands from the repository root.

```sh
pnpm --dir site install --frozen-lockfile
pnpm --dir site run build
pnpm --dir site run check
```

## Architecture checks

[Agentic Engineering Language](https://github.com/0xff-ai/ael/releases/tag/v0.2.0) (AEL 0.2.0) checks selected Studio dependencies, function signatures and test files. The Linux CI job verifies the downloaded binary by SHA-256. Local installation is optional. The CLI is available for macOS and Linux. No agent hooks or background server are needed.

With `ael` on your PATH, run these commands from the repository root.

```sh
ael --no-daemon contract packages/studio/src/server/versions.ts
ael --no-daemon check --strict
pnpm test packages/studio/test/save-integrity.test.ts packages/studio/test/ai-local.test.ts
```

AEL checks the links between the [contracts](.ael/system.k) and their implementations. Run the tests to check behavior. If a contract, signature or linked test changes intentionally, review the change, run `ael --no-daemon lock` and inspect the diff in `.ael/ael.lock`. Keep generated files under `.ael/.gen/` out of commits.

## 寄稿の条件 / Contribution terms

自分で提供する権利のある内容だけを送ってください。自作のコードと文書はこのリポジトリの [MIT ライセンス](LICENSE) で受け入れます。外部素材を含む場合は、出典、ライセンス、改変の有無、必要な表示を明記してください。[素材とブランドの扱い](NOTICE.md)も確認してください。

Only submit work you have the right to contribute. Original code and documentation contributions are accepted under the [MIT License](LICENSE). Identify any external material, its source, its license, modifications and required notices. See [NOTICE.md](NOTICE.md) for assets and branding.
