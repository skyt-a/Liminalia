import { closeSync, openSync, writeSync } from "node:fs";
import type { Page } from "playwright-core";

/** エンジンの Web Audio グラフを OfflineAudioContext に差し替え、音声再生タイムラインをフレーム単位の仮想時刻に同期させる。 */
export function installOfflineAudio({ seconds, rate }: { seconds: number; rate: number }): void {
  const state = window as unknown as { AudioContext: typeof OfflineAudioContext; __liminaliaOffline: { time: number; audio?: OfflineAudioContext; buffer?: AudioBuffer } };
  const exportState: typeof state.__liminaliaOffline = { time: 0 };
  state.__liminaliaOffline = exportState;
  state.AudioContext = class extends OfflineAudioContext {
    constructor() {
      super(2, Math.ceil(seconds * rate), rate);
      exportState.audio = this;
    }
    override get currentTime(): number {
      return exportState.time / 1000;
    }
    override get state(): AudioContextState {
      return "running";
    }
    override resume(): Promise<void> { return Promise.resolve(); }
    override suspend(): Promise<void> { return Promise.resolve(); }
    override createBufferSource(): AudioBufferSourceNode {
      const source = super.createBufferSource();
      const start = source.start.bind(source);
      const stop = source.stop.bind(source);
      let ended: number | undefined;
      const at = (when: number) => Math.max(this.currentTime, when);
      const finish = (when: number) => {
        if (ended !== undefined) window.clearTimeout(ended);
        ended = window.setTimeout(() => source.dispatchEvent(new Event("ended")), Math.max(0, (when - this.currentTime) * 1000));
      };
      source.start = (when = 0, offset = 0, duration?: number) => {
        const startAt = at(when);
        if (duration === undefined) start(startAt, offset);
        else start(startAt, offset, duration);
        if (!source.loop && source.buffer) finish(startAt + Math.max(0, duration ?? (source.buffer.duration - offset)) / Math.max(0.01, source.playbackRate.value));
      };
      source.stop = (when = 0) => {
        stop(at(when));
        finish(at(when));
      };
      return source;
    }
  };
}

export async function writeOfflineAudio(page: Page, path: string, duration: number, rate: number): Promise<void> {
  const frames = Math.round(duration * rate);
  await page.evaluate(async () => {
    const state = (window as unknown as { __liminaliaOffline: { audio?: OfflineAudioContext; buffer?: AudioBuffer } }).__liminaliaOffline;
    if (!state.audio) throw new Error("オフラインの音声を初期化できませんでした");
    state.buffer = await state.audio.startRendering();
  });
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + frames * 4, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 4, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(frames * 4, 40);
  const fd = openSync(path, "wx");
  try {
    writeSync(fd, header);
    const batch = 8192;
    for (let offset = 0; offset < frames; offset += batch) {
      const count = Math.min(batch, frames - offset);
      const bytes = await page.evaluate(({ offset, count }) => {
        const buffer = (window as unknown as { __liminaliaOffline: { buffer: AudioBuffer } }).__liminaliaOffline.buffer;
        const left = buffer.getChannelData(0);
        const right = buffer.getChannelData(1);
        const arr = new Uint8Array(count * 4);
        const view = new DataView(arr.buffer);
        for (let i = 0; i < count; i++) {
          view.setInt16(i * 4, Math.round(Math.max(-1, Math.min(1, left[offset + i] ?? 0)) * 32767), true);
          view.setInt16(i * 4 + 2, Math.round(Math.max(-1, Math.min(1, right[offset + i] ?? 0)) * 32767), true);
        }
        return btoa(String.fromCharCode(...arr));
      }, { offset, count });
      writeSync(fd, Buffer.from(bytes, "base64"));
    }
  } finally {
    closeSync(fd);
  }
}
