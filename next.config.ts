import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_BUILD } from "next/constants";
import { copyFileSync, mkdirSync } from "node:fs";

const config: NextConfig = {
  agentRules: false,
  devIndicators: false,
  // Versioned café professional guidance and references read at runtime.
  outputFileTracingIncludes: { "/**": ["./skills/workforce/**/*", "./src/integration/desktop/*", "./node_modules/screen-relay/dist/viewer/*"] },
};

// The detector loads its worklet, model and WASM by URL. Ship only the
// pinned local assets and keep microphone processing off third-party CDNs.
export default function nextConfig(phase: string) {
  if (phase === PHASE_DEVELOPMENT_SERVER || phase === PHASE_PRODUCTION_BUILD) {
    const directory = "public/meeting-vad";
    mkdirSync(directory, { recursive: true });
    for (const file of ["silero_vad_v6.onnx", "vad.worklet.bundle.min.js"]) {
      copyFileSync("node_modules/@ricky0123/vad-web/dist/" + file, directory + "/" + file);
    }
    for (const file of ["ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"]) {
      copyFileSync("node_modules/onnxruntime-web/dist/" + file, directory + "/" + file);
    }
  }
  return config;
}
