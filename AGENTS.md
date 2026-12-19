# Working on Liminalia

This guide covers the engine and tools. For a game project, use `lim ai-guide` in that project. Keep the author's instructions outside the generated block.

## Find the right code

- See the [package map](README.en.md#monorepo-structure) for the roles of the packages under `packages/`. The Astro website in `site/` has its own pnpm lockfile.
- For changes to `.lim`, follow the [format rules](docs/design/format-rules.md). Define built-in commands in `packages/lang/src/registry.ts`. Update the [format specification](docs/design/format.md) and tests with the implementation.
- Keep Studio metadata in `.liminalia/`. Keep editor-only state out of scenario files, `cast.json` and `liminalia.json`.
- Put game-specific behavior in the game's plugins. Use original, minimal examples. Keep private projects, their characters and their text out of this repository. Do not reference outside game projects in comments, docs or commits.

## Protect authors' work

- Test with disposable projects. Preserve conflict detection, history and recovery when changing saves or applying AI edits. Cover the case where another editor changes the file before the write.
- Use the fake agents in `packages/agents/test/fixtures/` for tests. Keep authentication with the provider's tools. Preserve the first-use notice, device-local permission for scheduled AI reviews, rate-limit waits and manual resume after account restrictions.
- Preserve restricted mode and the phone permission checks. Do not reintroduce the removed Git management UI, project trust prompt or `reduceMotion` setting unless explicitly requested.

## Interface and distribution

- Follow the [Studio design guide](DESIGN.md) for the editor and the [website design guide](site/DESIGN.md) for the site. Update the corresponding guide when changing shared tokens or layout rules.
- Follow [the Japanese wording guide](docs/design/wording.md). Use established visual novel terms and update English strings when the meaning changes. Avoid middle dots as separators, persistent explanations and decorative English headings.
- Use at most four text sizes, starting at 12 px. Prefer 0.5 px borders.
- Read [NOTICE.md](NOTICE.md) for asset and branding terms. Record the source and license of third-party additions. Liminalia's original code and documentation use the [MIT License](LICENSE).

## Architecture checks

- [AEL contracts](.ael/system.k) cover Studio imports, scheduled AI reviews and scenario saves. Before editing a bound file, inspect its contract with `ael --no-daemon contract <path>` if AEL is installed. See [Contributing](CONTRIBUTING.md#architecture-checks) for local setup.
- Preserve the checks and tests these contracts point to. Review changes to a binding or its verifier before refreshing the lock. AEL does not execute the tests.

## Verify changes

- Use the Node.js version in [`.nvmrc`](.nvmrc). Use the pnpm version pinned in `package.json` and run the [local checks](CONTRIBUTING.md) from the repository root. For a focused test, run `pnpm test packages/studio/test/ai-local.test.ts`.
- Run `pnpm run public:check` after dependency or packaging changes. A file in this repository may be excluded from the CLI, SDK or VS Code extension.
- Comments on configuration types feed the JSON schemas. Regenerate them with `pnpm exec tsx packages/project/scripts/config-schema.ts`. For diagnostic table changes, run `pnpm exec tsx packages/cli/scripts/diagnostic-docs.ts`.
- To verify a local Apple Silicon build without replacing the installed app, run `pnpm run studio:package mac --arch arm64 --no-install --no-archive`. See [release instructions](docs/release.md) for distribution checks.
