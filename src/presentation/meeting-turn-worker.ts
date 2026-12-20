import { WhisperFeatureExtractor } from "@xenova/transformers";
import { env, InferenceSession, Tensor } from "onnxruntime-web/wasm";

// Pipecat Smart Turn v3.2 consumes Whisper log mel features for the trailing
// eight seconds of 16 kHz speech. The VAD already supplies 16 kHz samples.
const extractor = new WhisperFeatureExtractor({
  feature_size: 80, sampling_rate: 16000, n_fft: 400, hop_length: 160,
  n_samples: 128000, nb_max_frames: 800, chunk_length: 8,
});

env.wasm.numThreads = 1;
env.wasm.wasmPaths = new URL("/meeting-vad/", self.location.origin).href;
const session = InferenceSession.create(new URL("/meeting-turn/smart-turn-v3.2-cpu.onnx", self.location.origin).href,
  { executionProviders: ["wasm"] });
void session.then(() => self.postMessage({ ready: true }), () => self.postMessage({ ready: false }));

self.onmessage = async ({ data }: MessageEvent<{ id: number; audio: Float32Array }>) => {
  const { id, audio } = data;
  try {
    const padded = new Float32Array(128000);
    padded.set(audio.subarray(-padded.length), Math.max(0, padded.length - audio.length));
    const mean = padded.reduce((sum, v) => sum + v, 0) / padded.length;
    const variance = padded.reduce((sum, v) => sum + (v - mean) ** 2, 0) / padded.length;
    const scale = Math.sqrt(variance + 1e-7);
    for (let i = 0; i < padded.length; i++) padded[i] = (padded[i] - mean) / scale;
    const { input_features } = await extractor(padded);
    const onnx = await session;
    const result = await onnx.run({ input_features: new Tensor("float32", input_features.data as Float32Array, input_features.dims) });
    const probability = Number(result[onnx.outputNames[0]].data[0]);
    self.postMessage({ id, complete: Number.isFinite(probability) ? probability > 0.5 : undefined });
  } catch {
    self.postMessage({ id });
  }
};
