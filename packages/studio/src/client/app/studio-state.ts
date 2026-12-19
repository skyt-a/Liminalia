import type { StudioFavorite, StudioState } from "../../protocol.ts";
import { errorText } from "../errors.ts";
import { markOldFavoritesMoved, mergeOldFavorites, oldFavorites } from "../favorites.ts";
import { withAi } from "../model/agent-mode.ts";
import type { SceneMarks } from "../model/scene-marks.ts";
import { localDate, recordDay } from "../model/text-progress.ts";
import type { TextProgressState } from "../panes/stats.tsx";
import { S } from "../strings.ts";
import type { StudioStore } from "./store.ts";
import type { StudioTools } from "./tools.ts";
import type { Dispatch } from "./actions.ts";

/** カーソル停止後に現在開いているファイルと行番号をメタデータへ保存するまでのデバウンス時間（ms）。 */
const LAST_OPEN_DELAY = 500;

/** StudioStateWriter が参照するツール群。 */
export type StudioStateTools = Pick<StudioTools, "api" | "look" | "notify" | "script">;

/**
 * Studio 専用メタデータ（.liminalia/studio.json および shared.json）の読み書きを管理する単一ライタークラス。
 * すべての書き込みを単一の直列キューで順序実行し、マップ座標更新と顔切り抜き保存などが競合して互いの変更を上書きするのを防ぐ。
 */
