import { clipStoryText, plainText, type Flow, type FlowScene } from "@liminalia/lang";
import type { Translator } from "@liminalia/runtime";
import type { FlowchartScreenApi } from "../plugin.ts";
import { TEXT } from "./strings.ts";
import { button, el, header, swallow } from "./ui.ts";

/** シーンノード矩形のサイズとノード間余白（px）。 */
const BOX_W = 210;
const BOX_H = 58;
const GAP_X = 70;
const GAP_Y = 22;
const SVG_NS = "http://www.w3.org/2000/svg";

/** 直近に開いていたタブの記憶。 */
let lastTab: "flow" | "endings" = "flow";

/**
 * 本文のない場面だけを通って既読の場面に着けるか、到達済みの側から逆にたどる。
 * エンディング集計だけなら関係のない場面のセーブは読まない。ループがあっても
 * 各場面の読み込みは一度で、本文のある未読場面を飛び越さない。
 */
export function sceneProgress(flow: Flow, targets: readonly FlowScene[], stored: (id: string) => boolean, read: (anchor: NonNullable<FlowScene["anchor"]>) => boolean) {
  const saved = new Set<string>();
  const reached = new Set<string>();
  const seen = new Set<string>();
  const parents = new Map<string, string[]>();
  let children: Map<string, FlowScene[]> | undefined;
  const queue = [...targets];
  for (const scene of queue) {
    if (seen.has(scene.id)) continue;
    seen.add(scene.id);
    if (stored(scene.id)) {
      saved.add(scene.id);
      reached.add(scene.id);
    } else if (scene.anchor) {
      if (read(scene.anchor)) reached.add(scene.id);
    } else {
      if (!children) {
        children = new Map();
        const byId = new Map(flow.scenes.map((s) => [s.id, s]));
        for (const { from, to } of flow.links) {
          const target = byId.get(to);
          if (target) (children.get(from) ?? children.set(from, []).get(from)!).push(target);
        }
      }
      for (const child of children.get(scene.id) ?? []) {
        (parents.get(child.id) ?? parents.set(child.id, []).get(child.id)!).push(scene.id);
        if (!seen.has(child.id)) queue.push(child);
      }
    }
  }
  // Set の反復中に追加した親も順次処理する。
  for (const id of reached) for (const parent of parents.get(id) ?? []) reached.add(parent);
  return { saved, reached };
}

/**
 * フローチャートの各シーンのグリッド配置（列・行）を算出する。
 * 開始シーンからのリンク深さを列（左から右）とし、同一列内はシナリオ上の定義順で上から並べる。
 * 後方へ戻るバックエッジ（深さが浅くなる遷移）は列の決定には使用しない。
 */
export function layoutFlow(flow: Flow): Map<string, { col: number; row: number }> {
  const out = new Map<string, string[]>();
  for (const l of flow.links) (out.get(l.from) ?? out.set(l.from, []).get(l.from)!).push(l.to);
  const depth = new Map<string, number>([[flow.entry, 0]]);
  const queue = [flow.entry];
  let last = 0;
  for (const id of queue) {
    const d = depth.get(id)!;
    last = d;
    for (const to of out.get(id) ?? []) {
      if (depth.has(to)) continue;
      depth.set(to, d + 1);
      queue.push(to);
    }
  }
  // 開始シーンからリンクで到達しない孤立シーン（動的コマンド遷移のみ等）は末尾列の右隣に配置する
  const rows = new Map<number, number>();
  const pos = new Map<string, { col: number; row: number }>();
  for (const s of flow.scenes) {
    const col = depth.get(s.id) ?? last + 1;
    const row = rows.get(col) ?? 0;
    rows.set(col, row + 1);
    pos.set(s.id, { col, row });
  }
  return pos;
}

/**
 * フローチャートのシーン見出し（冒頭本文）および選択肢ラベルを現在のプレイ言語へ翻訳する
 * （翻訳エントリが無い項目や原文キーを持たない旧形式の flow.json は原文を維持する）。
 * 見出しは原文と同様に話者名を先頭に付加し、同じ文字数上限で切り詰める。
 */
export function localizeFlow(flow: Flow, tr: Translator | null): Flow {
  if (!tr) return flow;
  const scenes = flow.scenes.map((s) => {
    const k = s.titleKey;
    const content = k ? tr.line(k.file, k.source, k.context, k.id) : null;
    if (!k || !content) return s;
    const speaker = k.speaker ? (tr.speaker(k.speaker) ?? k.speaker) : "";
    return { ...s, title: clipStoryText(speaker ? `${speaker}${plainText(content)}` : plainText(content).trim()) };
  });
  const links = flow.links.map((l) => {
    const k = l.choiceKey;
    const content = k ? tr.option(k.file, k.source, k.context, k.id) : null;
    return k && content ? { ...l, choice: clipStoryText(plainText(content)) } : l;
  });
  return { ...flow, scenes, links };
}

