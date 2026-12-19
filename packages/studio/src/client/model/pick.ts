import { parseSource, pickBox, pickReply, unit, type PickBox, type PickDetail, type PickDetailKind, type PickElement, type PickKind, type PickMessage, type PickNamed } from "@liminalia/editor/pick";

/**
 * プレビュー要素ピッカーの Studio 側コントローラ（UI 非依存、docs/design/ai-mode.md 10.4 節）。
 * ポインタ移動・クリックは Studio 側オーバーレイで捕捉し、正規化座標のみをプレイヤーへ送信する。プレイヤー（ユーザースクリプトが動作するゲーム画面）からの応答は信頼せず以下を検証する:
 * - ピック待機中（start〜stop の間）のみ、プレビュー iframe の window かつゲーム側オリジンからのメッセージのみ受理する（receive）
 * - ペイロードは pickReply スキーマで検証し、Studio が認識しているシナリオファイルかつ有効行範囲内のみ許可する（lines）
 * - ソース行属性を持たない復元要素（背景・立ち絵）は種別と名前のみ受信し、Studio 側のステージ状態と照合して生成行と名前を解決する（named、不一致や未対応時は破棄）
 * - このコントローラの責務は候補一覧・ハイライト状態の更新と選択通知（picked）までに限定し、AI 送信やファイル変更、画面遷移は直接行わない
 */

/** 選択が確定したプレビュー要素（file は拡張子 .lim なし、line は 1 始まり）。 */
export interface Picked {
  file: string;
  line: number;
  kind: PickKind;
  /**
   * 種別と名前で識別された復元要素（data-lim-source を持たない背景・立ち絵）の識別名。
   * プレイヤーからの受信文字列ではなく Studio 側のステージ状態から取得した正規値が入る（ソース行属性付きの要素では未設定となり、model/pick-info.ts の elementName でコマンド行から引く）。
   */
  name?: string;
}

export interface PickHost {
  /** プレビュー iframe の Window を返す（未マウント時は null）。 */
  frame(): Window | null;
  /** ゲーム画面のオリジン（postMessage の送信先および受信メッセージの origin 検証用）。 */
  origin: string;
  /** プレイヤー側のラベルに表示する要素種別名（現在の UI 言語）。 */
  labels: Record<PickKind, string>;
  /** 詳細 DOM 要素の検出モードを有効にするか（ピンポイントコメント指定用）。 */
  detail?: boolean;
  /** 詳細 DOM 要素のラベルに表示する種別名マップ。 */
  detailLabels?: Partial<Record<PickDetailKind, string>>;
  /** 指定シナリオファイルの総行数を返す（未知のファイルは null）。 */
  lines(file: string): number | null;
  /**
   * 種別と名前のみで通知された要素を Studio 側のステージ状態と照合して解決する。
   * 一致する立ち絵や背景が表示中であれば生成元の行と正規の名前を返し、不一致なら null を返す（未実装時は名前のみの要素を破棄）。
   */
  named?(element: PickNamed): Picked | null;
  /** 要素選択が確定した際のコールバック。 */
  picked(p: Picked): void;
  /** 詳細 DOM 要素モードでの選択コールバック（シナリオ要素が紐づかず detail のみ返る場合もある）。 */
  detailPicked?(p: Picked | null, detail: PickDetail | null): void;
  /** 候補一覧またはホバー対象が変化した際の再描画通知コールバック。 */
  changed?(): void;
  /**
   * 選択確定後もピックモードを継続するか（プレビューコメント付与時に選択枠を残したまま位置を選び直せるようにする。終了は stop() のみ）。
   */
  keep?: boolean;
  /** 選択可能な要素がない空白領域をクリックした際のコールバック（要素紐づけなしの座標コメント付与用）。 */
  missed?(): void;
}

export interface PickController {
  active(): boolean;
  /** 現在プレビュー上に表示されている選択可能要素の一覧（Studio 管理下のシナリオに属するもののみ）。 */
  elements(): Picked[];
  /** 現在ホバーハイライト中の要素。 */
  hovered(): Picked | null;
  start(): void;
  stop(): void;
  /** ステージ内の正規化座標（0〜1）へのホバーを通知する（null はステージ外への離脱）。 */
  hover(at: { x: number; y: number } | null): void;
  click(at: { x: number; y: number }): void;
  /** ステージ内の正規化矩形（0〜1）に含まれる要素を検出する。 */
  box(b: PickBox): void;
  /** 候補リストから直接要素を選択する（プレイヤーへの問い合わせなしで Studio 内で確定）。 */
  choose(p: Picked): void;
  /** 候補リスト上でフォーカス中の要素をプレビュー上でハイライト表示させる（null で解除）。 */
  mark(p: Picked | null): void;
  /** window の message イベントを処理する。送信元とスキーマが一致し処理した場合は true を返す。 */
  receive(e: Pick<MessageEvent, "source" | "origin" | "data">): boolean;
}

