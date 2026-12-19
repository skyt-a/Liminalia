import { dataDocument, defineStudioPlugin } from "@liminalia/sdk/studio";
import { buildOutcomes, menuSlots, type MenuData } from "./shared.ts";

const DATA_FILE = "training.json";

export default defineStudioPlugin({
  name: "training",
  views: [
    {
      id: "training",
      title: "training",
      mount(el, ctx) {
        const doc = dataDocument<MenuData>(ctx, DATA_FILE, { fallback: { menus: {} } });
        const box = document.createElement("div");
        box.style.padding = "16px";
        const render = () => {
          const menus = Object.entries(doc.value.menus ?? {});
          box.textContent = menus.length === 0 ? `data/${DATA_FILE} にメニューがありません` : menus.map(([id, m]) => `${id}: ${menuSlots(m).length} コマ / 行動 ${m.actions.length} 種（分岐 ${buildOutcomes(doc.value, id).length} 通り）`).join(" | ");
        };
        doc.onChange(render);
        render();
        el.append(box);
        return { flush: () => doc.flush(), refresh: () => doc.reload() };
      },
    },
  ],
});
