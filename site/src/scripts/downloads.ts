const buttons = document.querySelector<HTMLElement>("[data-studio-version]");
if (buttons && !navigator.webdriver) {
  const base = `/_metrics/studio/${buttons.dataset.studioVersion}/${document.documentElement.lang}/`;
  function record(action: string) {
    // ファイルへの直リンクはそのまま使い、集計の応答を待たない。
    void fetch(base + action, {
      method: "POST", mode: "same-origin", credentials: "omit", referrerPolicy: "origin", keepalive: true,
    }).catch(() => { /* オフラインでもリンクの操作を妨げない */ });
  }

  let viewed = false;
  let clicked = false;
  function view() {
    if (viewed || document.visibilityState !== "visible") return;
    viewed = true;
    record("view");
    document.removeEventListener("visibilitychange", view);
  }
  document.addEventListener("visibilitychange", view);
  view();
  for (const link of buttons.querySelectorAll<HTMLAnchorElement>("a[data-platform]")) {
    const track = (event: MouseEvent) => {
      if (!event.isTrusted || event.defaultPrevented || event.button !== (event.type === "click" ? 0 : 1)) return;
      record(link.dataset.platform + (clicked ? "/repeat" : ""));
      clicked = true;
    };
    link.addEventListener("click", track);
    link.addEventListener("auxclick", track);
  }
}
