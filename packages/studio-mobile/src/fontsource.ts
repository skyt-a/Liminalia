const PACKAGE = String.raw`@fontsource(?:-variable)?/[a-z0-9][a-z0-9-]*`;
const STYLESHEET = new RegExp(String.raw`^(${PACKAGE})(?:/([a-z0-9][a-z0-9-]*)(?:\.css)?)?$`);
const FONT = new RegExp(String.raw`^(${PACKAGE})/files/[a-z0-9][a-z0-9-]*\.woff2?$`);
const LICENSE = new RegExp(`^${PACKAGE}/LICENSE$`);

export const EXPORT_FONT_DIR = "fonts";

/** Fontsource の CSS import 指定子を、インストール済みパッケージ内の相対ファイルパスに変換する。 */
export function fontsourceStylesheet(spec: string): string | null {
  const match = STYLESHEET.exec(spec);
  return match ? `${match[1]}/${match[2] ?? "index"}.css` : null;
}

export function fontsourceFontPackage(path: string): string | null {
  return FONT.exec(path)?.[1] ?? null;
}

export function isFontsourceFile(path: string): boolean {
  return fontsourceStylesheet(path) === path || FONT.test(path) || LICENSE.test(path);
}
