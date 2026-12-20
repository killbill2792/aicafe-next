// The bounded pause in the call is independent of model startup or failure.
export class MeetingTurn {
  private worker: Worker;
  private ready = false;
  private request = 0;
  private pending?: (complete?: boolean) => void;
  private running?: number;

  constructor() {
    this.worker = new Worker(new URL("./meeting-turn-worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = ({ data }) => {
      if ("ready" in data) this.ready = data.ready;
      if (data.id === undefined || data.id !== this.running) return;
      this.running = undefined;
      this.pending?.(data.complete);
    };
    this.worker.onerror = () => { this.ready = false; this.pending?.(); };
  }

  predict(audio: Float32Array): Promise<boolean | undefined> | undefined {
    if (!this.ready || this.running !== undefined) return;
    const id = this.running = ++this.request;
    return new Promise(resolve => {
      const timeout = window.setTimeout(() => this.pending?.(), 380);
      this.pending = complete => {
        window.clearTimeout(timeout);
        this.pending = undefined;
        resolve(complete);
      };
      const copy = audio.slice();
      try { this.worker.postMessage({ id, audio: copy }, [copy.buffer]); }
      catch { this.running = undefined; this.pending(); }
    });
  }

  close() {
    this.ready = false;
    this.pending?.();
    this.worker.terminate();
  }
}

// Silero emits 512-sample frames at 16 kHz. Smart Turn only sees the
// eight-second window retained in the browser, never another audio stream.
export function turnWindow(frames: Float32Array[]) {
  const audio = new Float32Array(frames.reduce((length, frame) => length + frame.length, 0));
  let offset = 0;
  for (const frame of frames) {
    audio.set(frame, offset);
    offset += frame.length;
  }
  return audio;
}
