// @ts-check
// Steam 連携を有効にしてビルドしたデスクトップ版でのみ読み込まれるストアアダプタ実装。
const path = require("node:path");
/** @typedef {import("./store.cjs").StoreGame} StoreGame */
/** @typedef {import("./store.cjs").StoreOptions} StoreOptions */
/** @typedef {import("./store.cjs").Store} Store */
/** @typedef {import("./store.cjs").StoreInput} StoreInput */
/** @param {unknown} e */
const message = (e) => (e instanceof Error ? e.message : String(e));

/**
 * Steam ストアアダプタ（steamworks.js ベース）を初期化する。Steam クライアント未起動等で接続できない場合は null を返す。
 * @param {StoreGame} game
 * @param {StoreOptions & { log: (m: string) => void }} o
 * @returns {Store | null}
 */
function steamStore(game, o) {
  /** @type {any} */
  let steamworks;
  /** @type {any} */
  let client;
  try {
    steamworks = (o.require || require)("steamworks.js");
    client = steamworks.init(Number(game.steam.appId));
    steamworks.electronEnableSteamOverlay();
    o.log(`Steam につなぎました（App ID ${game.steam.appId}）`);
  } catch (e) {
    o.log(`Steam につながりませんでした。実績は送らずに続けます: ${message(e)}`);
    return null;
  }
  const steam = game.steam;
  /**
   * 所有済み DLC の一覧を返す（各要素は Steam DLC の App ID）。
   * Steam クライアント側で常に所有状態を保持しているため、restore（購入復元）でも同じ関数を使用する。
   * @param {string[]} ids
   */
  const owned = async (ids) =>
    ids.filter((id) => {
      try {
        return client.apps.isDlcInstalled(Number(id)) || client.apps.isSubscribedApp(Number(id));
      } catch {
        // Steam API への問い合わせに失敗した場合は未所有とみなす
        return false;
      }
    });
  return {
    name: "steam",
    client,
    achievement(id) {
      const name = (steam.achievements && steam.achievements[id]) || String(id);
      try {
        if (!client.achievement.isActivated(name)) {
          client.achievement.activate(name);
          client.stats.store();
        }
      } catch (e) {
        o.log(`Steam の実績 ${name} を解放できませんでした: ${message(e)}`);
      }
    },
    /**
     * カウント型実績の進捗を更新する。build.steam.stats でマッピングされた統計名（Steamworks 側で定義し実績の進捗統計に紐付けたもの）へ値を送信する。
     * マッピング未設定の場合は送信しない（目標値到達時の実績解除自体は achievement() で送信される）。
     */
    achievementProgress(id, value) {
      const stat = steam.stats && steam.stats[id];
      if (!stat) return;
      try {
        if (client.stats.setInt(stat, Math.floor(Number(value) || 0))) client.stats.store();
      } catch (e) {
        o.log(`Steam の統計 ${stat} を書けませんでした: ${message(e)}`);
      }
    },
    /** Steam Rich Presence を更新する（Steamworks のローカライズ設定に "#Status" → "%status%" を登録しておく想定）。 */
    presence(text) {
      try {
        if (text) {
          client.localplayer.setRichPresence("status", text);
          client.localplayer.setRichPresence("steam_display", "#Status");
        } else client.localplayer.clearRichPresence();
      } catch (e) {
        o.log(`Steam の在席表示を出せませんでした: ${message(e)}`);
      }
    },
    async gamepadText(q) {
      try {
        return await client.utils.showGamepadTextInput(0, 0, String((q && q.description) || ""), Number((q && q.max) || 64), String((q && q.text) || ""));
      } catch {
        // オーバーレイ入力画面を表示できなかった場合はキャンセル扱い（null）とする
        return null;
      }
    },
    isDeck() {
      try {
        return client.utils.isSteamRunningOnSteamDeck();
      } catch {
        // Steam API から取得できない場合は非 Steam Deck 環境とみなす
        return false;
      }
    },
    owned,
    /** 指定 DLC の Steam ストアページをオーバーレイで開く（実際の購入完了は後から owned() で確認する）。 */
    async buy(id) {
      try {
        client.overlay.activateToStore(Number(id), 0);
        return "opened";
      } catch {
        // ストアオーバーレイを開けなかった場合はレンダラーへ "failed" を返してエラー表示に委ねる
        return "failed";
      }
    },
    restore: owned,
    ...(steam.workshop ? { packs: () => workshopPacks(client, o.log) } : {}),
    ...(steam.input && steam.input.actions ? { input: steamInput(client, steam.input, o.log) } : {}),
  };
}

/** パック ID として許可する文字パターン。 */
const PACK_ID = /^[A-Za-z0-9_-]+$/;

/**
 * Steam ワークショップのサブスクライブ済みアイテムのうち、インストール済みのパック一覧を返す（直下または単一サブディレクトリ内に pack.json を持つもの）。
 * パック ID は pack.json の id を優先し、不正または未指定の場合は "workshop-<アイテムID>" とする。
 * 未インストールのサブスクライブ項目はバックグラウンドダウンロードを要求し、次回起動時から読み込む。
 * @param {any} client steamworks.js のクライアント
 * @param {(m: string) => void} log
 * @param {Pick<typeof import("node:fs"), "existsSync" | "readdirSync" | "statSync" | "readFileSync">} [fs] テスト用モック差し替え
 */
