import "./loading-screen.css";

/** Studio の読み込み画面および処理中インジケータに表示する装飾用の扉モチーフ要素を生成する（操作対象外の視覚要素）。 */
export function studioDoor(): HTMLElement {
  const mark = document.createElement("span");
  mark.className = "studio-door";
  mark.setAttribute("aria-hidden", "true");
  return mark;
}

export function studioLoading(message: string, state: "loading" | "waiting" | "failed" = "loading"): HTMLElement {
  const screen = document.createElement("section");
  screen.className = "studio-splash";
  screen.dataset.state = state;
  screen.setAttribute("role", state === "failed" ? "alert" : "status");
  screen.append(studioDoor());

  const brand = document.createElement("p");
  brand.className = "studio-splash-brand";
  brand.textContent = "Liminalia Studio";
  const stage = document.createElement("p");
  stage.className = "studio-splash-stage";
  stage.textContent = message;
  screen.append(brand, stage);
  return screen;
}
