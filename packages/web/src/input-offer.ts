/**
 * プレイヤーの入力待ち画面が公開する選択候補と選択ハンドラの仕様（RenderContext.offer）。
 * 自動録画（lim shot --video）では画面を表示したまま読了待機後に、通常の選択肢と同じ選択ルール（--choose、回避選択肢・回避エンディング、
 * 同一画面への再訪時の順送り）で 1 件選び choose() を呼び出す（ボタン要素配列で登録された場合は該当要素をクリックする）。
 * 自動テスト（lim playtest や全ルート検証）では UI を描画せずコマンド側の autoplay ハンドラを使用する。
 */

/** 選択候補の共通オプション。 */
interface OfferCommon {
  /** 各候補のジャンプ先（`ファイル` または `ファイル#ラベル`、不明な場合は null）。回避エンディング判定（--avoid-ending）に使用する。 */
  targets?: readonly (string | null)[];
  /**
   * 選択ルールによらず常にこのインデックスで進行させる指定（確認ダイアログの OK や閉じるボタンのみの画面用）。--choose 指定も消費しない。
   * 省略時は通常の選択肢と同じルールで選択する。
   */
  proceed?: number;
}

/** ラベル文字列配列と選択コールバックによる候補登録。 */
export interface OfferByChoice extends OfferCommon {
  /** 各候補のラベル文字列（選択不可の項目は null）。配列インデックスが choose() の引数に対応する。 */
  options: readonly (string | null)[];
  /** 指定インデックスの候補を選択し、画面内の決定処理まで完了させる。 */
  choose(index: number): void | Promise<void>;
}

/** DOM ボタン要素配列による候補登録（ラベルは textContent または aria-label から抽出し、disabled / aria-disabled="true" は選択不可扱い）。 */
export interface OfferByButtons extends OfferCommon {
  buttons: readonly HTMLElement[];
}

export type InputOffer = OfferByChoice | OfferByButtons;

/** 自動録画側が参照する現在アクティブな選択候補スナップショット（登録ごとに一意の id が採番される）。 */
export interface OfferedInput {
  id: number;
  options: (string | null)[];
  targets: (string | null)[] | null;
  proceed: number | null;
}

/** 要素から候補ラベル文字列を抽出する（textContent → aria-label → 子画像の alt の順）。 */
export function offerLabel(el: HTMLElement): string {
  const text = (el.textContent ?? "").trim();
  if (text) return text;
  const aria = el.getAttribute("aria-label");
  if (aria) return aria;
  return el.querySelector("img")?.alt ?? "";
}

/** 要素が無効化（disabled または aria-disabled="true"）されているか判定する。 */
function blocked(el: HTMLElement): boolean {
  return (el as HTMLButtonElement).disabled === true || el.getAttribute("aria-disabled") === "true";
}

/** InputOffer をラベル配列と選択関数の共通内部形式に正規化する。 */
function normalize(o: InputOffer): { options: (string | null)[]; choose(i: number): void | Promise<void>; targets: (string | null)[] | null; proceed: number | null } {
  const targets = o.targets ? [...o.targets] : null;
  const proceed = typeof o.proceed === "number" ? o.proceed : null;
  if ("buttons" in o) {
    const buttons = [...o.buttons];
    return {
      options: buttons.map((b) => (blocked(b) ? null : offerLabel(b))),
      choose: (i) => {
        const b = buttons[i];
        if (b && b.isConnected && !blocked(b)) b.click();
      },
      targets,
      proceed,
    };
  }
  return { options: [...o.options], choose: (i) => o.choose(i), targets, proceed };
}

/**
 * 入力候補のスタック管理クラス（DomHost が保持）。モーダル等で重ねて登録された場合は最上位（最新）の候補をアクティブとする。
 * 登録解除済みまたは選択実行済みの候補はスタックから外れ、自動録画から二重に選択されることはない。
 */
export class OfferBoard {
  private next = 1;
  private readonly stack: { id: number; offer: ReturnType<typeof normalize> }[] = [];

  /** 選択候補をスタックに追加する。画面を閉じる際に呼ぶ登録解除関数を返す。 */
  add(offer: InputOffer): () => void {
    const entry = { id: this.next++, offer: normalize(offer) };
    this.stack.push(entry);
    return () => {
      const i = this.stack.indexOf(entry);
      if (i >= 0) this.stack.splice(i, 1);
    };
  }

  /** 現在最上位の選択候補を返す（未登録時は null）。 */
  current(): OfferedInput | null {
    const top = this.stack.at(-1);
    if (!top) return null;
    return { id: top.id, options: [...top.offer.options], targets: top.offer.targets ? [...top.offer.targets] : null, proceed: top.offer.proceed };
  }

  /** 現在最上位の候補（id 一致時）の index 番目を選択してスタックから外す。id 不一致または選択不可項目の場合は false を返す。 */
  choose(id: number, index: number): boolean {
    const top = this.stack.at(-1);
    if (!top || top.id !== id || top.offer.options[index] === null || top.offer.options[index] === undefined) return false;
    void Promise.resolve(top.offer.choose(index)).catch((e: unknown) => console.warn("録画の選び方で選べませんでした", e));
    return true;
  }

  /** 登録中の全候補をクリアする（ロードによるステージ再構築時など）。 */
  clear(): void {
    this.stack.length = 0;
  }
}