function workshopPacks(client, log, fs = require("node:fs")) {
  /** @type {{ id: string, folder: string, workshop: string }[]} */
  const out = [];
  /** @type {unknown[]} */
  let items = [];
  try {
    items = client.workshop.getSubscribedItems();
  } catch (e) {
    log(`ワークショップの購読を確かめられませんでした: ${message(e)}`);
    return out;
  }
  for (const item of items) {
    let info = null;
    try {
      info = client.workshop.installInfo(item);
    } catch {
      // インストール情報を取得できないワークショップアイテムは未導入として扱う
      info = null;
    }
    if (!info || !info.folder || !fs.existsSync(info.folder)) {
      try {
        client.workshop.download(item, false);
      } catch {
        // ダウンロード要求に失敗しても他のアイテムの走査を継続する
      }
      continue;
    }
    /** @type {string} */
    let folder = info.folder;
    if (!fs.existsSync(path.join(folder, "pack.json"))) {
      const base = folder;
      const dirs = fs.readdirSync(base).filter((d) => !d.startsWith(".") && fs.statSync(path.join(base, d)).isDirectory());
      const only = dirs.length === 1 ? dirs[0] : undefined;
      if (only !== undefined && fs.existsSync(path.join(base, only, "pack.json"))) folder = path.join(base, only);
      else continue;
    }
    let id = `workshop-${String(item)}`;
    try {
      const pack = JSON.parse(fs.readFileSync(path.join(folder, "pack.json"), "utf8"));
      if (typeof pack.id === "string" && PACK_ID.test(pack.id)) id = pack.id;
    } catch {
      // pack.json が存在しないか読み取れないアイテムはパック対象外としてスキップする
      continue;
    }
    out.push({ id, folder, workshop: String(item) });
  }
  return out;
}

/**
 * Steam Input のデジタルアクションに割り当て可能なゲーム内操作名の一覧。
 * 標準ゲームパッドボタン相当（a: 決定・テキスト送り、b: キャンセル・戻る、x、y、lb、rb、lt、rt、select、start、十字キー。advance は a、back は b の別名）と、
 * システム UI 操作（auto、quick-save、backlog など）を含む。
 */
const INPUT_TARGETS = ["a", "b", "x", "y", "lb", "rb", "lt", "rt", "select", "start", "up", "down", "left", "right", "advance", "back", "quick-save", "quick-load", "save", "load", "auto", "skip", "rollback", "rollforward", "prev-choice", "next-choice", "next-unread", "backlog", "config", "flowchart", "screenshot", "hide", "menu", "title"];

/**
 * Steam Input ポーリングアダプタを生成する。
 * build.steam.input の actionSet（既定値 "InGameControls"）を有効化し、actions（Steam デジタルアクション名 → ゲーム内操作名）の
 * 押下・解放状態が変化したタイミングで send(操作名, 押下状態) を呼び出す（入力状態の更新自体は Steam の RunCallbacks が行う）。
 * @param {any} client steamworks.js のクライアント
 * @param {{ actionSet?: string, actions: Record<string, string> }} config
 * @param {(m: string) => void} log
 * @returns {StoreInput}
 */
function steamInput(client, config, log) {
  /** @type {ReturnType<typeof setInterval> | null} */
  let timer = null;
  return {
    targets: INPUT_TARGETS,
    start(send, every = 16) {
      try {
        client.input.init();
      } catch (e) {
        log(`Steam Input を使えません: ${message(e)}`);
        return { stop: () => undefined, poll: () => undefined };
      }
      const set = client.input.getActionSet(config.actionSet || "InGameControls");
      const actions = Object.entries(config.actions)
        .filter(([, target]) => INPUT_TARGETS.includes(target))
        .map(([name, target]) => ({ name, target, handle: client.input.getDigitalAction(name) }));
      /** コントローラーおよびアクションごとの前回ポーリング時の押下状態（状態変化時のみ通知するため）。 */
      const pressed = new Map();
      const poll = () => {
        let controllers = [];
        try {
          controllers = client.input.getControllers();
        } catch {
          // コントローラー一覧を取得できなかったフレームはスキップし、次回ポーリングで再試行する
          return;
        }
        for (const c of controllers) {
          const key = String(c.getHandle());
          c.activateActionSet(set);
          for (const a of actions) {
            const now = !!c.isDigitalActionPressed(a.handle);
            const id = `${key}:${a.name}`;
            if (now !== !!pressed.get(id)) send(a.target, now);
            pressed.set(id, now);
          }
        }
      };
      if (every > 0) timer = setInterval(poll, every);
      log(`Steam Input のアクションを結びました（${actions.map((a) => `${a.name} → ${a.target}`).join("、")}）`);
      return {
        stop: () => {
          if (timer) clearInterval(timer);
          timer = null;
        },
        poll,
      };
    },
  };
}

module.exports = { steamStore, workshopPacks, steamInput, INPUT_TARGETS };