export const sourceOf = (p: Pick<Picked, "file" | "line">): string => `${p.file}:${p.line}`;

/** 2 つの Picked が同一要素を指すか判定する（ファイル・行・種別、および名前解決要素なら名前の一致）。 */
const same = (a: Picked, b: Picked): boolean => a.file === b.file && a.line === b.line && a.kind === b.kind && a.name === b.name;

export function createPickController(host: PickHost): PickController {
  let active = false;
  let elements: Picked[] = [];
  let hovered: Picked | null = null;
  const post = (m: PickMessage) => host.frame()?.postMessage(m, host.origin);
  /** プレイヤーから返された要素情報を検証し、Studio が認識する有効な位置の Picked に変換する。 */
  const known = (e: PickElement): Picked | null => {
    // ソース行属性を持たない復元要素は Studio 側のステージ状態から逆引きする（解決できなければ破棄）
    if (!("source" in e)) return host.named?.(e) ?? null;
    const at = parseSource(e.source);
    const lines = at ? host.lines(at.file) : null;
    return at && lines !== null && at.line <= lines ? { file: at.file, line: at.line, kind: e.kind } : null;
  };
  const changed = () => host.changed?.();
  const stop = () => {
    if (!active) return;
    post({ type: "liminalia:pick-stop" });
    active = false;
    elements = [];
    hovered = null;
    changed();
  };
  return {
    active: () => active,
    elements: () => elements,
    hovered: () => hovered,
    start() {
      if (active) return;
      active = true;
      post(host.detail ? { type: "liminalia:pick-start", labels: host.labels, detail: true, ...(host.detailLabels ? { detailLabels: host.detailLabels } : {}) } : { type: "liminalia:pick-start", labels: host.labels });
      changed();
    },
    stop,
    hover(at) {
      if (!active) return;
      post({ type: "liminalia:pick-hover", at: at && unit(at.x) && unit(at.y) ? { x: at.x, y: at.y } : null });
    },
    click(at) {
      if (!active || !unit(at.x) || !unit(at.y)) return;
      post({ type: "liminalia:pick-at", x: at.x, y: at.y });
    },
    box(b) {
      if (!active) return;
      const valid = pickBox(b);
      if (!valid) return;
      post({ type: "liminalia:pick-box", box: valid });
    },
    choose(p) {
      if (!active) return;
      // 現在の可視候補リストに含まれる要素のみ選択を許可する
      if (!elements.some((e) => same(e, p))) return;
      host.picked(p);
      if (!host.keep) stop();
    },
    mark(p) {
      if (!active) return;
      // 名前解決された復元要素（背景・立ち絵）はプレイヤー側に data-lim-source が無いため種別と名前でハイライト指定する
      if (p?.name !== undefined && (p.kind === "background" || p.kind === "sprite")) post({ type: "liminalia:pick-mark", source: null, named: { kind: p.kind, name: p.name } });
      else post({ type: "liminalia:pick-mark", source: p ? sourceOf(p) : null });
    },
    receive(e) {
      if (!active) return false;
      const frame = host.frame();
      if (!frame || e.source !== frame || e.origin !== host.origin) return false;
      const m = pickReply(e.data);
      if (!m) return false;
      switch (m.type) {
        case "liminalia:pick-elements":
          elements = m.elements.flatMap((x) => known(x) ?? []);
          changed();
          return true;
        case "liminalia:pick-hovered":
          hovered = m.element ? known(m.element) : null;
          changed();
          return true;
        case "liminalia:pick-result": {
          const p = m.element ? known(m.element) : null;
          if (host.detailPicked) {
            host.detailPicked(p, m.detail ?? null);
            if (!host.keep && (p || m.detail)) stop();
            return true;
          }
          // 要素が存在しない位置をクリックした場合はピック待機を継続し、missed コールバックがあれば通知する
          if (p) {
            host.picked(p);
            if (!host.keep) stop();
          } else host.missed?.();
          return true;
        }
        case "liminalia:pick-ended":
          stop();
          return true;
      }
    },
  };
}
