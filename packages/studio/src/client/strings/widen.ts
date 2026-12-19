/** 文字列リテラル型を string に広げた型（英語文言の型検査用）。 */
export type Widen<T> = T extends string ? string : T extends (...args: infer A) => infer R ? (...args: A) => R : { -readonly [K in keyof T]: Widen<T[K]> };
