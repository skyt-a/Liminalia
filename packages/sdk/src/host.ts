/**
 * SDK からホスト実装へのブリッジ。@liminalia/sdk 自体は型定義と軽量ヘルパーのみを持ち、エンジン本体の実装を要する機能（Web 描画 UI や Studio コンポーネントなど）は、
 * CLI（lim）や Liminalia Studio 起動時に provide で登録された実装を実行時に呼び出す。
 * プロジェクト側に別バージョンの @liminalia/sdk がインストールされていても、globalThis の Symbol.for("liminalia.sdk.host") を介して単一のホスト実装を共有する。
 */
const KEY = Symbol.for("liminalia.sdk.host");

type Part = Record<string, unknown>;

function table(): Record<string, Part> {
  const g = globalThis as unknown as Record<symbol, Record<string, Part> | undefined>;
  g[KEY] ??= {};
  return g[KEY];
}

/** エンジン本体モジュールが自身の実装を登録する（CLI や Studio 内部から呼ばれ、プラグインからは呼び出さない）。 */
export function provide(part: string, impl: Part): void {
  table()[part] = Object.assign(table()[part] ?? {}, impl);
}

/** 登録済みのホスト実装を取得する（未登録の場合は利用可能な実行環境を明示したエラーを投げる）。 */
export function hosted<T>(part: string, name: string): T {
  const value = table()[part]?.[name];
  if (value === undefined) {
    throw new Error(
      `@liminalia/sdk の ${name}（${part}）は、lim か Liminalia Studio の中で動かしたときに使えます。テストでは先に @liminalia/cli/testing を読み込みます` +
        ` / ${name} (${part}) from @liminalia/sdk works when run inside lim or Liminalia Studio. In tests, import @liminalia/cli/testing first`,
    );
  }
  return value as T;
}

/** ホスト実装の関数へ呼び出しを転送するラッパーを生成する。 */
export function forwardFunction<F extends (...args: never[]) => unknown>(part: string, name: string): F {
  return ((...args: Parameters<F>) => hosted<(...a: Parameters<F>) => ReturnType<F>>(part, name)(...args)) as unknown as F;
}

/** ホスト実装のクラスへ転送するコンストラクタ Proxy を生成する（new、サブクラス継承、instanceof のすべてが実体クラスを参照する）。 */
export function forwardClass<C extends abstract new (...args: never[]) => unknown>(part: string, name: string): C {
  const real = () => hosted<new (...args: unknown[]) => unknown>(part, name);
  // ダミーのターゲット関数（Proxy の construct / get を実体クラスへ向けるためにのみ使用）
  const stand = function () {
    // Proxy 経由で実体コンストラクタへ転送されるため直接は呼ばれない
  } as unknown as C;
  const proxy: C = new Proxy(stand, {
    // 直接の new は実体クラスで生成し、サブクラスからの super() 呼び出し時は newTarget のプロトタイプチェーンを維持して生成する
    construct: (_target, args, newTarget) => Reflect.construct(real(), args, newTarget === proxy ? real() : newTarget) as object,
    get: (_target, key) => (key === "prototype" ? real().prototype : Reflect.get(real(), key)),
    getPrototypeOf: () => Reflect.getPrototypeOf(real()),
  });
  return proxy;
}

/** ホスト実装のオブジェクトや配列を動的に参照する Proxy を生成する（プロジェクト設定に応じて変化する値も最新状態で参照できる）。 */
export function forwardValue<T extends object>(part: string, name: string, shape: "object" | "array" = "object"): T {
  const real = () => hosted<T>(part, name) as unknown as object;
  return new Proxy((shape === "array" ? [] : {}) as T, {
    get: (_target, key) => {
      const v = Reflect.get(real(), key);
      return typeof v === "function" ? v.bind(real()) : v;
    },
    has: (_target, key) => Reflect.has(real(), key),
    ownKeys: () => Reflect.ownKeys(real()),
    getOwnPropertyDescriptor: (target, key) => {
      const d = Reflect.getOwnPropertyDescriptor(real(), key);
      if (!d) return undefined;
      const targetDesc = Reflect.getOwnPropertyDescriptor(target, key);
      return { ...d, configurable: targetDesc ? Boolean(targetDesc.configurable) : true };
    },
  });
}
