import { studioDoor } from "../../../studio/src/client/loading-screen.ts";
import { english, tr } from "../lang.ts";
import "./export-progress.css";

const amount = new Intl.NumberFormat(english ? "en" : "ja", { maximumFractionDigits: 1 });

function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${amount.format(bytes / 1e9)} GB`;
  if (bytes >= 1e6) return `${amount.format(bytes / 1e6)} MB`;
  return `${amount.format(bytes / 1e3)} KB`;
}

/** エクスポート実行中のみ経過時間を計測し、ZIP ストリームから受け取った進捗データで UI 表示を更新する。 */
export class ExportProgress {
  readonly element = document.createElement("section");
  private readonly title: HTMLElement;
  private readonly detail: HTMLElement;
  private readonly meter: HTMLProgressElement;
  private readonly metrics: HTMLElement;
  private readonly file: HTMLElement;
  private readonly dismiss: HTMLButtonElement;
  private readonly start = Date.now();
  private readonly timer: ReturnType<typeof setInterval>;
  private total = 0;
  private bytes = 0;
  private lastChunk = 0;
  private lastPaint = 0;

  constructor() {
    const box = this.element;
    box.className = "export-progress";
    box.innerHTML = `
      <div class="export-progress-copy" role="status">
        <strong></strong><p></p><span class="export-progress-file" hidden></span>
      </div>
      <progress class="export-progress-meter" max="100"></progress>
      <span class="export-progress-metrics"></span>
      <button class="export-progress-close" type="button" hidden>×</button>
    `;
    this.title = box.querySelector("strong")!;
    this.detail = box.querySelector("p")!;
    this.meter = box.querySelector("progress")!;
    this.metrics = box.querySelector(".export-progress-metrics")!;
    this.file = box.querySelector(".export-progress-file")!;
    this.dismiss = box.querySelector("button")!;
    this.title.textContent = tr("ゲームを書き出しています", "Exporting the game");
    this.meter.setAttribute("aria-label", tr("書き出しの進捗（目安）", "Export progress (estimated)"));
    this.dismiss.setAttribute("aria-label", tr("書き出しの完了表示を閉じる", "Dismiss export status"));
    this.dismiss.onclick = () => this.remove();
    box.prepend(studioDoor());
    document.body.append(box);
    this.timer = setInterval(() => this.paint(), 1000);
    this.stage(tr("編集中の変更を保存しています…", "Saving your edits…"));
  }

  stage(detail: string): void {
    this.element.dataset.stage = "working";
    this.detail.textContent = detail;
    this.meter.removeAttribute("value");
    this.paint();
  }

  transfer(total: number, filename: string, direct: boolean): void {
    this.element.dataset.stage = "transfer";
    this.detail.textContent = direct
      ? tr("ZIP を作りながら保存しています…", "Building and saving the ZIP…")
      : tr("ダウンロード用の ZIP を作っています…", "Building the ZIP for download…");
    this.total = total;
    this.file.textContent = filename;
    this.file.hidden = false;
    this.lastChunk = Date.now();
    this.paint();
  }

  advance(bytes: number): void {
    this.bytes += bytes;
    this.lastChunk = Date.now();
    if (this.lastChunk - this.lastPaint >= 200) this.paint();
  }

  complete(direct: boolean): void {
    clearInterval(this.timer);
    this.element.dataset.stage = "complete";
    this.title.textContent = direct ? tr("書き出しが完了しました", "Export complete") : tr("ダウンロードを開始しました", "Download started");
    this.detail.hidden = true;
    this.meter.hidden = true;
    this.metrics.hidden = true;
    this.dismiss.hidden = false;
  }

  remove(): void {
    clearInterval(this.timer);
    this.element.remove();
  }

  private paint(): void {
    const now = Date.now();
    this.lastPaint = now;
    const elapsed = Math.floor((now - this.start) / 1000);
    const clock = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}`;
    const parts = [tr(`経過 ${clock}`, `Elapsed ${clock}`)];
    if (this.element.dataset.stage === "transfer") {
      if (Number.isFinite(this.total) && this.total > 0) {
        const percent = Math.min(99, Math.floor(100 * this.bytes / this.total));
        this.meter.value = percent;
        parts.unshift(tr(`約 ${percent}%`, `≈ ${percent}%`));
      }
      parts.push(tr(`${formatBytes(this.bytes)} 処理済み`, `${formatBytes(this.bytes)} processed`));
      const idle = Math.floor((now - this.lastChunk) / 1000);
      if (idle >= 10) parts.push(tr(`処理継続中（${idle} 秒）`, `Still working (${idle}s)`));
    }
    this.metrics.textContent = parts.join("　");
  }
}
