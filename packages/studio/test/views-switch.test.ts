import { createEffect, createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import { createViewHost, type ViewHost } from "../src/client/views.tsx";
import type { StudioView } from "../src/plugin.ts";

describe("createViewHost のタブ切り替え", () => {
  it("slots の並びで前の画面へ移っても、2 つの画面が同時に on にならず hide 後に show される", () => {
    const order: string[] = [];
    const overlaps: string[][] = [];
    const view = (id: string): StudioView => ({
      id,
      title: id,
      mount: () => ({
        show: () => void order.push(`show:${id}`),
        hide: () => void order.push(`hide:${id}`),
      }),
    });
    let host!: ViewHost;
    const dispose = createRoot((d) => {
      host = createViewHost(
        [view("map"), view("cast"), view("assets")],
        {
          project: { root: "", name: "", entry: "", screen: { width: 1280, height: 720 }, files: [], cast: {}, commands: [], assets: {} } as never,
          readData: async () => null,
          writeData: async () => ({ ok: true, name: "", hash: "" }),
          assetUrl: () => "",
          notify: () => undefined,
          apiVersion: 1,
          language: "ja",
        } as never,
        () => undefined,
        () => undefined,
      );
      for (const id of host.ids) host.slot(id)!.el = {} as HTMLElement;
      // ビューの on 状態が更新されるたびに、同時に 2 つ以上 on になっていないか記録する
      createEffect(
        () => host.ids.filter((id) => host.slot(id)!.on()),
        (active) => {
          if (active.length > 1) overlaps.push(active);
        },
      );
      return d;
    });
    // 先頭より後ろの cast を開いてから、先頭の map へ切り替える（旧実装では map が先に on になり 2 画面同時表示になっていた）
    host.show("cast");
    host.show("map");
    host.show(null);
    dispose();
    expect(overlaps).toEqual([]);
    expect(order).toEqual(["show:cast", "hide:cast", "show:map", "hide:map"]);
  });
});
