import { assignAutoSlots, rememberAutoOrder, AUTO_POSITION, castPositionCheck, autoLayoutKeepsSlots, autoLayoutName, autoLayoutPosition, autoLayoutPositionNames, autoLayoutSlots, castSides, CORE_COMMANDS, FRAME_POSITIONS, layoutPercent, shownPositions, spriteProblem, type CommandSpec } from "@liminalia/lang";
import { clearChatMessages } from "./chat.ts";
import { PLAY_HANDLERS } from "./commands-play.ts";
import type { Args, CommandContext, CommandImpl } from "./runtime.ts";
import type { Value } from "./value.ts";
import { filterArg, type Balloon, type SoundOptions, type Sprite } from "./state.ts";

/**
 * 演出・ステージ操作に関わる組み込みコマンドの実装。
 * 各ハンドラはランタイム状態（StageState）を更新してから Host.present へイベントを渡すのみで、実際の描画処理は Host 側が状態とパラメータから行う。
 */

const s = (v: unknown) => String(v ?? "");
const n = (v: unknown) => Number(v ?? 0);
const b = (v: unknown) => v === true;

/** 退場する立ち絵の現在の表情差分を、顔ウィンドウ用の表情状態へ引き継ぐ。 */
function keepFace(ctx: CommandContext, who: string): void {
  const sprite = ctx.state.stage.sprites[who];
  if (sprite) (ctx.state.stage.faces ??= {})[who] = { appearance: sprite.appearance, variant: sprite.variant };
}

/** 自動配置ルール（autoLayout.positions）の人数別配置により現在割り当てられている名前付き立ち位置のマップを返す（パーセント指定や均等割り位置は除く）。 */
function ruledPositions(ctx: CommandContext): Map<string, string> {
  const rules = ctx.runtime.autoLayout;
  const out = new Map<string, string>();
  if (!rules?.positions) return out;
  for (const [who, slot] of autoLayoutSlots(Object.entries(ctx.state.stage.sprites), { rules, side: castSides(ctx.runtime.cast) })) {
    const position = autoLayoutPosition(slot, rules);
    if (position !== AUTO_POSITION && layoutPercent(position) === null) out.set(who, position);
  }
  return out;
}

/**
 * 立ち絵の登場・退場に伴う再配置で名前付き立ち位置へ移動した自動配置キャラクター（except で指定した本人を除く）について、
 * 移動先の立ち位置名が各キャラクターの立ち絵フレームに定義されているか検証し、未定義ならエラーを報告する。before は変更前の ruledPositions。
 */
function reportMovedPositions(ctx: CommandContext, before: ReadonlyMap<string, string>, except?: string): void {
  const cast = ctx.runtime.cast;
  if (!cast) return;
  for (const [who, at] of ruledPositions(ctx)) {
    if (who === except || before.get(who) === at) continue;
    const sprite = ctx.state.stage.sprites[who]!;
    if (sprite.x !== undefined || sprite.y !== undefined) continue;
    const problem = spriteProblem(cast, who, sprite.appearance, sprite.variant, at);
    if (problem?.code === "unknown-position") ctx.runtime.report("error", problem.code, problem.message);
  }
}

function setBackgroundTone(ctx: CommandContext, tone: Value | undefined): void {
  const stage = ctx.state.stage;
  if (tone !== undefined && stage.background) stage.backgroundTone = { image: stage.background, tone: s(tone) };
  else delete stage.backgroundTone;
}

/**
 * メッセージ枠を一時非表示にして次の本文で再表示するコマンド（hide-window）向けに、
 * 再表示時に直前の本文が残らないよう NVL 蓄積段落と noclick 継続本文を破棄する（`@window hide` と同じ扱い）。
 */
function dropPageText(ctx: CommandContext): void {
  delete ctx.state.stage.nvlPages;
  delete ctx.state.stage.noclickPage;
}

