// The input AudioContext resamples to the .wave PCM rate. Batch 40 ms per frame.
class MeetingMic extends AudioWorkletProcessor {
  buffer = new Int16Array(960);
  offset = 0;
  process(inputs) {
    const channel = inputs[0][0];
    if (channel) for (const sample of channel) {
      this.buffer[this.offset++] = Math.max(-32768, Math.min(32767, Math.round(sample * 32768)));
      if (this.offset === this.buffer.length) {
        this.port.postMessage(this.buffer.buffer, [this.buffer.buffer]);
        this.offset = 0;
        this.buffer = new Int16Array(960);
      }
    }
    return true;
  }
}
registerProcessor("meeting-mic", MeetingMic);
