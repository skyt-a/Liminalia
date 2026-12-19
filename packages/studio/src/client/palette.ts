import type { Cast } from "@liminalia/lang";
import { mediaKindOf } from "@liminalia/lang";
import type { AssetIndex, FileInfo, VariableInfo } from "../protocol.ts";
import type { Look } from "./look.tsx";
import type { QuickItem, QuickPreview, QuickStageComposite, QuickStep, QuickSubAction } from "./panes/overlays.tsx";
import { S } from "./strings.ts";

/** `.lim` コマンドのパラメータ値に空白や記号が含まれる場合のみ引用符で囲む。 */
export function quoteLimArg(value: string): string {
  return /[\s"'#]/.test(value) ? `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"` : value;
}

/** アセット種別とパスから、カーソル行にそのまま挿入できる `.lim` コマンド行を生成する。 */
export function assetInsertLine(kind: string, path: string): string | null {
  const arg = quoteLimArg(path);
  switch (kind) {
    case "backgrounds":
      return `@bg ${arg}`;
    case "bgm":
      return `@bgm ${arg}`;
    case "se":
      return `@se ${arg}`;
    case "voice":
      return `@voice ${arg}`;
    case "images":
      return `@image ${arg}`;
    case "video":
      return `@movie ${arg}`;
    default:
      return null;
  }
}

/** キャラクターの `@chara` コマンド行を生成する。 */
export function charaInsertLine(who: string, opts?: { appearance?: string; variant?: string; pos?: string }): string {
  const parts = ["@chara", quoteLimArg(who)];
  if (opts?.variant) parts.push(quoteLimArg(opts.variant));
  if (opts?.appearance) parts.push(`appearance=${quoteLimArg(opts.appearance)}`);
  if (opts?.pos) parts.push(`pos=${opts.pos}`);
  return parts.join(" ");
}

/**
 * ⌘K パレットに表示する候補のデータソース（ファイル、シーン、ビュー、キャラクター、アセット、変数、ブックマーク、アクション）。
 * 遷移や操作の実体はコールバックに委譲し、このモジュールでは候補の並び順、検索語、ライブプレビュー、サブアクションを組み立てる。
 */
export interface PaletteSource {
  files: readonly FileInfo[];
  /** 現在開いているファイルと未保存編集を含む最新のラベル一覧（他ファイルは /project の情報を使用）。 */
  current: { file: string; labels: readonly { name: string; line: number }[] } | null;
  screens: readonly { id: string; title: string; keys?: string }[];
  cast: Cast;
  look: Look;
  assets: AssetIndex;
  /** アセット種別の表示名を返す（未定義ならフォルダ名）。 */
  assetKind(kind: string): string;
  bookmarks: readonly { file: string; line: number; text: string }[];
  /**
   * シーン（ID は `ファイル#ラベル`、ファイル先頭シーンは `ファイル`）のフローチャート用タイトル（extra.flowchart.titles）、冒頭本文、
   * タグ・ステータス文字列を返す。タイトルまたは冒頭本文をラベル横に添え、いずれの語句でも検索できるようにする。
   */
  scene?(id: string): { title?: string; text?: string; marks?: string } | undefined;
  /** シーン前後数行の本文抜粋を返す（開いているファイルの即時プレビュー用）。 */
  sceneExcerpt?(file: string, line: number): readonly string[];
  /** 別ファイルのシーン本文抜粋を非同期で読み込む。 */
  loadSceneExcerpt?(file: string, line: number): Promise<readonly string[]>;
  /** 現在のカーソル位置のステージ状態（背景＋立ち絵の合成プレビュー用）。 */
  stageContext?: QuickStageComposite;
  /** メニュー登録済みの操作一覧（kind は省略可）。 */
  actions: readonly QuickItem[];
  /** シナリオ編集中でカーソル行へのコマンド挿入が可能か。 */
  canInsert?: boolean;
  /** カーソル行の直後へ `.lim` 行を挿入する（cursorOffset で挿入先頭からのカーソル位置を指定可能）。 */
  insert?(lines: string[], cursorOffset?: number): void;
  /** アセットのプレビュー用 URL を返す。 */
  assetUrl?(kind: string, path: string): string;
  /** 指定シーンからテストプレイを開始する。 */
  playFromScene?(file: string, line: number): void;
  /** カーソル行の話者名（キャラクター候補のコンテキスト優先表示に使用）。 */
  activeSpeaker?: string | null;
  open(file: string, line: number): void;
  setSurface(id: string): void;
  openCast(who: string): void;
  openAsset(kind: string, path: string): void;
}

interface CastVariantEntry {
  appearance: string;
  variant: string;
  image?: string;
  defaultAppearance: boolean;
}

function collectCastVariants(entry: Cast[string]): CastVariantEntry[] {
  const out: CastVariantEntry[] = [];
  const appearances = entry?.appearances ?? {};
  const appNames = Object.keys(appearances);
  const defApp = entry?.defaultAppearance ?? appNames[0] ?? "";
  for (const appName of appNames) {
    const app = appearances[appName];
    if (!app) continue;
    for (const [varName, v] of Object.entries(app.variants ?? {})) {
      out.push({
        appearance: appName,
        variant: varName,
        image: v?.image,
        defaultAppearance: appName === defApp || appNames.length <= 1,
      });
    }
  }
  return out;
}

/** キャラクターの立ち絵差分を選択して挿入するサブステップを生成する。 */
export function castSpriteStep(
  who: string,
  entry: Cast[string],
  insert: (lines: string[], cursorOffset?: number) => void,
  assetUrl?: (kind: string, path: string) => string,
  stageContext?: QuickStageComposite,
): QuickStep {
  const variants = collectCastVariants(entry);
  const P = S.palette;
  const posList: readonly { id: string; label: string }[] = [
    { id: "center", label: P.positions.center },
    { id: "left", label: P.positions.left },
    { id: "right", label: P.positions.right },
  ];

  const items: QuickItem[] =
    variants.length > 0
      ? variants.map((v) => {
          const line = charaInsertLine(who, {
            variant: v.variant,
            ...(v.defaultAppearance ? {} : { appearance: v.appearance }),
          });
          const url = v.image && assetUrl ? assetUrl("characters", v.image) : undefined;
          const label = v.defaultAppearance ? v.variant : `${v.appearance} / ${v.variant}`;
          const posActions: QuickSubAction[] = posList.map((pos) => ({
            label: P.insertAtPos(pos.label),
            run: () =>
              insert([
                charaInsertLine(who, {
                  variant: v.variant,
                  ...(v.defaultAppearance ? {} : { appearance: v.appearance }),
                  pos: pos.id,
                }),
              ]),
          }));
          return {
            id: `sprite:${who}:${v.appearance}:${v.variant}`,
            label,
            detail: line,
            kind: P.kinds.cast!,
            actionLabel: P.insertAction,
            actions: posActions,
            ...(url
              ? {
                  preview: {
                    type: "image" as const,
                    url,
                    meta: line,
                    ...(stageContext?.bgUrl || stageContext?.bgColor
                      ? { stage: { bgUrl: stageContext.bgUrl, bgColor: stageContext.bgColor, sprites: [{ url, pos: "center" as const }] } }
                      : {}),
                  },
                }
              : { preview: { type: "text" as const, title: label, code: line } }),
            run: () => insert([line]),
          };
        })
      : [
          {
            id: `sprite:${who}:default`,
            label: who,
            detail: charaInsertLine(who),
            kind: P.kinds.cast!,
            actionLabel: P.insertAction,
            preview: { type: "text", title: who, code: charaInsertLine(who) },
            run: () => insert([charaInsertLine(who)]),
          },
        ];

  return {
    title: P.insertSpriteFor(who),
    placeholder: P.variantPlaceholder,
    items,
  };
}

/** 変数候補アイテムを生成する（非同期取得完了後に追加するため分離している）。 */
export function variableItems(
  list: readonly VariableInfo[],
  open: (v: VariableInfo) => void,
  opts?: { openAt?: (file: string, line: number) => void; canInsert?: boolean; insert?: (lines: string[], cursorOffset?: number) => void },
): QuickItem[] {
  const P = S.palette;
  const kind = P.kinds.variable!;
  return list.map((v) => {
    const writes = v.writes.map((w) => ({
      file: w.file,
      line: w.line,
      run: () => (opts?.openAt ? opts.openAt(w.file, w.line) : open(v)),
    }));
    const reads = v.reads.map((r) => ({
      file: r.file,
      line: r.line,
      run: () => (opts?.openAt ? opts.openAt(r.file, r.line) : open(v)),
    }));
    const actions: QuickSubAction[] = [];
    if (opts?.canInsert && opts.insert) {
      const setLine = `@set ${v.path} = `;
      actions.push({ label: P.insertSetVar, run: () => opts.insert!([setLine], setLine.length) });
      const ifHead = `@if ${v.path}`;
      actions.push({ label: P.insertIfVar, run: () => opts.insert!([ifHead, "  ", "@end"], ifHead.length + 3) });
    }
    return {
      id: `var:${v.path}`,
      label: v.path,
      detail: v.writes[0] ? `${v.writes[0].file}.lim ${v.writes[0].line}` : "",
      kind,
      category: "variable",
      actionLabel: P.openAction,
      ...(actions.length > 0 ? { actions } : {}),
      preview: { type: "variable", path: v.path, writes, reads },
      run: () => open(v),
    };
  });
}

export function paletteItems(src: PaletteSource): QuickItem[] {
  const P = S.palette;
  const K = P.kinds;
  const items: QuickItem[] = [];
  const canInsert = !!src.canInsert && !!src.insert;

  /** シーンに添える補足テキスト（タイトルまたは冒頭本文）とフレーズ検索対象文字列を返す。 */
  const about = (id: string): Pick<QuickItem, "note" | "phrase"> => {
    const s = src.scene?.(id);
    if (!s) return {};
    const note = s.title || s.text || "";
    const phrase = [s.title, s.text, s.marks].filter(Boolean).join(" ");
    return { ...(note ? { note } : {}), ...(phrase ? { phrase } : {}) };
  };

  const scenePreview = (id: string, file: string, line: number): QuickPreview | undefined => {
    const s = src.scene?.(id);
    const rawExcerpt = src.sceneExcerpt?.(file, line);
    const hasSyncExcerpt = !!rawExcerpt && rawExcerpt.length > 0;
    const excerpt = hasSyncExcerpt ? rawExcerpt : s?.text ? [s.text] : [];
    const loadExcerpt = !hasSyncExcerpt && src.loadSceneExcerpt ? () => src.loadSceneExcerpt!(file, line) : undefined;
    if (!s?.title && !s?.marks && excerpt.length === 0 && !loadExcerpt) return undefined;
    return {
      type: "scene",
      ...(s?.title ? { title: s.title } : {}),
      file,
      line,
      excerpt,
      ...(loadExcerpt ? { loadExcerpt } : {}),
      ...(s?.marks ? { marks: s.marks } : {}),
    };
  };

  for (const f of src.files) {
    const filePreview = scenePreview(f.file, f.file, 1);
    items.push({
      id: `file:${f.file}`,
      label: `${f.file}.lim`,
      detail: "",
      kind: K.file!,
      category: "file",
      actionLabel: P.openAction,
      ...about(f.file),
      ...(filePreview ? { preview: filePreview } : {}),
      run: () => src.open(f.file, 1),
    });
    const labels = src.current?.file === f.file ? src.current.labels : f.labels;
    for (const l of labels) {
      const id = `${f.file}#${l.name}`;
      const jumpTarget = src.current?.file === f.file ? `#${l.name}` : `${f.file}#${l.name}`;
      const actions: QuickSubAction[] = [];
      if (canInsert) {
        actions.push({ label: P.insertJump, run: () => src.insert!([`@jump ${jumpTarget}`]) });
      }
      if (src.playFromScene) {
        actions.push({ label: S.nav.playFromCursor, run: () => src.playFromScene!(f.file, l.line) });
      }
      const preview = scenePreview(id, f.file, l.line);
      items.push({
        id: `scene:${id}`,
        label: `# ${l.name}`,
        detail: `${f.file}.lim ${l.line}`,
        kind: K.scene!,
        category: "scene",
        actionLabel: P.openAction,
        ...about(id),
        ...(actions.length > 0 ? { actions } : {}),
        ...(preview ? { preview } : {}),
        run: () => src.open(f.file, l.line),
      });
    }
  }

  for (const b of src.bookmarks) {
    const excerpt = src.sceneExcerpt?.(b.file, b.line) ?? (b.text ? [b.text] : []);
    items.push({
      id: `bookmark:${b.file}:${b.line}`,
      label: b.text || `${b.file}.lim ${b.line}`,
      detail: `${b.file}.lim ${b.line}`,
      kind: K.bookmark!,
      category: "bookmark",
      actionLabel: P.openAction,
      ...(excerpt.length > 0 ? { preview: { type: "scene", file: b.file, line: b.line, excerpt } } : {}),
      run: () => src.open(b.file, b.line),
    });
  }

  const SCREEN_WORDS: Readonly<Record<string, string>> = {
    desk: "scenario script shinario",
    map: "flowchart chizu",
    check: "lint test kensa",
    cast: "character chara kyara",
    assets: "sozai material media",
    game: "settings settei",
    project: "export kakidashi",
    plugins: "plugin extension",
  };
  for (const s of src.screens) {
    items.push({
      id: `screen:${s.id}`,
      label: s.title,
      detail: "",
      kind: K.screen!,
      category: "screen",
      words: `${s.id} ${SCREEN_WORDS[s.id] ?? ""}`.trim(),
      actionLabel: P.openAction,
      ...(s.keys ? { keys: s.keys } : {}),
      run: () => src.setSurface(s.id),
    });
  }

  for (const [who, entry] of Object.entries(src.cast)) {
    const speaker = entry.speaker && entry.speaker !== who ? entry.speaker : "";
    const displaySpeaker = entry.speaker || who;
    const variants = collectCastVariants(entry);
    const firstImage = variants.find((v) => v.image)?.image;
    const imageUrl = firstImage && src.assetUrl ? src.assetUrl("characters", firstImage) : undefined;
    const isActive = !!src.activeSpeaker && (src.activeSpeaker === who || src.activeSpeaker === entry.speaker);

    const previewVariants = variants.slice(0, 18).map((v) => {
      const line = charaInsertLine(who, {
        variant: v.variant,
        ...(v.defaultAppearance ? {} : { appearance: v.appearance }),
      });
      return {
        label: v.defaultAppearance ? v.variant : `${v.appearance} / ${v.variant}`,
        ...(v.image && src.assetUrl ? { url: src.assetUrl("characters", v.image) } : {}),
        run: () => (canInsert ? src.insert!([line]) : src.openCast(who)),
      };
    });

    const preview: QuickPreview = {
      type: "cast",
      who,
      ...(speaker ? { speaker } : {}),
      color: src.look.color(who),
      ...(imageUrl ? { imageUrl } : {}),
      ...(src.stageContext?.bgUrl ? { stageBgUrl: src.stageContext.bgUrl } : {}),
      ...(src.stageContext?.bgColor ? { stageBgColor: src.stageContext.bgColor } : {}),
      variants: previewVariants,
    };

    if (canInsert) {
      const spriteStep = castSpriteStep(who, entry, src.insert!, src.assetUrl, src.stageContext);
      const actions: QuickSubAction[] = [
        { label: P.insertSpriteStep, step: spriteStep, run: () => undefined },
        { label: P.openAction, run: () => src.openCast(who) },
      ];
      items.push({
        id: `cast:${who}`,
        label: who,
        detail: `${displaySpeaker}「」`,
        kind: K.cast!,
        category: "cast",
        ...(isActive ? { priority: 26 } : {}),
        words: `${speaker} serifu dialogue chara`,
        icon: () => src.look.face(who, "face-20"),
        actionLabel: P.insertDialogue,
        actions,
        preview,
        run: () => src.insert!([`${displaySpeaker}「」`], displaySpeaker.length + 1),
      });
    } else {
      items.push({
        id: `cast:${who}`,
        label: who,
        detail: speaker,
        kind: K.cast!,
        category: "cast",
        words: speaker,
        icon: () => src.look.face(who, "face-20"),
        actionLabel: P.openAction,
        preview,
        run: () => src.openCast(who),
      });
    }
  }

  for (const a of src.actions) {
    items.push({
      ...a,
      id: a.id ?? `action:${a.label}`,
      kind: a.kind ?? K.action!,
      category: a.category ?? "action",
      actionLabel: a.actionLabel ?? (a.step ? P.openStep : P.runAction),
    });
  }

  const ASSET_WORDS: Readonly<Record<string, string>> = {
    backgrounds: "bg background haikei",
    bgm: "bgm music ongaku kyoku",
    se: "se sound sfx koukaon oto",
    voice: "voice koe boisu",
    characters: "chara sprite tachie",
    images: "image cg still gazo",
    video: "video movie douga",
  };
  for (const [kind, paths] of Object.entries(src.assets)) {
    const name = src.assetKind(kind);
    const kindWords = ASSET_WORDS[kind] ?? "";
    for (const path of paths) {
      const insertCmd = canInsert ? assetInsertLine(kind, path) : null;
      const url = src.assetUrl ? src.assetUrl(kind, path) : undefined;
      const media = mediaKindOf(path);
      let preview: QuickPreview | undefined;
      if (url && media === "image") {
        const bgStage = kind === "backgrounds" && src.stageContext && src.stageContext.sprites.length > 0 ? { bgUrl: url, sprites: src.stageContext.sprites } : undefined;
        preview = { type: "image", url, meta: insertCmd ?? `${name} ${path}`, ...(bgStage ? { stage: bgStage } : {}) };
      } else if (url && media === "audio") {
        preview = { type: "audio", url, meta: insertCmd ?? `${name} ${path}` };
      } else if (insertCmd) {
        preview = { type: "text", title: path, code: insertCmd };
      }

      if (insertCmd) {
        // シナリオ編集中: Enter で即時挿入、Tab でアセット画面を開く
        items.push({
          id: `asset:${kind}/${path}`,
          label: path,
          detail: insertCmd,
          kind: name,
          category: "asset",
          words: `${kind} ${K.asset} ${kindWords}`.trim(),
          actionLabel: P.insertAction,
          actions: [{ label: P.openAssetAction, run: () => src.openAsset(kind, path) }],
          ...(preview ? { preview } : {}),
          run: () => src.insert!([insertCmd]),
        });
      } else {
        items.push({
          id: `asset:${kind}/${path}`,
          label: path,
          detail: "",
          kind: name,
          category: "asset",
          words: `${kind} ${K.asset} ${kindWords}`.trim(),
          actionLabel: P.openAction,
          ...(preview ? { preview } : {}),
          run: () => src.openAsset(kind, path),
        });
      }
    }
  }

  return items;
}