const handlers: Record<string, (args: Args, ctx: CommandContext) => unknown> = {
  bg: (a, ctx) => {
    ctx.applyStage({
      type: "background",
      image: typeof a.color === "string" ? null : s(a.image),
      ...(typeof a.color === "string" ? { color: a.color } : {}),
      ...(a.tone === undefined ? {} : { tone: s(a.tone) }),
      ...(typeof a.grade === "string" ? { grade: a.grade } : {}),
      clearText: a["hide-window"] === true,
    });
    return ctx.present(a, b(a.wait));
  },
  plane: (a, ctx) => {
    const planes = { ...(ctx.state.stage.planes ?? {}) };
    planes[s(a.name)] = { image: s(a.image), depth: n(a.depth), ...(b(a.front) ? { front: true } : {}) };
    ctx.state.stage.planes = planes;
    return ctx.present(a, b(a.wait));
  },
  "plane-hide": (a, ctx) => {
    const planes = { ...(ctx.state.stage.planes ?? {}) };
    if (a.name === undefined) for (const k of Object.keys(planes)) delete planes[k];
    else delete planes[s(a.name)];
    if (Object.keys(planes).length > 0) ctx.state.stage.planes = planes;
    else delete ctx.state.stage.planes;
    return ctx.present(a, b(a.wait));
  },
  chara: (a, ctx) => {
    const sprites = ctx.state.stage.sprites;
    const who = s(a.who);
    const before = ruledPositions(ctx);
    let replacing: string | undefined;
    if (a.replace !== undefined) {
      if (a.at !== undefined || a.x !== undefined || a.y !== undefined || a.clear !== undefined || b(a.solo)) {
        ctx.runtime.report("error", "chara-replace-conflict", "replace と at、x、y、clear、solo は同時に指定できません");
        return;
      }
      const target = s(a.replace);
      const layout = { rules: ctx.runtime.autoLayout, side: castSides(ctx.runtime.cast) };
      const slots = autoLayoutSlots(Object.entries(sprites), layout);
      // replace 対象の解決: 標準立ち位置（left / center / right）と autoLayout 上の立ち位置名は同名のキャラクターがいても位置指定として扱う。
      // それ以外で表示中キャラクター名に一致しない指定も立ち位置名（立ち絵フレーム固有の positions 名や、
      // autoLayout.byCount による人数別読み替え後の立ち位置名＝Studio のシーン情報が表示する名前）として照合する
      const positions: readonly string[] = [...FRAME_POSITIONS, ...autoLayoutPositionNames(layout.rules)];
      // 描画側と同様、現在の表情差分フレームに読み替え先の位置定義が存在するキャラクターのみ読み替え後の位置名を適用する（cast 未設定時は制限なし）
      const shown = shownPositions(Object.entries(sprites), layout, castPositionCheck(sprites, ctx.runtime.cast));
      const candidates = positions.includes(target) || !Object.hasOwn(sprites, target)
        ? Object.entries(sprites).filter(([name, sprite]) => {
          const slot = slots.get(name);
          if (slot) return autoLayoutName(slot, layout.rules) === target;
          return sprite.x === undefined && sprite.y === undefined && (sprite.at === target || shown.get(name) === target);
        }).map(([name]) => name)
        : [target];
      if (candidates.length !== 1 || candidates[0] === who || Object.hasOwn(sprites, who)) {
        ctx.runtime.report("error", "chara-replace-target", candidates.length === 0 ? `入れ替え先 ${target} は表示されていません` : candidates.length > 1 ? `入れ替え先 ${target} に複数の人物がいます` : `${who} はすでに表示されています`);
        return;
      }
      replacing = candidates[0]!;
    }
    // clear 指定時は全員退場直後と同様に扱い、同一キャラクター自身の既存表示状態も引き継がない
    if (a.clear !== undefined) {
      for (const other of Object.keys(sprites)) {
        keepFace(ctx, other);
        delete sprites[other];
      }
    }
    const current = sprites[who];
    // if-hidden=true かつ対象キャラクターが既に表示中であれば何もせず終了する（Host 側へも通知しない）
    if (b(a["if-hidden"]) && current) return;
    // 既に表示中のキャラクターは未指定パラメータを現在値のまま維持し（位置は at / x / y がすべて未指定のとき維持）、新規登場時は既定値を使う
    // （variant: "" は基準差分、appearance: "" はキャストの既定セットを表し、Host 側で解決される）
    const placed = a.at !== undefined || a.x !== undefined || a.y !== undefined;
    const sprite: Sprite = {
      variant: a.variant !== undefined ? s(a.variant) : (current?.variant ?? ""),
      appearance: a.appearance !== undefined ? s(a.appearance) : (current?.appearance ?? ""),
      at: a.at !== undefined ? s(a.at) : placed ? "center" : (current?.at ?? "center"),
      flip: a.flip !== undefined ? b(a.flip) : (current?.flip ?? false),
    };
    if (replacing) {
      const previous = sprites[replacing]!;
      sprite.at = previous.at;
      if (previous.autoLayout) sprite.autoLayout = true;
      if (previous.autoSlot) sprite.autoSlot = { ...previous.autoSlot };
      if (previous.x !== undefined) sprite.x = previous.x;
      if (previous.y !== undefined) sprite.y = previous.y;
    }
    if (!replacing && !placed && (current?.autoLayout === true || (!current && b(a["auto-layout"])))) sprite.autoLayout = true;
    if (sprite.autoLayout && current?.autoSlot) sprite.autoSlot = { ...current.autoSlot };
    const x = placed ? a.x : current?.x;
    const y = placed ? a.y : current?.y;
    if (x !== undefined) sprite.x = n(x);
    if (y !== undefined) sprite.y = n(y);
    const width = a.width ?? current?.width;
    const height = a.height ?? current?.height;
    if (width !== undefined) sprite.width = n(width);
    if (height !== undefined) sprite.height = n(height);
    // 重なり順（z）。既定値の 0 は状態オブジェクトを簡潔に保つため省略する
    const z = a.z !== undefined ? n(a.z) : (current?.z ?? 0);
    if (z !== 0) sprite.z = z;
    // 立ち絵に紐づくプラグイン拡張状態（漫符など）は差分差し替え時も引き継ぐ
    if (current?.extra) sprite.extra = current.extra;
    // solo=true: 対象以外の表示中キャラクターをすべて退場させる（Host 側は同じ演出時間でフェードアウトさせる）
    if (b(a.solo)) {
      for (const other of Object.keys(sprites)) {
        if (other === who) continue;
        keepFace(ctx, other);
        delete sprites[other];
      }
    }
    // replace による立ち絵の入れ替え時は、登場順（同一 z 値での前後関係）を維持するためオブジェクトのキー順を保つ
    if (replacing) {
      keepFace(ctx, replacing);
      const ordered = Object.entries(sprites).map(([name, value]) => name === replacing ? [who, sprite] as const : [name, value] as const);
      for (const name of Object.keys(sprites)) delete sprites[name];
      for (const [name, value] of ordered) sprites[name] = value;
    } else sprites[who] = sprite;
    // 自動配置に新規参加したキャラクターを並び順へ組み込み、全員のスロット位置を確定する（挿入位置ルール・退場時固定・定位置指定のいずれかを使用する設定時のみ）
    if (!current && !replacing && sprite.autoLayout && autoLayoutKeepsSlots({ rules: ctx.runtime.autoLayout }, ctx.runtime.cast)) {
      // 再登場キャラクターを以前の並び位置へ戻す（remember）。ステージ上に本人しかいない場合は全員退場後なので履歴をリセットする
      const remember = ctx.runtime.autoLayout?.remember !== false;
      const remembered = remember && Object.keys(sprites).length > 1 ? (ctx.state.stage.autoOrder ?? []) : [];
      const slots = assignAutoSlots(Object.entries(sprites), who, { rules: ctx.runtime.autoLayout, side: castSides(ctx.runtime.cast) }, remember ? remembered : undefined);
      for (const [name, slot] of slots) {
        const value = sprites[name];
        if (value) sprites[name] = { ...value, autoSlot: slot };
      }
      if (remember) ctx.state.stage.autoOrder = rememberAutoOrder(remembered, [...slots].sort(([, p], [, q]) => p.index - q.index).map(([name]) => name));
    }
    // replace で入れ替わったキャラクターは、記憶している自動配置順（autoOrder）でも前任者の位置を引き継ぐ
    if (replacing && sprite.autoLayout && ctx.state.stage.autoOrder) {
      ctx.state.stage.autoOrder = ctx.state.stage.autoOrder.filter((name) => name !== who).map((name) => (name === replacing ? who : name));
    }
    // 静的チェック（lim check）と同等の立ち絵定義エラーを実行時にも報告する（描画自体は既定値・中央配置にフォールバックして続行）
    const cast = ctx.runtime.cast;
    // 自動配置キャラクターは、ルールから導出された立ち位置名が立ち絵フレームに存在するかも検証する
    const slot = sprite.autoLayout && ctx.runtime.autoLayout?.positions ? autoLayoutSlots(Object.entries(sprites), { rules: ctx.runtime.autoLayout, side: castSides(cast) }).get(who) : undefined;
    const ruled = slot ? autoLayoutPosition(slot, ctx.runtime.autoLayout) : "";
    const at = ruled !== "" && ruled !== AUTO_POSITION && layoutPercent(ruled) === null ? ruled : sprite.at;
    const problem = cast ? spriteProblem(cast, who, sprite.appearance, sprite.variant, sprite.x !== undefined || sprite.y !== undefined ? "" : at) : null;
    if (problem) ctx.runtime.report("error", problem.code, problem.message);
    // 再配置によって別の立ち位置へ移動した他の自動配置キャラクターについても立ち位置定義の有無を検証する
    reportMovedPositions(ctx, before, who);
    return ctx.present(replacing ? { ...a, "replace-who": replacing } : a, b(a.wait));
  },
  "chara-config": (a, ctx) => {
    const c = { ...(ctx.state.stage.spriteConfig ?? {}) };
    if (a.focus !== undefined) c.focus = s(a.focus) as NonNullable<typeof c.focus>;
    if (a.dim !== undefined) c.dim = n(a.dim);
    if (a.lower !== undefined) c.lower = n(a.lower);
    if (a.jump !== undefined) c.jump = b(a.jump);
    if (a["move-time"] !== undefined) c.moveTime = n(a["move-time"]);
    if (a.easing !== undefined) c.easing = s(a.easing);
    ctx.state.stage.spriteConfig = c;
    return ctx.present(a, false);
  },
  atmosphere: (a, ctx) => {
    const preset = s(a.preset) as NonNullable<typeof ctx.state.stage.atmosphere>["preset"];
    ctx.state.stage.atmosphere = {
      preset,
      ...(a.vignette !== undefined ? { vignette: n(a.vignette) } : {}),
      ...(a.bloom !== undefined ? { bloom: n(a.bloom) } : {}),
    };
    return ctx.present(a, b(a.wait));
  },
  dof: (a, ctx) => {
    const on = a.who !== undefined ? "chara" : s(a.on);
    if (on === "none") delete ctx.state.stage.dof;
    else ctx.state.stage.dof = { on: on as "background" | "sprites" | "chara", ...(a.who !== undefined ? { who: s(a.who) } : {}), blur: n(a.blur) };
    return ctx.present(a, b(a.wait));
  },
  tone: (a, ctx) => {
    const key = a.who === undefined ? "" : s(a.who);
    const name = s(a.tone);
    const tones = { ...(ctx.state.stage.tones ?? {}) };
    // 全体色調（who 未指定）を変更する場合は、個別のキャラクター指定色調をリセットする
    if (key === "") for (const k of Object.keys(tones)) delete tones[k];
    if (name === "none") delete tones[key];
    else tones[key] = name;
    if (Object.keys(tones).length > 0) ctx.state.stage.tones = tones;
    else delete ctx.state.stage.tones;
    return ctx.present(a, b(a.wait));
  },
  "text-sound": (a, ctx) => {
    (ctx.state.stage.textSound ??= {})[a.who === undefined ? "" : s(a.who)] = { file: s(a.file), volume: n(a.volume), every: Math.max(1, n(a.every)) };
    return ctx.present(a, false);
  },
  "text-sound-off": (a, ctx) => {
    if (a.who === undefined) delete ctx.state.stage.textSound;
    else delete ctx.state.stage.textSound?.[s(a.who)];
    return ctx.present(a, false);
  },
  balloon: (a, ctx) => {
    if (a.mode !== "on") ctx.state.stage.balloon = null;
    else {
      const b: Balloon = {};
      if (a.width !== undefined) b.width = n(a.width);
      if (a.x !== undefined) b.x = n(a.x);
      if (a.y !== undefined) b.y = n(a.y);
      if (a.tail !== undefined && a.tail !== "auto") b.tail = s(a.tail) as NonNullable<Balloon["tail"]>;
      if (a["tail-x"] !== undefined) b.tailX = n(a["tail-x"]);
      ctx.state.stage.balloon = b;
    }
    return ctx.present(a, false);
  },
  "chara-hide": (a, ctx) => {
    const before = ruledPositions(ctx);
    keepFace(ctx, s(a.who));
    delete ctx.state.stage.sprites[s(a.who)];
    reportMovedPositions(ctx, before);
    return ctx.present(a, b(a.wait));
  },
  "chara-hide-all": (a, ctx) => {
    for (const who of Object.keys(ctx.state.stage.sprites)) keepFace(ctx, who);
    ctx.state.stage.sprites = {};
    return ctx.present(a, b(a.wait));
  },
  face: (a, ctx) => {
    (ctx.state.stage.faces ??= {})[s(a.who)] = { appearance: s(a.appearance), variant: s(a.variant) };
    ctx.state.stage.faceShown = { who: s(a.who), appearance: s(a.appearance), variant: s(a.variant) };
    return ctx.present(a, false);
  },
  "face-off": (a, ctx) => {
    delete ctx.state.stage.faceShown;
    return ctx.present(a, false);
  },
  "window-image": (a, ctx) => {
    if (a.image === undefined) delete ctx.state.stage.windowImage;
    else ctx.state.stage.windowImage = s(a.image);
    return ctx.present(a, false);
  },
  bgm: (a, ctx) => {
    ctx.applyStage({ type: "bgm", track: { file: s(a.file), volume: n(a.volume), loop: b(a.loop), ...soundOptions(a) } });
    return ctx.present(a, false);
  },
  "stop-bgm": (a, ctx) => {
    ctx.applyStage({ type: "bgm", track: null });
    return ctx.present(a, false);
  },
  "audio-mix": (a, ctx) => {
    ctx.applyStage({ type: "audio-mix", name: a.name === "none" ? null : s(a.name) });
    return ctx.present(a, false);
  },
  se: (a, ctx) => {
    ctx.applyStage({
      type: "looping-se",
      channel: s(a.channel),
      track: b(a.loop) ? { file: s(a.file), volume: n(a.volume), ...soundOptions(a) } : null,
    });
    return ctx.present(a, false);
  },
  "stop-se": (a, ctx) => {
    ctx.applyStage({ type: "looping-se", channel: s(a.channel), track: null });
    return ctx.present(a, false);
  },
  wait: (a, ctx) => ctx.present(a, true),
  mask: (a, ctx) => {
    ctx.state.stage.mask = s(a.color);
    if (a["hide-window"] !== false) {
      dropPageText(ctx);
      ctx.state.stage.windowSuppressed = true;
    }
    return ctx.present(a, true);
  },
  "mask-off": (a, ctx) => {
    ctx.state.stage.mask = null;
    return ctx.present(a, true);
  },
  "scene-change": (a, ctx) => {
    // ランタイム状態は場面転換完了（明転後）の状態へ先に更新し、Host 側で暗転 → 切り替え → 明転の演出を実行させる
    const stage = ctx.state.stage;
    if (a["hide-chara"] !== false) {
      if (a["hide-who"] !== undefined) {
        const who = s(a["hide-who"]);
        const before = ruledPositions(ctx);
        keepFace(ctx, who);
        delete stage.sprites[who];
        reportMovedPositions(ctx, before);
      } else {
        for (const who of Object.keys(stage.sprites)) keepFace(ctx, who);
        stage.sprites = {};
      }
    }
    if (a.image !== undefined) {
      stage.background = s(a.image);
      delete stage.backgroundGrade;
      delete stage.backgroundColor;
      delete stage.planes;
    } else if (typeof a["bg-color"] === "string") {
      stage.background = null;
      stage.backgroundColor = a["bg-color"];
      delete stage.backgroundGrade;
      delete stage.planes;
    }
    if (a.image !== undefined || a.tone !== undefined) setBackgroundTone(ctx, a.tone);
    stage.mask = a["keep-mask"] === true ? s(a.color) : null;
    if (a["hide-window"] !== false) {
      dropPageText(ctx);
      stage.windowSuppressed = true;
    }
    // 暗転に合わせて BGM を変更または停止する（bgm 指定時は stop-bgm 指定不要）
    if (a.bgm !== undefined) {
      stage.bgm = { file: s(a.bgm), volume: n(a["bgm-volume"] ?? 100), loop: true };
      ((ctx.runtime.system.bgm_heard ??= {}) as Record<string, true>)[s(a.bgm)] = true;
    } else if (a["stop-bgm"] === true) stage.bgm = null;
    // fade-out / fade-in 個別時間が未指定の場合は time の値を補完して Host 側へ渡す
    return ctx.present(
      {
        ...a,
        "fade-out": a["fade-out"] ?? a.time ?? 0,
        "fade-in": a["fade-in"] ?? a.time ?? 0,
        "hide-chara-at": a["hide-at"] ?? a["hide-chara-at"] ?? "covered",
        "hide-window-at": a["hide-window-at"] ?? "start",
        "bg-at": a["bg-at"] ?? "covered",
        "bgm-at": a["stop-bgm-at"] ?? a["bgm-at"] ?? "covered",
      },
      true,
    );
  },
  quake: (a, ctx) => ctx.present(a, b(a.wait)),
  camera: (a, ctx) => {
    // 往復演出（yoyo=true）は最終的なカメラ状態を変更しない（Host 側が一時的に目標値へ動かして元へ戻す）
    if (a.yoyo === true) return ctx.present(a, b(a.wait));
    const camera = { ...ctx.state.stage.camera };
    if (a.zoom !== undefined) camera.zoom = n(a.zoom);
    if (a.x !== undefined) camera.x = n(a.x);
    if (a.y !== undefined) camera.y = n(a.y);
    if (a.rotate !== undefined) camera.rotate = n(a.rotate);
    ctx.applyStage({ type: "camera", camera });
    return ctx.present(a, b(a.wait));
  },
  "reset-camera": (a, ctx) => {
    ctx.applyStage({ type: "camera", camera: { zoom: 1, x: 0, y: 0, rotate: 0 } });
    return ctx.present(a, b(a.wait));
  },
  window: (a, ctx) => {
    ctx.state.stage.window = a.mode === "show";
    delete ctx.state.stage.windowSuppressed;
    if (a.mode === "show") delete ctx.state.stage.windowHidden;
    else {
      ctx.state.stage.windowHidden = true;
      delete ctx.state.stage.nvlPages; // ウィンドウ非表示時は蓄積済み本文もクリアする
      delete ctx.state.stage.noclickPage;
    }
    return ctx.present(a, true);
  },
  nvl: (a, ctx) => {
    ctx.state.stage.nvl = a.mode === "on";
    // NVL スタイル名（ui.nvlStyles）。未指定時は標準の ui.nvl スタイルに戻す
    if (a.mode === "on" && typeof a.style === "string" && a.style !== "") ctx.state.stage.nvlStyle = a.style;
    else delete ctx.state.stage.nvlStyle;
    delete ctx.state.stage.nvlPages;
    delete ctx.state.stage.noclickPage;
    return ctx.present(a, false);
  },
  vertical: (a, ctx) => {
    ctx.state.stage.vertical = a.mode === "on";
    delete ctx.state.stage.nvlPages;
    delete ctx.state.stage.noclickPage;
    return ctx.present(a, false);
  },
  name: (a, ctx) => {
    ctx.state.stage.names = { ...(ctx.state.stage.names ?? {}), [s(a.who)]: s(a.as) };
    return ctx.present(a, false);
  },
  "name-off": (a, ctx) => {
    const names = { ...(ctx.state.stage.names ?? {}) };
    if (a.who === undefined) for (const k of Object.keys(names)) delete names[k];
    else delete names[s(a.who)];
    if (Object.keys(names).length > 0) ctx.state.stage.names = names;
    else delete ctx.state.stage.names;
    return ctx.present(a, false);
  },
  clear: (a, ctx) => {
    delete ctx.state.stage.nvlPages;
    delete ctx.state.stage.noclickPage;
    // 台詞チャットモード時はチャット履歴も NVL 段落と同様にクリアする（`@chat-open` 明示使用のみのチャットは `@clear` では消去しない）
    if (ctx.runtime.chatDialogue) clearChatMessages(ctx.state.stage.extra);
    return ctx.present(a, false);
  },
  "text-speed": (a, ctx) => {
    ctx.state.stage.textSpeed = n(a["per-char"]);
    return ctx.present(a, false);
  },
  "text-speed-reset": (a, ctx) => {
    ctx.state.stage.textSpeed = null;
    return ctx.present(a, false);
  },
  "cg-unlock": (a, ctx) => {
    const system = ctx.runtime.system;
    const unlocked = (system.cg_unlocked ??= {}) as Record<string, true>;
    unlocked[s(a.image)] = true;
  },
  "wait-click": async (a, ctx) => {
    ctx.resumeHere();
    await ctx.present(a, false);
    await ctx.runtime.waitClick();
  },
  stop: (_a, ctx) => ctx.runtime.stop(),
  ...PLAY_HANDLERS,
};

