# セキュリティに関する報告 / Security policy

## 脆弱性の報告 / Reporting a vulnerability

悪用のおそれがあるセキュリティ上の問題は、公開の Issue や Pull Request には書かないでください。このリポジトリの [Private vulnerability reporting](https://github.com/skyt-a/Liminalia/security/advisories/new) から非公開で報告してください。

Do not report exploitable security vulnerabilities in public issues or pull requests. Submit a private report through [Private vulnerability reporting](https://github.com/skyt-a/Liminalia/security/advisories/new) on this repository.

報告には次の情報を含めてください。未公開の作品原稿、個人情報、認証情報、秘密鍵は含めないでください。

Include the following details, and omit unpublished scripts, personal data, credentials and private keys:

- 対象のパッケージまたはアプリ（Studio、CLI、ランタイム、VS Code 拡張機能など）とバージョン / Affected package or app and version
- 実行環境（OS、ブラウザ）と必要な前提条件 / Operating system, browser and preconditions
- 最小限の再現手順と影響範囲 / Minimal reproduction steps and impact

## 対象の範囲 / Scope

最新のリリースタグと `main` ブランチを対象とします。なお、プロジェクトのプラグインやカスタム画面は制作者が明示的に承認したコードを実行する仕組みです。未承認でのコード実行、承認境界の迂回、プロジェクト外ファイルの不正な読み書き、書き出したゲームでの意図しないスクリプト実行などを脆弱性として扱います。

Reports are accepted against the latest release tag and the `main` branch. Project plugins and custom screens execute code only after explicit author approval; vulnerabilities include unapproved code execution, sandbox or approval bypasses, unauthorized access outside the project directory, and unintended script execution in exported games.
