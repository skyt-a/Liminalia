import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import type { Cast } from "@liminalia/lang";
import { fetchCastState } from "./asset-import.ts";
import { acceptFor, mediaOf } from "./model/asset-kind.ts";
import { isImage } from "./model/assets.ts";
import { resolveFolderCovers } from "./model/folder-cover.ts";
import { middleTruncated } from "./dom.ts";
import { S } from "./strings.ts";
import { cancelThumb, setThumb } from "./thumbs.ts";
import { Icon } from "./ui/icon.tsx";
import { pushLayer } from "./ui/layers.tsx";
import { closeOnOutside, Modal } from "./ui/modal.tsx";

/**
 * 検索機能付きの素材選択モーダル（素材タブに近い UI で背景・BGM・効果音・画像・動画などを選択する）。
 * インスペクタのコマンド編集（`panes/inspector.tsx`）やパス選択欄（`path-picker.tsx`）から呼び出される。
 */
export interface AssetPickerOptions {
  /** 素材カテゴリフォルダ名（`"backgrounds"`, `"bgm"`, `"se"`, `"voice"`, `"image"`, `"characters"`, `"video"` など）。 */
  folder: string;
  /** 選択候補となる素材の相対パス配列（または最新の配列を返す Accessor）。 */
  paths: readonly string[] | (() => readonly string[]);
  /** 素材のプレビュー URL を生成する関数。 */
  assetUrl(folder: string, path: string): string;
  /** 現在選択されている相対パス。 */
  current?: string | undefined;
  /** 現在のシナリオファイル内で使用中の相対パス一覧（一覧で優先表示し、使用中バッジを付ける）。 */
  used?: readonly string[] | undefined;
  /** モーダルのタイトル（省略時はカテゴリ名から自動生成）。 */
  title?: string | undefined;
  /** 未指定（選択解除 `""`）を許可するか。 */
  allowEmpty?: boolean | undefined;
  /** 新規ファイルを素材フォルダへアップロードするコールバック（指定時は「ファイルから追加」とドラッグ＆ドロップを有効化）。 */
  upload?(folder: string, file: File): Promise<string | null>;
}

function formatAudioTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const parentDir = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
/** 大文字・小文字およびカタカナ・ひらがなを正規化して比較用文字列に変換する。 */
const foldText = (text: string) => text.toLowerCase().replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

/** 各ディレクトリ配下のファイル総数（サブフォルダ内を含む）を1パスで集計する。 */
function countByDir(paths: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const path of paths) {
    let slash = path.indexOf("/");
    while (slash !== -1) {
      const d = path.slice(0, slash);
      counts.set(d, (counts.get(d) ?? 0) + 1);
      slash = path.indexOf("/", slash + 1);
    }
  }
  return counts;
}

/** 検索クエリに一致するパスを関連度順にソートして返す（ファイル名先頭一致 > パス先頭一致 > 部分一致、同順位は使用中を優先）。 */
export function filterAssetPaths(paths: readonly string[], query: string, used: ReadonlySet<string>): string[] {
  const q = foldText(query.trim());
  if (!q) {
    return [...paths].sort((a, b) => {
      const ua = used.has(a) ? 0 : 1;
      const ub = used.has(b) ? 0 : 1;
      return ua - ub || a.localeCompare(b);
    });
  }
  const scored: { path: string; score: number }[] = [];
  for (const path of paths) {
    const folded = foldText(path);
    const at = folded.indexOf(q);
    if (at < 0) continue;
    const name = foldText(baseName(path));
    const rank = name.startsWith(q) ? 0 : at === 0 ? 1 : 2;
    scored.push({ path, score: rank * 2 + (used.has(path) ? 0 : 1) });
  }
  return scored.sort((a, b) => a.score - b.score || a.path.localeCompare(b.path)).map((s) => s.path);
}