/**
 * 自動実行モード（Host.automated）時に UI を表示せず既定の返値（undefined）で即座に進行させる組み込みコマンド群（CommandImpl.autoplay）。
 * 返値なし時のフォールバック動作はヘッドレス実行時と共通: `@text-input` は initial、`@dialog` は OK、`@item-select` は未選択、`@open-screen` はスキップ。
 */
const AUTOPLAY_WITHOUT_ANSWER: ReadonlySet<string> = new Set(["text-input", "dialog", "item-select", "open-screen"]);

export const CORE_IMPLEMENTATIONS: CommandImpl[] = CORE_COMMANDS.map((spec: CommandSpec) => {
  const run = handlers[spec.name];
  if (!run) throw new Error(`組み込みコマンド @${spec.name} の処理が見つかりません`);
  return { spec, run: async (args: Args, ctx: CommandContext) => void (await run(args, ctx)), ...(AUTOPLAY_WITHOUT_ANSWER.has(spec.name) ? { autoplay: () => undefined } : {}) };
});

/** `@bgm` / `@se` の再生オプション（指定されたパラメータのみ抽出）。 */
function soundOptions(a: Record<string, Value>): SoundOptions {
  const out: SoundOptions = {};
  if (a.bus === "ambience") out.ambience = true;
  if (typeof a["loop-start"] === "number") out.loopStart = a["loop-start"];
  if (typeof a["loop-end"] === "number") out.loopEnd = a["loop-end"];
  if (typeof a.pan === "number" && a.pan !== 0) out.pan = a.pan;
  if (typeof a.rate === "number" && a.rate !== 1) out.rate = a.rate;
  const filter = filterArg(a);
  if (filter) out.filter = filter;
  return out;
}