export class StudioStateWriter {
  /** メタデータ書き込みを直列化するプロミスキュー。 */
  private queue: Promise<unknown> = Promise.resolve();
  /** 前回開いていたファイルと行番号（読み込み時および保存時に更新）。 */
  lastOpen: { file: string; line: number } | null = null;
  /** プロジェクトの「AI を使う」設定値（メタデータ未記載時の既定は true。起動時に一度読み取って AI UI のマウント可否を決定する）。 */
  aiEnabled = true;
  private lastOpenTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly store: StudioStore,
    private readonly tools: StudioStateTools,
    private readonly dispatch: Dispatch,
  ) {}

  /**
   * 最新メタデータを読み直したうえで変更関数 change を適用し、直列キュー経由で保存する。
   * 保存後の顔切り抜き設定を Look に反映し、シーンマーカーの更新を取り込む。失敗時は呼び出し元へ reject しつつ後続キューは継続させる。
   */
  update(change: (state: StudioState) => void): Promise<StudioState> {
    return this.queueWrite(async () => {
      const api = this.tools.api;
      const state = await api.studioState();
      change(state);
      const written = await api.setStudioState(state);
      const look = this.tools.look;
      look.faces = written.faces ?? {};
      look.heads = written.heads ?? {};
      this.takeSceneMarks(written.sceneMarks ?? {});
      return written;
    });
  }

  /** サーバー側のメタデータを直接更新する外部 API 呼び出しも同一の書き込みキューに並べて順序を保証する。 */
  queueWrite<T>(write: () => Promise<T>): Promise<T> {
    const run = this.queue.then(write);
    // エラーは呼び出し元の run Promise へ伝播させ、内部キュー自体は次へ進めるようにする
    this.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * 「AI を使う」設定を切り替えてローカルメタデータに保存する（OFF 時のみ記録）。
   * AI 関連 UI は起動時に一度だけ構築されるため、保存完了後に呼び出し元で画面をリロードする。
   */
  async setAiEnabled(enabled: boolean): Promise<void> {
    await this.update((state) => withAi(state, enabled));
    this.aiEnabled = enabled;
  }

  /** メタデータ内のシーンマーカーを取り込み、変化があればシーン一覧とフローチャート画面を再描画する。 */
  private takeSceneMarks(marks: SceneMarks): void {
    if (!this.store.toc.takeMarks(marks)) return;
    void this.dispatch({ type: "marks/scenes-changed" });
  }

  /**
   * Studio 専用メタデータ（顔切り抜き・前回位置・お気に入り・シーンマーカー）を読み込む（失敗時は既定切り抜きで続行し null を返す）。
   * ブックマークの初期適用は戻り値を受け取った呼び出し元が行う。
   */
  async load(): Promise<StudioState | null> {
    const look = this.tools.look;
    try {
      const st = await this.tools.api.studioState();
      look.faces = st.faces ?? {};
      look.heads = st.heads ?? {};
      this.lastOpen = st.lastOpen ?? null;
      this.aiEnabled = st.ai?.enabled !== false;
      this.store.project.setFavorites(st.favorites ?? []);
      this.takeSceneMarks(st.sceneMarks ?? {});
      return st;
    } catch {
      // メタデータ取得失敗時はカスタム切り抜き設定なしの既定状態で開始する
      look.faces = {};
      look.heads = {};
      return null;
    }
  }

  /**
   * 共有メタデータ（.liminalia/shared.json: Git 等で共有されるシーンマーカーや顔切り抜き設定）のみを再読み込みする。
   * ブックマークやお気に入りなど個人用設定は現在のメモリ状態を維持し、顔切り抜きが変化した場合は true、読み込み失敗時は null を返す。
   */
  async reloadShared(): Promise<boolean | null> {
    try {
      const st = await this.tools.api.studioState();
      const look = this.tools.look;
      const faces = JSON.stringify([st.faces ?? {}, st.heads ?? {}]) !== JSON.stringify([look.faces, look.heads]);
      look.faces = st.faces ?? {};
      look.heads = st.heads ?? {};
      this.takeSceneMarks(st.sceneMarks ?? {});
      return faces;
    } catch {
      // 読み込み失敗時は直前の状態を維持し、次回変更イベント時に再試行する
      return null;
    }
  }

  /** シナリオ内での各立ち絵差分の使用回数を取得する（顔一覧を頻出順で並べるためのもので、失敗時は cast.json の定義順を維持）。 */
  async loadVariantUse(): Promise<void> {
    const look = this.tools.look;
    try {
      look.variantUse = (await this.tools.api.castUsage()).variants ?? {};
      // 差分使用回数は表示順の補助情報のため、取得失敗時は空マップにフォールバックする
    } catch {
      look.variantUse = {};
    }
  }

  /** 旧版で localStorage に保存されていたプロジェクト横断のお気に入りを、このプロジェクトのメタデータへ一度だけ移行する（favorites.ts）。 */
  async moveOldFavorites(id: string): Promise<void> {
    const old = oldFavorites(id);
    if (old.length === 0) return markOldFavoritesMoved(id);
    try {
      const written = await this.update((state) => {
        const merged = mergeOldFavorites(state.favorites ?? [], old);
        if (merged) state.favorites = merged;
      });
      this.store.project.setFavorites(written.favorites ?? []);
      markOldFavoritesMoved(id);
    } catch {
      // 保存に失敗した場合は localStorage 側を残し、次回起動時に再移行する
    }
  }

  /** パーツ挿入パネルのお気に入り一覧を更新する（UI へは即時反映し、メタデータファイルへはキュー経由で保存する）。 */
  setFavorites(list: StudioFavorite[]): void {
    this.store.project.setFavorites(list);
    void this.update((state) => {
      if (list.length > 0) state.favorites = list;
      else delete state.favorites;
    }).catch((e: unknown) => this.tools.notify(S.favorites.failed(errorText(e))));
  }

  /** 集計した総文字数を当日分としてメタデータに記録し、目標値と日別履歴を返す（model/text-progress.ts）。 */
  async recordText(total: number): Promise<TextProgressState> {
    const date = localDate(new Date());
    const st = await this.update((state) => {
      const next = recordDay(state.textDaily ?? {}, date, total);
      if (next) state.textDaily = next;
    });
    return { goal: st.textGoal ?? null, daily: st.textDaily ?? {} };
  }

  /** 文字数目標を設定・保存する（null 指定で目標解除）。 */
  async setTextGoal(goal: number | null): Promise<TextProgressState> {
    const st = await this.update((state) => {
      if (goal) state.textGoal = goal;
      else delete state.textGoal;
    });
    return { goal: st.textGoal ?? null, daily: st.textDaily ?? {} };
  }

  /** 現在開いているファイルとカーソル行をデバウンスしてメタデータに保存する。 */
  rememberSoon(): void {
    if (this.lastOpenTimer) clearTimeout(this.lastOpenTimer);
    this.lastOpenTimer = setTimeout(() => this.remember(), LAST_OPEN_DELAY);
  }

  remember(): void {
    if (this.lastOpenTimer) clearTimeout(this.lastOpenTimer);
    this.lastOpenTimer = null;
    const script = this.tools.script;
    const file = script.file;
    if (!file || !script.editor) return;
    const at = { file, line: script.editor.cursorLine() };
    if (at.file === this.lastOpen?.file && at.line === this.lastOpen.line) return;
    this.lastOpen = at;
    // 最終位置の保存失敗ではエラー通知を出さず、次回のカーソル移動時に再試行する
    void this.update((state) => {
      state.lastOpen = at;
    }).catch(() => {
      // 保存失敗時はキャッシュをリセットして次回移動時に再書き込みさせる
      this.lastOpen = null;
    });
  }
}