/** 素材選択モーダルを開き、選択された相対パスを返す（キャンセル時は `null`、選択解除時は `""`）。 */
export function pickAsset(options: AssetPickerOptions): Promise<string | null> {
  let result: string | null = null;
  const refs: { search?: HTMLInputElement } = {};
  const kindLabel = S.assets.kinds[options.folder] ?? options.folder;
  const title = options.title ?? S.assetPicker.title(kindLabel);
  return new Promise<string | null>((resolve) => {
    let dialog: HTMLDialogElement | null = null;
    const remove = pushLayer(() => {
      const el = (
        <dialog class="dialog asset-picker-dialog" aria-label={title} onMouseDown={closeOnOutside}>
          <AssetPickerDialog
            options={options}
            kindLabel={kindLabel}
            title={title}
            refs={refs}
            choose={(path) => {
              result = path;
              dialog?.close();
            }}
            cancel={() => dialog?.close()}
          />
        </dialog>
      );
      if (el instanceof HTMLDialogElement) dialog = el;
      const closed = () => {
        const answer = result;
        remove();
        resolve(answer);
      };
      return (
        <Modal closed={closed} back focus={() => refs.search ?? null}>
          {el}
        </Modal>
      );
    });
  });
}

function AssetPickerDialog(props: {
  options: AssetPickerOptions;
  kindLabel: string;
  title: string;
  refs: { search?: HTMLInputElement };
  choose(path: string): void;
  cancel(): void;
}) {
  const T = S.assetPicker;
  const readPaths = () => (typeof props.options.paths === "function" ? props.options.paths() : props.options.paths);
  const [extraPaths, setExtraPaths] = createSignal<readonly string[]>([]);
  const allPaths = createMemo(() => {
    const base = readPaths();
    const extra = extraPaths();
    if (extra.length === 0) return base;
    const seen = new Set(base);
    return [...base, ...extra.filter((p) => !seen.has(p))];
  });
  const usedSet = createMemo(() => new Set(props.options.used ?? []));
  const initialPath = props.options.current && allPaths().includes(props.options.current) ? props.options.current : null;
  const [dir, setDir] = createSignal(initialPath ? parentDir(initialPath) : "");
  const [query, setQuery] = createSignal("");
  const [selected, setSelected] = createSignal<string | null>(initialPath);
  const [drop, setDrop] = createSignal(false);
  const [uploading, setUploading] = createSignal(false);
  const [cast, setCast] = createSignal<Cast | null>(null);
  if (props.options.folder === "characters") {
    let alive = true;
    onCleanup(() => {
      alive = false;
    });
    void fetchCastState().then(
      (s) => {
        if (alive) setCast(s.file.cast);
      },
      () => undefined,
    );
  }
  /** 現在試聴中の音声パス（各カードの再生ボタンと右側プレーヤーで単一の隠し `<audio>` 要素を共有して連動させる）。 */
  const [playing, setPlaying] = createSignal<string | null>(null);
  const [currentTime, setCurrentTime] = createSignal(0);
  const [duration, setDuration] = createSignal(0);
  const [muted, setMuted] = createSignal(false);
  let previewAudio: HTMLAudioElement | undefined;
  let previewVideo: HTMLVideoElement | undefined;
  let fileInput: HTMLInputElement | undefined;

  const pauseAudio = () => {
    if (previewAudio && !previewAudio.paused) previewAudio.pause();
    setPlaying(null);
  };
  const stopAllMedia = () => {
    pauseAudio();
    if (previewAudio) previewAudio.currentTime = 0;
    setCurrentTime(0);
    if (previewVideo) previewVideo.pause();
  };
  onCleanup(stopAllMedia);

  const togglePlay = (path: string) => {
    const audio = previewAudio;
    if (!audio) return;
    if (selected() === path && !audio.paused) {
      audio.pause();
      setPlaying(null);
      return;
    }
    if (previewVideo) previewVideo.pause();
    const url = props.options.assetUrl(props.options.folder, path);
    if (selected() !== path || audio.getAttribute("src") !== url) {
      audio.setAttribute("src", url);
      audio.currentTime = 0;
      setCurrentTime(0);
      setDuration(0);
      setSelected(path);
    }
    setPlaying(path);
    void audio.play().catch(() => {
      // 自動再生制限やデコード失敗時は試聴中状態を解除する
      if (selected() === path) setPlaying(null);
    });
  };

  const dirCounts = createMemo(() => countByDir(allPaths()));
  const crumbs = createMemo(() => (dir() ? dir().split("/") : []));
  const searching = createMemo(() => query().trim() !== "");

  /** 非検索時に表示する現在フォルダ直下のサブフォルダ一覧。 */
  const subDirs = createMemo(() => {
    if (searching()) return [];
    const currentDir = dir();
    const counts = dirCounts();
    return [...counts.keys()].filter((d) => parentDir(d) === currentDir).sort((a, b) => a.localeCompare(b));
  });
  const dirCovers = createMemo(() => resolveFolderCovers(props.options.folder, subDirs(), allPaths(), cast()));
  const portraitDir = props.options.folder === "characters";
  const folderSiblings = createMemo(() => subDirs().map(baseName));

  /** 一覧に表示するファイル群（検索中は全フォルダ横断、通常時は現在開いているフォルダ直下のみ）。 */
  const visibleFiles = createMemo(() => {
    const paths = allPaths();
    if (searching()) return filterAssetPaths(paths, query(), usedSet());
    const currentDir = dir();
    const inDir = paths.filter((p) => parentDir(p) === currentDir);
    return filterAssetPaths(inDir, "", usedSet());
  });
  const fileSiblings = createMemo(() => visibleFiles().map(baseName));

  const handleUpload = async (files: readonly File[]) => {
    const upload = props.options.upload;
    if (!upload || files.length === 0 || uploading()) return;
    setUploading(true);
    let lastAdded: string | null = null;
    try {
      for (const file of files) {
        const added = await upload(props.options.folder, file);
        if (added) {
          lastAdded = added;
          setExtraPaths((prev) => (prev.includes(added) ? prev : [...prev, added]));
        }
      }
      if (lastAdded) {
        setQuery("");
        if (props.refs.search) props.refs.search.value = "";
        setDir(parentDir(lastAdded));
        selectFile(lastAdded);
      }
    } finally {
      setUploading(false);
    }
  };

  const selectFile = (path: string) => {
    if (selected() === path) return;
    pauseAudio();
    if (previewVideo) previewVideo.pause();
    setSelected(path);
  };

  const confirmSelected = () => {
    const s = selected();
    if (s) {
      stopAllMedia();
      props.choose(s);
    }
  };

  const accept = acceptFor(props.options.folder);
  const selectedMedia = createMemo(() => {
    const s = selected();
    if (!s) return null;
    if (isImage(s)) return "image" as const;
    return mediaOf(s);
  });
  const selectedAudioUrl = createMemo(() => {
    const s = selected();
    return s && selectedMedia() === "audio" ? props.options.assetUrl(props.options.folder, s) : undefined;
  });
  // togglePlay が先に src を設定して play() を開始した際、同一 URL の再代入で再生が途切れないよう属性値が異なるときだけ更新する
  createEffect(
    () => selectedAudioUrl(),
    (url) => {
      const audio = previewAudio;
      if (!audio) return;
      if (!url) {
        setCurrentTime(0);
        setDuration(0);
        if (audio.hasAttribute("src")) {
          audio.removeAttribute("src");
          audio.load();
        }
      } else if (audio.getAttribute("src") !== url) {
        setCurrentTime(0);
        setDuration(0);
        audio.setAttribute("src", url);
      }
    },
  );
  const isPlayingSelected = () => selected() !== null && playing() === selected();
  const seekPercent = () => {
    const d = duration();
    if (!(d > 0)) return "0%";
    return `${Math.min(100, Math.max(0, (currentTime() / d) * 100)).toFixed(2)}%`;
  };

  return (
    <div
      class={["asset-picker-shell", { "is-drop": drop() }]}
      onDragOver={(e) => {
        if (!props.options.upload || !e.dataTransfer?.types.includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setDrop(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(false);
      }}
      onDrop={(e) => {
        setDrop(false);
        const files = [...(e.dataTransfer?.files ?? [])];
        if (!props.options.upload || files.length === 0) return;
        e.preventDefault();
        void handleUpload(files);
      }}
    >
      <header class="asset-picker-head">
        <div class="asset-picker-head-text">
          <h3>{props.title}</h3>
          <span class="asset-picker-count">{T.count(allPaths().length)}</span>
        </div>
        <button type="button" class="ghost icon-btn" title={S.inspectorClose} aria-label={S.inspectorClose} onClick={() => { stopAllMedia(); props.cancel(); }}>
          <Icon name="close" />
        </button>
      </header>

      <div class="asset-picker-bar">
        <nav class="assets-crumbs" aria-label={props.kindLabel}>
          <button
            type="button"
            class="ghost"
            onClick={() => {
              setDir("");
              setQuery("");
              if (props.refs.search) props.refs.search.value = "";
            }}
          >
            {props.kindLabel}
          </button>
          <For each={crumbs()}>
            {(seg, i) => (
              <>
                <span class="assets-sep">/</span>
                <button
                  type="button"
                  class="ghost"
                  onClick={() => {
                    setDir(crumbs().slice(0, i() + 1).join("/"));
                    setQuery("");
                    if (props.refs.search) props.refs.search.value = "";
                  }}
                >
                  {seg}
                </button>
              </>
            )}
          </For>
        </nav>

        <input
          type="search"
          class="asset-picker-search"
          placeholder={T.search}
          aria-label={T.search}
          ref={(el) => (props.refs.search = el)}
          onInput={(e) => setQuery(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.isComposing) {
              const files = visibleFiles();
              const cur = selected();
              if (cur && files.includes(cur)) {
                e.preventDefault();
                confirmSelected();
              } else if (files.length === 1) {
                e.preventDefault();
                stopAllMedia();
                props.choose(files[0]!);
              }
            }
          }}
        />

        <Show when={props.options.upload}>
          <button
            type="button"
            class="ghost asset-picker-upload"
            disabled={uploading()}
            title={S.dropImport.fromFileTitle(props.options.folder)}
            onClick={() => fileInput?.click()}
          >
            <Icon name="plus" />
            <span>{S.dropImport.fromFile}</span>
          </button>
          <input
            type="file"
            hidden
            multiple
            accept={accept || undefined}
            ref={(el) => (fileInput = el)}
            onChange={(e) => {
              const el = e.currentTarget;
              const files = [...(el.files ?? [])];
              el.value = "";
              void handleUpload(files);
            }}
          />
        </Show>
      </div>

      <div class="asset-picker-body">
        <div class="asset-picker-scroll">
          <Show
            when={subDirs().length > 0 || visibleFiles().length > 0}
            fallback={
              <p class="assets-empty">
                {searching() ? T.noMatch(query().trim()) : T.empty}
              </p>
            }
          >
            <div class="asset-picker-grid" role="listbox" aria-label={props.title}>
              <For each={subDirs()}>
                {(d) => {
                  const cover = () => dirCovers().get(d);
                  return (
                    <button
                      type="button"
                      class={["asset-tile", "is-dir", { "has-cover": !!cover() }]}
                      title={d}
                      onClick={() => setDir(d)}
                    >
                      <span class={["asset-thumb", { "is-portrait": portraitDir && !!cover() }]}>
                        <Show
                          when={cover()}
                          fallback={
                            <span class="asset-glyph">
                              <Icon name="folder" />
                            </span>
                          }
                        >
                          {(coverPath) => (
                            <>
                              <AssetThumbImg url={props.options.assetUrl(props.options.folder, coverPath())} />
                              <span class="asset-dir-badge" aria-hidden="true">
                                <Icon name="folder" />
                              </span>
                            </>
                          )}
                        </Show>
                      </span>
                      <span class="asset-name mono">{middleTruncated(baseName(d), folderSiblings())}</span>
                      <span class="asset-meta">{T.count(dirCounts().get(d) ?? 0)}</span>
                    </button>
                  );
                }}
              </For>

              <For each={visibleFiles()}>
                {(path) => {
                  const media = isImage(path) ? "image" : mediaOf(path);
                  const url = () => props.options.assetUrl(props.options.folder, path);
                  const isUsed = () => usedSet().has(path);
                  const folderPart = parentDir(path);
                  return (
                    <div
                      role="option"
                      tabindex={0}
                      aria-selected={selected() === path ? "true" : "false"}
                      class={["asset-tile", { on: selected() === path }]}
                      title={path}
                      data-path={path}
                      onClick={() => selectFile(path)}
                      onDblClick={() => {
                        stopAllMedia();
                        props.choose(path);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          stopAllMedia();
                          props.choose(path);
                        } else if (e.key === " ") {
                          e.preventDefault();
                          selectFile(path);
                        }
                      }}
                    >
                      <span class="asset-thumb">
                        {media === "image" ? (
                          <AssetThumbImg url={url()} />
                        ) : media === "audio" ? (
                          <span class="asset-picker-audio-thumb">
                            <span class="asset-glyph">
                              <Icon name="note" />
                            </span>
                            <button
                              type="button"
                              class={["ghost icon-btn asset-picker-play", { on: playing() === path }]}
                              title={playing() === path ? T.pause : T.play}
                              aria-label={playing() === path ? T.pause : T.play}
                              onClick={(e) => {
                                e.stopPropagation();
                                togglePlay(path);
                              }}
                            >
                              <Icon name={playing() === path ? "pause" : "play"} />
                            </button>
                          </span>
                        ) : (
                          <span class="asset-glyph">
                            <Icon name={media === "video" ? "video" : "file"} />
                          </span>
                        )}
                      </span>
                      <span class="asset-name mono">{middleTruncated(baseName(path), fileSiblings())}</span>
                      <Show when={(searching() && folderPart) || isUsed()}>
                        <span class="asset-meta">
                          {searching() && folderPart ? folderPart : ""}
                          {searching() && folderPart && isUsed() ? " " : ""}
                          {isUsed() ? T.used : ""}
                        </span>
                      </Show>
                    </div>
                  );
                }}
              </For>
            </div>
          </Show>
        </div>

        <aside class="asset-picker-preview">
          <audio
            preload="metadata"
            hidden
            ref={(el) => {
              previewAudio = el;
              const url = selectedAudioUrl();
              if (url) el.setAttribute("src", url);
            }}
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration;
              setDuration(Number.isFinite(d) && d > 0 ? d : 0);
              setCurrentTime(e.currentTarget.currentTime || 0);
            }}
            onDurationChange={(e) => {
              const d = e.currentTarget.duration;
              setDuration(Number.isFinite(d) && d > 0 ? d : 0);
            }}
            onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime || 0)}
            onVolumeChange={(e) => setMuted(e.currentTarget.muted)}
            onPlay={() => {
              if (previewVideo) previewVideo.pause();
              const s = selected();
              if (s && selectedMedia() === "audio") setPlaying(s);
            }}
            onPause={() => {
              if (previewAudio?.paused) setPlaying(null);
            }}
            onEnded={() => {
              setPlaying(null);
              setCurrentTime(0);
              if (previewAudio) previewAudio.currentTime = 0;
            }}
            onError={() => setPlaying(null)}
          />
          <p class="asset-picker-preview-empty" hidden={selected() !== null}>
            {T.previewEmpty}
          </p>
          <div class="asset-picker-audio-card" hidden={selected() === null || selectedMedia() !== "audio"}>
            <div
              class={["asset-picker-audio-art", { "is-playing": isPlayingSelected() }]}
              onClick={() => {
                const s = selected();
                if (s) togglePlay(s);
              }}
            >
              <Icon name="note" />
            </div>
            <div class="asset-picker-audio-controls">
              <button
                type="button"
                class={["ghost icon-btn asset-picker-audio-btn", { on: isPlayingSelected() }]}
                title={isPlayingSelected() ? T.pause : T.play}
                aria-label={isPlayingSelected() ? T.pause : T.play}
                onClick={() => {
                  const s = selected();
                  if (s) togglePlay(s);
                }}
              >
                <Icon name={isPlayingSelected() ? "pause" : "play"} />
              </button>
              <input
                type="range"
                class="asset-picker-seek"
                aria-label={T.seek}
                min="0"
                max={duration() > 0 ? duration() : 1}
                step="0.05"
                value={currentTime()}
                disabled={!(duration() > 0)}
                style={{ "--seek-pct": seekPercent() }}
                onInput={(e) => {
                  const next = Number(e.currentTarget.value);
                  if (!Number.isFinite(next) || !previewAudio) return;
                  previewAudio.currentTime = next;
                  setCurrentTime(next);
                }}
              />
              <span class="asset-picker-audio-time">
                {`${formatAudioTime(currentTime())} / ${duration() > 0 ? formatAudioTime(duration()) : "--:--"}`}
              </span>
              <button
                type="button"
                class="ghost icon-btn asset-picker-audio-mute"
                title={muted() ? T.unmute : T.mute}
                aria-label={muted() ? T.unmute : T.mute}
                aria-pressed={muted() ? "true" : "false"}
                onClick={() => {
                  if (!previewAudio) return;
                  previewAudio.muted = !previewAudio.muted;
                  setMuted(previewAudio.muted);
                }}
              >
                <Icon name={muted() ? "soundOff" : "sound"} />
              </button>
            </div>
          </div>
          <div class="assets-preview" hidden={selected() === null || selectedMedia() === "audio"}>
            <Show when={selected() && selectedMedia() === "image"}>
              <img src={props.options.assetUrl(props.options.folder, selected()!)} alt="" />
            </Show>
            <Show when={selected() && selectedMedia() === "video"}>
              <video
                controls
                src={props.options.assetUrl(props.options.folder, selected()!)}
                ref={(el) => (previewVideo = el)}
                onPlay={() => pauseAudio()}
              />
            </Show>
            <Show when={selected() && selectedMedia() !== "image" && selectedMedia() !== "audio" && selectedMedia() !== "video"}>
              <span class="asset-glyph">
                <Icon name="file" />
              </span>
            </Show>
          </div>
          <Show when={selected()}>
            {(sel) => (
              <>
                <p class="asset-picker-preview-name mono">{baseName(sel())}</p>
                <p class="asset-picker-preview-path mono">{sel()}</p>
                <Show when={usedSet().has(sel())}>
                  <p class="asset-picker-preview-meta">{T.used}</p>
                </Show>
              </>
            )}
          </Show>
        </aside>
      </div>

      <footer class="asset-picker-footer">
        <span class="asset-picker-chosen mono" title={selected() ?? ""}>
          {selected() ?? ""}
        </span>
        <Show when={props.options.allowEmpty && props.options.current}>
          <button
            type="button"
            class="ghost"
            onClick={() => {
              stopAllMedia();
              props.choose("");
            }}
          >
            {T.clear}
          </button>
        </Show>
        <button
          type="button"
          class="ghost"
          onClick={() => {
            stopAllMedia();
            props.cancel();
          }}
        >
          {S.confirm.cancel}
        </button>
        <button type="button" class="primary" disabled={!selected()} onClick={confirmSelected}>
          {T.choose}
        </button>
      </footer>
    </div>
  );
}

/** サムネイル画像を遅延読み込みし、アンマウント時にリクエストを中断する `<img>` コンポーネント。 */
function AssetThumbImg(props: { url: string }) {
  let img!: HTMLImageElement;
  onCleanup(() => {
    if (img) cancelThumb(img);
  });
  return (
    <img
      alt=""
      decoding="async"
      draggable="false"
      ref={(el) => {
        img = el;
        setThumb(el, props.url, 256);
      }}
    />
  );
}
