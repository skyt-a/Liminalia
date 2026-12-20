---
title: Check the scenario in CI
category: release
order: 10
summary: Run lim check, lim test and lim playtest with GitHub Actions on every push and PR, and mark the lines with problems
---

If you manage your project on GitHub, you can automatically run the scenario check, the script tests, and a check that plays the exported game to the end, on every push and PR. When there's a problem, its line is marked in the PR's diff view.

## Add the template

1. Add the workflow template.
   - **New project**: `lim new <folder> --ci` puts `.github/workflows/liminalia-check.yml` and starter script tests in place.
   - **Existing project**: copy [`en/liminalia-check.yml`](https://github.com/skyt-a/Liminalia/blob/main/templates/ci/en/liminalia-check.yml) (or [`liminalia-check.yml`](https://github.com/skyt-a/Liminalia/blob/main/templates/ci/liminalia-check.yml) for Japanese output) from the [public templates](https://github.com/skyt-a/Liminalia/tree/main/templates/ci) into `.github/workflows/liminalia-check.yml`.
   - Templates for browser export ([`liminalia-export.yml`](https://github.com/skyt-a/Liminalia/blob/main/templates/ci/liminalia-export.yml)) and publishing ([`liminalia-publish.yml`](https://github.com/skyt-a/Liminalia/blob/main/templates/ci/liminalia-publish.yml)) are in the same folder.
2. The workflow installs `@liminalia/cli` from npm, pinned by `LIMINALIA_ENGINE_VERSION`. No private repository access or token is needed.
3. Commit and push.

The template does the following, in order.

1. Checks out the project (with its Git LFS assets) and installs `@liminalia/cli` at `LIMINALIA_ENGINE_VERSION` from npm
2. `lim check . --github --strict`, `lim fmt . --check`, `lim coverage .`
3. Runs the [script tests](/en/howto/script-test/) (`tests/*.limtest`) with `lim test . --github`
   - Verifies any recorded save fixtures in `tests/saves/` still load
   - Marks the line in the test file when something isn't as expected (does nothing if there are no tests)
4. Installs Chromium, then exports the browser version and plays it to the end with `lim playtest . --rebuild --runs 2`
   - If it gets stuck, keeps a screenshot of that moment as an artifact
   - Multilingual projects can also run `lim overflow . --github` to check for text overflow and ruby collisions across languages

## Run the check for CI

```bash
lim check --github --strict --lang en
```

![The output of lim check --github --strict --lang en. Warning lines also appear as ::warning annotations, and it ends in failure with ::error.](/shots/en/h-ci-check.webp)

| Option | What it does |
|---|---|
| `--github` | Also prints the problems it finds as GitHub Actions annotations (`::error` for errors, `::warning` for warnings, `::notice` for information) |
| `--strict` | Fails even when there are only warnings |

Each annotation includes the file and line. In the PR's diff view, errors and warnings appear next to the lines with problems. The suggested fix goes on the second line of the annotation. `--lang en` gives the messages in English. Without it, they are in Japanese.

`--strict` is meant for CI. The check before a normal export (`lim build`) still stops only on errors, as before.

## Run every branch

`lim coverage` runs every file, choosing differently each time, and shows how much of the text was displayed. It also runs from "New Game" across files, carrying variables over, and shows which endings were reached and which weren't.

For `lim playtest`, which plays the exported game to the end, see [Play an exported game to the end automatically](/en/howto/playtest/).
