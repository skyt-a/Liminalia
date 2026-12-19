import { basename } from "node:path";
import type { EngineError } from "./engine-protocol.ts";
import type { FolderCheck } from "./folder.ts";
import { tr } from "./i18n.ts";

/**
 * ユーザー向けエラー・案内メッセージの生成モジュール。
 * 何が起きたか（title, message）と具体的な次の対処方法（next）をセットで構成し、専門用語（JSON、ポート番号、プラグインなど）には平易な補足を添える。
 */
export interface Problem {
  title: string;
  message: string;
  next: string;
}

/** ダイアログ詳細欄に表示する本文（message の後に「対処法」セクションを連結した文字列）を組み立てる。 */
export function problemDetail(p: Problem): string {
  return `${p.message}\n\n${tr("対処法", "What to do")}: ${p.next}`;
}

const logHint = () =>
  tr(
    "解決しないときは、メニューの「ヘルプ → 問題を報告…」から報告するか、「ヘルプ → ログを開く」の内容を AI に見せて相談してください。",
    "If it keeps happening, use Help → Report a Problem…, or share the contents of Help → Open Log with an AI assistant.",
  );

/** 選択されたパスが有効な Liminalia プロジェクトでなかった場合に理由と対処法を返す（有効なプロジェクトなら null）。 */
export function folderProblem(check: FolderCheck): Problem | null {
  switch (check.kind) {
    case "project":
      return null;
    case "missing":
      return {
        title: tr("プロジェクトが見つかりません", "Project not found"),
        message: tr(
          `「${check.picked}」が見つかりません。移動したか名前を変更したか、外付けのディスクやクラウドのフォルダが接続されていない可能性があります。`,
          `"${check.picked}" can't be found. It may have been moved or renamed, or an external disk or cloud folder may be disconnected.`,
        ),
        next: tr("「プロジェクトを開く」から、移動先のプロジェクトのフォルダを選び直してください。", "Use Open Project to choose the project folder at its current location."),
      };
    case "inside":
      return {
        title: tr("プロジェクトの中のフォルダが選ばれています", "A folder inside a project was chosen"),
        message: tr(
          `選んだ「${basename(check.picked)}」は、プロジェクト「${check.title}」の中のフォルダです。プロジェクトを開くときは、一つ上の「${basename(check.root)}」フォルダを選びます。`,
          `"${basename(check.picked)}" is a folder inside the project "${check.title}". To open a project, choose the folder one level up, "${basename(check.root)}".`,
        ),
        next: tr(`「${basename(check.root)}」を開くか、選び直してください。`, `Open "${basename(check.root)}" or choose again.`),
      };
    case "contains":
      return {
        title: tr("複数のプロジェクトが入ったフォルダが選ばれています", "A folder containing several projects was chosen"),
        message: tr(
          `選んだ「${basename(check.picked)}」の中に、プロジェクトが ${check.projects.length} つあります（${check.projects.map((p) => `「${p.title}」`).join("")}）。開くのは、プロジェクトごとのフォルダです。`,
          `"${basename(check.picked)}" contains ${check.projects.length} projects (${check.projects.map((p) => `"${p.title}"`).join(", ")}). Open each project's own folder.`,
        ),
        next: tr("開くプロジェクトを選んでください。", "Choose the project to open."),
      };
    case "tyrano":
      return {
        title: tr("TyranoScript のプロジェクトです", "This is a TyranoScript project"),
        message: tr(
          `選んだ「${basename(check.root)}」は、TyranoScript か TyranoBuilder のプロジェクトのフォルダです（Liminalia のプロジェクトではありません）。シナリオと素材をインポートして、新しいプロジェクトを作れます。`,
          `"${basename(check.root)}" is a TyranoScript or TyranoBuilder project folder, not a Liminalia project. You can import its scripts and assets into a new project.`,
        ),
        next: tr("「インポートして新しいプロジェクトを作る」を押すと、保存先とタイトルを決める画面を開きます。", "Press Import into a new project to choose where to put it and its title."),
      };
    case "renpy":
      return {
        title: tr("Ren'Py のプロジェクトです", "This is a Ren'Py project"),
        message: tr(
          `選んだ「${basename(check.root)}」は、Ren'Py のプロジェクトのフォルダです（Liminalia のプロジェクトではありません）。シナリオと素材をインポートして、新しいプロジェクトを作れます。`,
          `"${basename(check.root)}" is a Ren'Py project folder, not a Liminalia project. You can import its scripts and assets into a new project.`,
        ),
        next: tr("「インポートして新しいプロジェクトを作る」を押すと、保存先とタイトルを決める画面を開きます。", "Press Import into a new project to choose where to put it and its title."),
      };
    case "other":
      return {
        title: tr("プロジェクトのフォルダではありません", "Not a project folder"),
        message: tr(
          `「${basename(check.picked)}」にはプロジェクト設定ファイル（liminalia.json）がありません。プロジェクトのフォルダには、liminalia.json と scenario フォルダが入っています。`,
          `"${basename(check.picked)}" has no project settings file (liminalia.json). A project folder contains liminalia.json and a scenario folder.`,
        ),
        next: tr("プロジェクトのフォルダを選び直してください。まだプロジェクトが無いときは「新規プロジェクト」から作成できます。", "Choose a project folder. If you don't have a project yet, make one with New Project."),
      };
    case "broken": {
      if (check.problem.type === "json") {
        const where = check.problem.line ? tr(`${check.problem.line} 行目付近`, `around line ${check.problem.line}`) : tr("どこか", "somewhere");
        return {
          title: tr("プロジェクトの設定ファイルが壊れています", "The project settings file is broken"),
          message: tr(
            `「${basename(check.root)}」のプロジェクト設定ファイル（liminalia.json）の${where}に、書式にエラーがあります（括弧、カンマ、「"」の過不足がよくある原因です）。`,
            `The project settings file (liminalia.json) of "${basename(check.root)}" has a syntax error ${where} (usually a missing or extra bracket, comma, or quote).`,
          ),
          next: tr(
            "liminalia.json をテキストエディタで開いて修正してください。自分で修正できないときは、このファイルを AI に見せて相談するか、メニューの「ヘルプ → 問題を報告…」から報告してください。",
            "Open liminalia.json in a text editor and fix it. If you can't, share this file with an AI assistant or use Help → Report a Problem….",
          ),
        };
      }
      return {
        title: tr("プロジェクトの設定ファイルに必要な項目がありません", "The project settings file is missing an item"),
        message: tr(
          `「${basename(check.root)}」のプロジェクト設定ファイル（liminalia.json）に「${check.problem.label}」（"${check.problem.key}"）がありません。`,
          `The project settings file (liminalia.json) of "${basename(check.root)}" has no "${check.problem.key}" (${check.problem.label}).`,
        ),
        next: tr(`liminalia.json をテキストエディタで開き、"${check.problem.key}": "…" を追加してください。`, `Open liminalia.json in a text editor and add "${check.problem.key}": "…".`),
      };
    }
  }
}

