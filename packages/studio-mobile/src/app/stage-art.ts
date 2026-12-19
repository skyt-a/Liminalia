import type { StoryLine } from "@liminalia/studio/project-look";

/** エントリ画面の背景ビジュアル・パーティクル演出・タイプライター表示（prefers-reduced-motion 有効時はアニメーションを停止）。 */
const calm = window.matchMedia("(prefers-reduced-motion: reduce)");

function layer(): HTMLElement {
  let media = document.getElementById("hero-media");
  if (!media) {
    media = document.createElement("div");
    media.id = "hero-media";
    media.setAttribute("aria-hidden", "true");
    const motes = document.createElement("canvas");
    motes.id = "motes";
    media.append(motes);
    document.body.prepend(media);
  }
  return media;
}

/** 背景画像を切り替える（前の画像は新しい画像のフェードイン完了後に破棄する）。src がない場合はタイトル由来の色相グラデーションを表示する。 */
export function showArt(src: string | null, hue: number): void {
  const motes = layer().querySelector("canvas")!;
  const id = src ?? `hue:${hue}`;
  if ((motes.previousElementSibling as HTMLElement | null)?.dataset.id === id) return;
  let art: HTMLElement;
  if (src) {
    const img = document.createElement("img");
    img.alt = "";
    img.src = src;
    art = img;
  } else {
    art = document.createElement("div");
    art.style.setProperty("--hue", String(hue));
  }
  art.className = src ? "hero-art" : "hero-art no-cover";
  art.dataset.id = id;
  motes.before(art);
  art.addEventListener("animationend", (e) => {
    if (e.animationName !== "art-in") return;
    let previous = art.previousElementSibling;
    while (previous) {
      const gone = previous;
      previous = previous.previousElementSibling;
      gone.remove();
    }
  });
}

let typing: ReturnType<typeof setInterval> | null = null;

/** テキスト枠に1文字ずつタイプライター表示する。レイアウトシフトを防ぐため、未表示部分を透明にした全文をあらかじめ配置しておく。 */
export function typeLine(box: HTMLElement, story: StoryLine): void {
  if (typing) clearInterval(typing);
  typing = null;
  const speaker = box.querySelector<HTMLElement>(".line-speaker")!;
  speaker.textContent = story.speaker ?? "";
  speaker.hidden = !story.speaker;
  const text = box.querySelector<HTMLElement>(".line-text")!;
  const shown = document.createElement("span");
  const rest = document.createElement("span");
  rest.className = "line-rest";
  text.replaceChildren(shown, rest);
  text.setAttribute("aria-label", story.text);
  const chars = [...story.text];
  if (calm.matches) {
    shown.textContent = story.text;
    box.classList.add("done");
    return;
  }
  let n = 0;
  rest.textContent = story.text;
  typing = setInterval(() => {
    n += 1;
    shown.textContent = chars.slice(0, n).join("");
    rest.textContent = chars.slice(n).join("");
    if (n >= chars.length) {
      if (typing) clearInterval(typing);
      typing = null;
      box.classList.add("done");
    }
  }, 34);
}

/** 背景に漂う光のパーティクルを描画する（タブが非表示の間は描画ループを停止）。 */
export function startMotes(): void {
  const canvas = layer().querySelector("canvas")!;
  if (calm.matches) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const motes = Array.from({ length: 24 }, () => ({ x: Math.random(), y: Math.random(), r: 0.6 + Math.random() * 1.6, speed: 0.00004 + Math.random() * 0.00012, sway: Math.random() * Math.PI * 2, light: 0.15 + Math.random() * 0.5 }));
  let last = performance.now();
  const frame = (now: number) => {
    requestAnimationFrame(frame);
    if (document.hidden) {
      last = now;
      return;
    }
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(h * scale)) {
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
    }
    const dt = Math.min(now - last, 100);
    last = now;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const isDark = document.documentElement.classList.contains("dark-theme");
    for (const m of motes) {
      m.y -= m.speed * dt;
      if (m.y < -0.02) {
        m.y = 1.02;
        m.x = Math.random();
      }
      const x = (m.x + Math.sin(now / 5000 + m.sway) * 0.012) * w;
      const twinkle = 0.65 + Math.sin(now / 1400 + m.sway * 3) * 0.35;
      ctx.beginPath();
      ctx.arc(x, m.y * h, m.r, 0, Math.PI * 2);
      ctx.fillStyle = isDark ? `rgba(226, 214, 255, ${m.light * twinkle})` : `rgba(108, 126, 238, ${m.light * twinkle * 0.85})`;
      ctx.shadowColor = isDark ? "rgba(180, 150, 255, 0.9)" : "rgba(156, 114, 190, 0.7)";
      ctx.shadowBlur = m.r * 5;
      ctx.fill();
    }
  };
  requestAnimationFrame(frame);
}
