/**
 * コマンドリファレンス上で編集したコマンド行をリロードなしで即時再生するデモ専用 Web プラグイン。
 * scripts/prepare-ref-demo.mjs によって ref-demo/plugins/ref-run/web.js へコピーされ、同ディレクトリの table.json を参照する。
 *
 * リファレンスページ（src/scripts/ref-demo.ts）はデモプレイヤー iframe を 1 つだけ待機状態で保持し、パラメータ変更のたびに postMessage を送る:
 *
 *   { type: "ref-demo:play", file: "ref", name: "chara", code: "@chara アカリ smile at=left" }
 *
 * 受信すると対象コマンドのラベル（`# chara`）配下のサンプル行（table.json の lines）を code に差し替え、ステージを初期状態へリセットしてラベル先頭から再実行する。
 * iframe を再読み込みしないため 2 回目以降は即座に再生される。メッセージは同一オリジンの親ウィンドウからのみ受け付ける。
 * プレイヤー起動完了時に `{ type: "ref-demo:ready" }` を、再生中のランタイムエラー発生時に `{ type: "ref-demo:error" }` を親ウィンドウへ通知する。
 *
 * 親ページからは `?start=ref#standby&standby=1` で起動し、`# standby` ラベルで待機しつつ共通ステージ画像をプリロードしておく。
 *
 * また自動検証（scripts/check-ref-demo.ts）向けに `?start=` と `?run=<line>` クエリでの起動にも対応する。
 * 任意のシナリオ注入を防ぐため、`?run=` の行は元のサンプル行に含まれるトークンと table.json の許可トークンのみで構成されている場合だけ受け付ける。
 */
import { initialStage } from "@liminalia/runtime";
import table from "./table.json";

/** ダブルクォート内の空白を保持したままコマンド行をトークン配列に分割する。 */
const tokensOf = (line) => line.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];

function accepts(entry, name, line) {
  if (!entry.base || line.length > 400 || /[\r\n]/.test(line)) return false;
  const [head, ...rest] = tokensOf(line);
  if (head !== `@${name}`) return false;
  const allowed = new Set(entry.tokens);
  return rest.every((t) => allowed.has(t));
}

/** シナリオ文字列内の指定ラベル（`# <name>`）配下で連続する元のサンプル行 from を to に置換する。一致しなければ元の文字列を返す。 */
function swap(source, name, from, to) {
  const lines = source.split("\n");
  const start = lines.indexOf(`# ${name}`);
  if (start < 0) return source;
  for (let i = start + 1; i + from.length <= lines.length; i++) {
    if (from.every((l, k) => lines[i + k] === l)) {
      lines.splice(i, from.length, ...to);
      return lines.join("\n");
    }
  }
  return source;
}

/** 初期ステージで共通使用する画像パス（`?standby=1` 待機時にプリロードする）。 */
const STAGE_IMAGES = ["assets/backgrounds/hill_dusk.webp", "assets/characters/akari/normal.webp"];

export default {
  name: "ref-run",
  setup(host) {
    const params = new URLSearchParams(location.search);
    /** 現在適用中のシナリオ行差し替え状態（ファイル名 → { name, from, to }）。 */
    const edits = new Map();

    // 自動検証（check-ref-demo.ts）用: URL クエリ ?run= で指定されたコマンド行に差し替える
    const line = params.get("run");
    const [runFile, runName] = (params.get("start") ?? "").split("#");
    const runEntry = line && runName ? table[runFile]?.[runName] : undefined;
    if (runEntry && accepts(runEntry, runName, line)) edits.set(runFile, { name: runName, from: [runEntry.base], to: [line] });

    const load = host.loadSource.bind(host);
    host.loadSource = async (f) => {
      const source = await load(f);
      const edit = edits.get(f);
      return edit ? swap(source, edit.name, edit.from, edit.to) : source;
    };

    if (window.parent === window) return;
    const tell = (data) => window.parent.postMessage(data, location.origin);
    window.addEventListener("error", (e) => tell({ type: "ref-demo:error", message: String(e.message ?? e.error ?? "") }));
    window.addEventListener("unhandledrejection", (e) => tell({ type: "ref-demo:error", message: String(e.reason?.message ?? e.reason ?? "") }));

    window.addEventListener("message", (e) => {
      if (e.source !== window.parent || e.origin !== location.origin) return;
      const msg = e.data;
      if (msg?.type !== "ref-demo:play" || typeof msg.code !== "string") return;
      const entry = table[msg.file]?.[msg.name];
      const game = window.__liminalia;
      if (!entry || !game) return;
      edits.set(msg.file, { name: msg.name, from: entry.lines, to: msg.code.replace(/\r/g, "").split("\n") });
      // 直前の再生で残っている表示要素（立ち絵、音声、HUD テキスト等）をクリアしてから対象ラベルの先頭へジャンプする
      void game.host.present({ type: "command", name: "restore", args: {}, wait: false, stage: initialStage() });
      game.system.startAt(`${msg.file}#${msg.name}`);
    });

    if (params.get("standby") === "1") for (const src of STAGE_IMAGES) new Image().src = src;
    // ランタイムの初期化が完了し待機ラベル（#standby）の実行が始まった時点で親ウィンドウへ ready を通知する。
    // window.__liminalia 生成直後はまだ起動処理の途中であり、早すぎると再生開始後に起動処理側のタイトル画面表示等で上書きされる場合がある
    const ready = () => (window.__liminalia?.runtime?.() ? tell({ type: "ref-demo:ready" }) : setTimeout(ready, 30));
    ready();
  },
};