/** エンジンプロセス側（開発サーバー起動、新規プロジェクト作成）で発生したエラーをユーザー向け案内メッセージに変換する。 */
export function engineProblem(e: EngineError): Problem {
  switch (e.code) {
    case "config-broken":
      return {
        title: tr("プロジェクトの設定ファイルが壊れています", "The project settings file is broken"),
        message: tr(
          "プロジェクト設定ファイル（liminalia.json）を読み込めませんでした。括弧、カンマ、「\"」の過不足などで書式にエラーがある可能性があります。",
          'Couldn\'t read the project settings file (liminalia.json). It may have a syntax error such as a missing or extra bracket, comma, or quote.',
        ),
        next: tr(
          "liminalia.json をテキストエディタで開いて修正してください。原因が分からないときは、このファイルを AI に見せて相談するか、メニューの「ヘルプ → ログを開く」で詳細を確認してください。",
          "Open liminalia.json in a text editor and fix it. If you aren't sure what's wrong, share this file with an AI assistant or check Help → Open Log.",
        ),
      };
    case "config-field":
      return {
        title: tr("プロジェクトの設定ファイルに必要な項目がありません", "The project settings file is missing an item"),
        message: e.message,
        next: tr("liminalia.json をテキストエディタで開き、足りない項目を追加してください。", "Open liminalia.json in a text editor and add the missing item."),
      };
    case "port":
      return {
        title: tr("Studio の通信を開始できませんでした", "Couldn't open a connection for Studio"),
        message: tr(
          "プロジェクトを開くための通信を開始できませんでした。ほかのソフトやセキュリティソフトが通信を制限している可能性があります。",
          "Couldn't open the local connection used to open the project. Another app or security software may be blocking it.",
        ),
        next: tr(`アプリを終了して、もう一度開いてください。${logHint()}`, `Quit the app and open it again. ${logHint()}`),
      };
    case "plugin":
      return {
        title: tr("プロジェクトのプラグインを読み込めませんでした", "Couldn't load a project plugin"),
        message: tr(
          `プロジェクトに追加した機能（プラグイン${e.plugin ? `「${e.plugin}」` : ""}）を読み込めませんでした。Studio は開きますが、そのプラグインのコマンドが構文チェックや入力補完に出ないことがあります。`,
          `Couldn't load a feature added to the project (plugin${e.plugin ? ` "${e.plugin}"` : ""}). Studio still opens, but that plugin's commands may not appear in checks or completion.`,
        ),
        next: tr(
          "メニューの「ヘルプ → ログを開く」で詳細を確認するか、ログの内容をプラグインの作者や AI に見せて相談してください。",
          "Check Help → Open Log for details, or share the log with the plugin author or an AI assistant.",
        ),
      };
    case "server":
      return {
        title: tr("Studio を開けませんでした", "Couldn't open Studio"),
        message: tr("Studio の起動処理に失敗しました。詳しい原因はログに記録されています。", "Studio failed to start. Details have been recorded in the log."),
        next: tr(`プロジェクトを開き直してください。${logHint()}`, `Open the project again. ${logHint()}`),
      };
    case "create":
      return {
        title: tr("新規プロジェクトを作成できませんでした", "Couldn't make the new project"),
        message: tr("新しいプロジェクトを作成できませんでした。詳しい原因はログに記録されています。", "Couldn't create the new project. Details have been recorded in the log."),
        next: tr(
          `保存先に書き込めるか（外付けのディスクが外れていないか、書き込みの権限があるか）を確認するか、別の保存先を選択してやり直してください。${logHint()}`,
          `Check that the location is writable (the external disk is connected and you have permission), or choose another location and try again. ${logHint()}`,
        ),
      };
    case "unknown":
      return {
        title: tr("予期しないエラーが発生しました", "Something unexpected happened"),
        message: tr("処理の途中で予期しないエラーが発生しました。詳しい原因はログに記録されています。", "An unexpected error occurred. Details have been recorded in the log."),
        next: logHint(),
      };
  }
}

/** 開発サーバーの起動がタイムアウトした際の案内メッセージを返す。 */
export function timeoutProblem(seconds: number): Problem {
  return {
    title: tr("Studio の起動が終わりません", "Studio is taking too long to start"),
    message: tr(`Studio の起動処理が ${seconds} 秒たっても終わりませんでした。`, `Studio didn't finish starting within ${seconds} seconds.`),
    next: tr(`プロジェクトを開き直してください。${logHint()}`, `Open the project again. ${logHint()}`),
  };
}

/** 稼働中の開発サーバーが予期せず停止した際の案内メッセージを返す。 */
export function stoppedProblem(_code: number | null): Problem {
  return {
    title: tr("Studio の動作が停止しました", "Studio stopped unexpectedly"),
    message: tr(
      "Studio の内部処理が予期せず停止しました。保存済みの内容はファイルに残っています。",
      "Studio's background process stopped unexpectedly. Everything already saved is in your files.",
    ),
    next: tr(`「開き直す」を押してください。${logHint()}`, `Press Reopen. ${logHint()}`),
  };
}
