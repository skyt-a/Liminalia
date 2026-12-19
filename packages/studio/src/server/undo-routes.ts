/**
 * 開発サーバーの全変更系エンドポイント（非 GET、`./index.ts` のルート分岐）と Studio の ⌘Z（Undo）方式の対応表。
 * エンドポイント追加時は必ずここへ分類を登録する（未登録ルートや、`journal` 指定で Undo テストが欠けているルートは `test/file-undo.test.ts` で検出される）。
 *
 * - `journal`: レスポンスの `undo` ID（`./file-undo.ts` のジャーナル）により素材ファイルと設定の双方を元の状態へ戻す
 * - `config`: クライアント側で `liminalia.json` や翻訳ファイルの変更前後スナップショットを保持して戻す（`client/api.ts` の `tracked` / `undoGroup`）
 * - `editor`: シナリオ編集。CodeMirror の Undo 履歴およびクライアント側が保持する変更前後テキストで戻す
 * - `output`: プロジェクト本体ファイルを変更しない操作（エクスポート・検証・`.liminalia` 内ログ記録・ファイラ表示）
 * - `none`: ⌘Z の対象外とする操作（各行のコメントに理由を明記）
 */
export type UndoKind = "journal" | "config" | "editor" | "output" | "none";

export const WRITE_ROUTES: Readonly<Record<string, UndoKind>> = {
  // ---- サーバー側ジャーナルで素材ファイルも設定も ⌘Z 復元する操作 ----
  "POST /asset": "journal",
  "POST /assets/rename": "journal",
  "POST /assets/replace": "journal",
  "POST /assets/trash": "journal",
  "POST /assets/trash-many": "journal",
  "POST /ui/theme": "journal",
  "POST /ui/css-rule": "journal",
  "PUT /ui/css": "journal",
  "POST /cast/rename": "journal",
  "POST /screens/copy": "journal",
  "POST /screens/script": "journal",
  "PUT /screens/file": "journal",
  "POST /screens/reset": "journal",
  "POST /agents/lore-harvest/apply": "journal",
  "POST /undo/apply": "output",

  // ---- クライアント側で設定ファイルの変更前後を記録して ⌘Z 復元する操作 ----
  "POST /settings": "config",
  "POST /extra": "config",
  "PUT /i18n/file": "config",
  "POST /i18n/languages": "config",
  "POST /plugins": "config",
  "POST /ui": "config",
  "POST /command-defaults": "config",
  "POST /variables/set": "config",
  "PUT /part-file": "config",

  // ---- シナリオエディタ側で Undo 管理する操作 ----
  "PUT /file": "editor",

  // ---- プロジェクト本体ファイルを変更しない出力・検査系操作 ----
  "POST /shot": "output",
  "POST /shot/play": "output",
  "POST /profile": "output",
  "POST /search": "output",
  "POST /check": "output",
  "POST /sweep/draft": "output",
  "POST /coverage/stream": "output",
  "POST /coverage": "output",
  "POST /assets/requests": "output",
  "POST /assets/compress-audio": "output",
  "POST /assets/reveal": "output",
  "POST /assets/reveal-file": "output",
  "POST /files/reveal": "output",
  "POST /i18n/export": "output",
  "POST /voice-script": "output",
  "POST /script-export": "output",
  "POST /plugins/reveal": "output",
  "POST /plugins/guide/reveal": "output",
  "POST /reload": "output",
  "POST /regress": "output",
  "POST /agents/lore-harvest/run": "output",
  "POST /agents/lore-harvest/ignore": "output",

  // ---- ⌘Z の対象外とする操作 ----
  "POST /voice-lock": "none", // ボイス番号の固定は収録台帳として維持するため対象外（解除する場合は voice-lock.json を直接編集する）
  "POST /stats/ignore": "none", // 表記ゆれの除外は同一一覧上の「除外を取り消す」から戻せる
  "POST /stats/unignore": "none", // 表記ゆれ除外の解除は同一一覧上から再度除外できる
  "POST /check/severity": "none", // チェック画面の「この種類を出さない」は同画面の設定フィルタからいつでも解除できる
  "POST /scenes": "none", // シーン情報は同じ入力欄からいつでも再編集できる
  "PUT /data": "none", // プロジェクトデータ（data/*.json）はデータ画面または変更履歴（.liminalia/history/@data）から復元する
  "POST /assets/restore": "none", // ゴミ箱からの復元操作自体がロールバック手段であるため
  "POST /assets/folder": "none", // 空フォルダの作成のみ（不要ならゴミ箱へ移動して削除できる）
  "POST /assets/samples": "none", // 追加したサンプル素材は素材画面からまとめてゴミ箱へ移動できる
  "POST /files/create": "none", // 新規作成したシナリオファイルはシーン一覧からゴミ箱へ移動できる
  "POST /files/duplicate": "none", // 複製したシナリオファイルはシーン一覧からゴミ箱へ移動できる
  "POST /files/rename": "none", // シナリオファイル名の変更は逆方向のリネーム操作で参照ごと戻せる
  "POST /labels/rename": "none", // シーン（ラベル）名の変更は逆方向のリネーム操作で参照ごと戻せる
  "POST /scenes/move": "none", // シーンの別ファイル移動は逆方向の移動操作で戻せる
  "POST /files/trash": "none", // シナリオのゴミ箱移動はゴミ箱から復元できる
  "POST /i18n/import": "none", // 翻訳インポートは翻訳ファイルの変更履歴から復元する
  "POST /plugins/create": "none", // 新規作成したプラグインフォルダは OS ファイラから削除する
  "POST /plugins/update": "none", // プラグインの名前・説明は同じ編集欄から再編集できる
  "POST /plugins/install": "none", // 導入した公式プラグインはプラグイン画面から無効化・削除できる
  "POST /plugins/guide/step": "none", // 導入ガイドの手動完了チェックは同じステップのボタンからトグル解除できる（ローカル専用状態）
  "POST /ui/theme/save": "none", // 保存したカスタムテーマはテーマ一覧からゴミ箱へ移動できる
  "POST /ui/theme/trash": "none", // ゴミ箱へ移動したカスタムテーマはゴミ箱から復元できる
  "POST /macros/rename": "none", // マクロ名の変更は逆方向のリネーム操作で参照ごと戻せる
  "POST /variables/rename": "none", // 変数名の変更は逆方向のリネーム操作で参照ごと戻せる
  "PUT /studio-state": "none", // Studio 用の設定・メタデータ保存（顔切り抜き・キャラクターメモなど）
  "POST /reviews": "none", // レビューコメントはレビュー画面上で編集・削除する
  "POST /agents/attachments": "none", // プロジェクト外の一時添付ストアへの保存のみ（作品ツリーは変更しない）
  "POST /agents/tasks": "none", // AI タスク実行は作業コピー上で行われ作品ツリーを直接変更しない（反映時はシナリオ変更履歴に旧版が残る）
  "POST /agents/consult": "none", // AI 相談は読み取り専用（提案の適用時はクライアントの ScriptWriter 経由で書き込み、通知の「元に戻す」やエディタ履歴で戻せる）
  "POST /agents/task": "editor", // AI 案の反映は StudioWorkspace 経由で書き込み変更履歴に残るほか、通知バーの「元に戻す」（POST /agents/adopt/undo、.liminalia/adopt-undo）で一括ロールバック可能
  "POST /agents/adopt/undo": "none", // AI 案反映のロールバック操作自体（⌘Z スタックには積まず、ロールバック後は同じ提案を再度反映可能）
  "POST /agents/phone/answer": "none", // スマホからの承認応答は作業コピー上のエージェントへ伝えるのみで作品本体は変更しない
  "POST /agents/phone/cancel": "none", // スマホからのタスク停止は作業コピー上のエージェントを止めるのみで作品本体は変更しない
  "POST /agents/phone/adopt": "none", // スマホからの反映は StudioWorkspace 経由で変更履歴に旧版が残り、PC クライアントには外部変更として届くためエディタ ⌘Z スタックには積まない
  "POST /agents/phone/discard": "none", // スマホからの案破棄は作業コピーを削除するのみで作品本体は変更しない（反映済みシナリオは維持）
  "POST /agents/storage": "none", // 作業コピーの整理。プロジェクトと反映の控えは変更しない。
  "POST /agents/notice": "none", // ローカル PC 上でのエージェント一時停止状態の解除のみ（プロジェクトは変更しない）
  "POST /agents/routines/approval": "none", // ローカルエージェントの登録はプロジェクト外の個人設定
  "POST /agents/resume": "none", // ローカルエージェントの登録解除はプロジェクト外の個人設定
  "POST /agents/local": "none", // 定期実行は読み取り専用（実行履歴は .liminalia 内にのみ記録）
  "POST /agents/local/remove": "none", // 無視した指摘の記録は .liminalia 内のみ
  "POST /agents/routines/run": "output", // AI テストプレイは読み取り専用（実行履歴は .liminalia 内にのみ記録）
  "POST /agents/routines/ignore": "output", // キャラクター知識の抽出は読み取り専用（結果は Studio キャッシュにのみ保存）
  "POST /agents/playtests/start": "output", // 中断・失敗した AI テストプレイの再開は読み取り専用（結果は .liminalia 内にのみ記録）
  "POST /agents/character-knowledge": "output", // 実行中テストプレイの一時停止のみ（作品本体は変更しない）
  "POST /agents/playtests/resume": "output", // 一時停止中テストプレイの再開のみ（作品本体は変更しない）
  "POST /agents/playtests/pause": "output", // 実行中テストプレイの中断のみ（作品本体は変更しない）
  "POST /agents/playtests/unpause": "output", // 無視した反応の記録は .liminalia 内のみ
  "POST /agents/playtests/cancel": "output", // テストプレイ履歴の削除（.liminalia 内の記録のみ、作品本体は変更しない）
  "POST /agents/playtests/ignore": "output", // テストプレイの多観点シナリオ評価（.liminalia 内の記録のみ、作品本体は変更しない）
  "POST /agents/playtests/remove": "output", // テストプレイ後の AI 読者チャット（.liminalia 内の記録のみ、作品本体は変更しない）
  "POST /agents/playtests/evaluate": "output", // チャット履歴のリセット（.liminalia 内の記録のみ、作品本体は変更しない）
  "POST /agents/playtests/chat": "output", // 「キャラクターに聞く」の指定行への到達可能性チェックのみ（作品本体は変更しない）
  "POST /agents/playtests/chat/reset": "output", // 作業コピーの素材反映（上書き前の元素材はゴミ箱へ退避され、画面の「元に戻す」または POST /agents/adopt/undo で復元可能）
  "POST /agents/character/reach": "output", // 上書き素材のロールバック操作自体（退避された新素材もゴミ箱から復元可能）
  "POST /agents/assets/adopt": "none", // 作業コピーのディレクトリをファイラで開くのみ（作品本体は変更しない）
  "POST /agents/assets/restore": "none", // 作業コピー上でテストプレイ用の一時セーブを生成するのみ（作品本体は変更しない）
  "POST /agents/reveal": "output", // 計画のサブタスク分割は読み取り専用（記録はプロジェクト外ストア）
  "POST /agents/play": "output", // 計画レコードの編集のみ（作品本体は変更しない）
  "POST /agents/plan": "none", // サブタスクは個別作業コピー上で動作し作品本体を直接変更しない（反映時は通常の反映経路で履歴が残る）
  "POST /agents/plan/update": "none", // 実行中サブタスクの停止のみ（作品本体は変更しない）
  "POST /agents/plan/start": "none", // 失敗・中断したサブタスクの別作業コピーでの再実行のみ（作品本体は変更しない）
  "POST /agents/plan/stop": "none", // 独立したプレイヤーウィンドウでの記録再生のみ
  "POST /agents/plan/retry": "none", // レビューコメントへのスクリーンショット添付（コメントと一緒にレビュー画面から削除可能）
  "POST /reviews/replay": "none", // インポートしたフィードバックはレビュー画面から削除可能
  "POST /reviews/shot": "none", // コメントに付けたスクリーンショットは、コメントと一緒に、その画面で消す
  "POST /reviews/import": "none", // 取り込んだ指摘は、レビューの画面で消す
};
