// 強い光や揺れを伴う演出は、再生ボタンを押したときだけ一度再生する。
const manual = new Set(["flash", "mask-flash", "glitch", "blink", "quake", "quake-decay", "chara-shake"]);
const motion = matchMedia("(prefers-reduced-motion: no-preference)");

const clips = document.querySelectorAll<HTMLVideoElement>('.doc-body video[src^="/video/howto/"]');
if (clips.length && "IntersectionObserver" in window) {
  const visible = new Set<HTMLVideoElement>();
  const paused = new WeakSet<HTMLVideoElement>();
  function update(video: HTMLVideoElement) {
    const name = video.getAttribute("src")!.slice("/video/howto/".length, -4);
    video.loop = motion.matches && !manual.has(name);
    if (!visible.has(video) || document.hidden) {
      video.pause();
    } else if (video.loop && !paused.has(video)) {
      // 省電力モード等で自動再生できない場合も標準の再生ボタンを使える。
      video.muted = true;
      void video.play().catch(() => {});
    }
  }

  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const video = entry.target as HTMLVideoElement;
      if (entry.intersectionRatio >= 0.4) visible.add(video);
      else visible.delete(video);
      update(video);
    }
  }, { threshold: 0.4 });

  for (const video of clips) {
    // 読者が一時停止した動画は、スクロールで戻っても勝手に再開しない。
    video.addEventListener("pause", () => {
      if (visible.has(video) && !document.hidden && motion.matches) paused.add(video);
    });
    video.addEventListener("play", () => paused.delete(video));
    observer.observe(video);
  }
  document.addEventListener("visibilitychange", () => visible.forEach(update));
  motion.addEventListener("change", () => {
    for (const video of visible) {
      if (!motion.matches) video.pause();
      update(video);
    }
  });
}