/** 標準のフローチャート画面を生成する（フローチャート／エンディング一覧の2タブ構成）。 */
export function createFlowchart(api: FlowchartScreenApi): { el: HTMLElement; back(): boolean } {
  const root = el("div", "lm-screen lm-flow");
  swallow(root);
  const body = el("div", "lm-flow-body");
  const nav = el("nav", "lm-tabs");
  const tabs = new Map<"flow" | "endings", HTMLButtonElement>();
  for (const t of ["flow", "endings"] as const) {
    const b = button("lm-tab", TEXT.flowchart.tabs[t], () => show(t));
    tabs.set(t, b);
    nav.append(b);
  }
  const reachedEndings = api.endings.filter((e) => e.reached).length;
  const summary = el("span", "lm-flow-summary", TEXT.flowchart.readRate(Math.floor(api.readRate * 100)), el("span", "lm-flow-sep"), TEXT.flowchart.endingCount(reachedEndings, api.endings.length));
  root.append(header(TEXT.flowchart.heading, api.close, nav, summary), body);

  function show(tab: "flow" | "endings"): void {
    lastTab = tab;
    for (const [t, b] of tabs) b.setAttribute("aria-pressed", String(t === tab));
    body.replaceChildren(tab === "flow" ? chart() : endingList());
  }

  const endingNames = new Map(api.endings.map((e) => [e.scene.id, e.name]));
  const choicesByScene = new Map<string, string[]>();
  for (const link of api.flow.links) {
    if (link.choice) (choicesByScene.get(link.from) ?? choicesByScene.set(link.from, []).get(link.from)!).push(link.choice);
  }

  function sceneButton(scene: FlowScene, cls: string): HTMLElement {
    const reached = api.reached(scene);
    const jump = reached && api.canJump(scene);
    const b = button(`${cls}${reached ? "" : " is-locked"}${scene.end ? " is-end" : ""}`, "", () => jump && api.jump(scene));
    b.disabled = !jump;
    b.title = reached ? api.title(scene) : "";
    b.append(el("span", "lm-flow-title", reached ? api.title(scene) || TEXT.flowchart.untitled : TEXT.flowchart.locked));
    // エンディング到達シーンには翻訳済みの種別・エンディング名バッジを表示する
    if (scene.end) b.append(el("span", "lm-flow-badge", reached && scene.end.ending ? (endingNames.get(scene.id) ?? scene.end.ending) : TEXT.flowchart.end));
    return b;
  }

  function chart(): HTMLElement {
    const pos = layoutFlow(api.flow);
    let cols = 1;
    let rows = 1;
    for (const { col, row } of pos.values()) {
      cols = Math.max(cols, col + 1);
      rows = Math.max(rows, row + 1);
    }
    const width = cols * (BOX_W + GAP_X);
    // 後方へ戻る矢印が最下段ノードの下側を迂回できるよう余白を確保する
    const height = rows * (BOX_H + GAP_Y) + GAP_Y;
    const canvas = el("div", "lm-flow-canvas");
    Object.assign(canvas.style, { width: `${width}px`, height: `${height}px` });
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "lm-flow-lines");
    svg.setAttribute("width", String(width));
    svg.setAttribute("height", String(height));
    const at = (id: string) => {
      const p = pos.get(id)!;
      return { x: p.col * (BOX_W + GAP_X), y: p.row * (BOX_H + GAP_Y) };
    };
    const byId = new Map(api.flow.scenes.map((s) => [s.id, s]));
    for (const l of api.flow.links) {
      const from = byId.get(l.from);
      const to = byId.get(l.to);
      if (!from || !to || !pos.has(l.from) || !pos.has(l.to)) continue;
      const a = at(l.from);
      const b = at(l.to);
      const x1 = a.x + BOX_W;
      const y1 = a.y + BOX_H / 2;
      const x2 = b.x;
      const y2 = b.y + BOX_H / 2;
      const path = document.createElementNS(SVG_NS, "path");
      // 右方向への順行リンクは水平ベジェ曲線、同列・後方への戻りリンクはノード下側を迂回する曲線で描画する
      const below = Math.max(a.y, b.y) + BOX_H + GAP_Y;
      const d = x2 > x1 ? `M${x1},${y1} C${x1 + GAP_X / 2},${y1} ${x2 - GAP_X / 2},${y2} ${x2},${y2}` : `M${a.x + BOX_W / 2},${a.y + BOX_H} C${a.x + BOX_W / 2},${below} ${b.x + BOX_W / 2},${below} ${b.x + BOX_W / 2},${b.y + BOX_H}`;
      path.setAttribute("d", d);
      const known = api.reached(from) && api.reached(to);
      path.setAttribute("class", known ? "is-known" : "");
      svg.append(path);
    }
    canvas.append(svg);
    for (const s of api.flow.scenes) {
      if (!pos.has(s.id)) continue;
      const b = sceneButton(s, "lm-flow-scene");
      const p = at(s.id);
      Object.assign(b.style, { left: `${p.x}px`, top: `${p.y}px`, width: `${BOX_W}px`, height: `${BOX_H}px` });
      // 到達済みシーンから分岐する選択肢ラベルはツールチップに追記する（未到達シーンの選択肢は伏せる）
      const choices = api.reached(s) ? choicesByScene.get(s.id) ?? [] : [];
      if (choices.length > 0) b.title = `${b.title}\n${choices.map((c) => `- ${c}`).join("\n")}`;
      canvas.append(b);
    }
    const scroll = el("div", "lm-flow-scroll", canvas);
    // 初期表示時に先頭シーンが見えるよう左上へスクロールする
    requestAnimationFrame(() => scroll.scrollTo({ left: 0, top: 0 }));
    return scroll;
  }

  function endingList(): HTMLElement {
    const list = el("div", "lm-extra-list lm-flow-endings");
    if (api.endings.length === 0) list.append(el("p", "lm-log-empty", TEXT.flowchart.noEndings));
    api.endings.forEach((e, i) => {
      const row = sceneButton(e.scene, "lm-extra-row lm-flow-ending");
      if (e.kind) row.dataset.kind = e.kind;
      row.replaceChildren(
        el("span", "lm-extra-no", String(i + 1).padStart(2, "0")),
        el("span", "lm-extra-name", e.reached ? e.name : TEXT.flowchart.locked),
        el("span", "lm-extra-desc", e.reached ? api.title(e.scene) : ""),
      );
      list.append(row);
    });
    return list;
  }

  show(lastTab);
  return { el: root, back: () => false };
}
