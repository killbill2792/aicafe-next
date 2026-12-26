import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_BUILD } from "next/constants";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

/** Square's open-source MCP server runs as a child process of the Square Sandbox route, so file tracing cannot see it.
 * Ship the package and everything it depends on, resolved the way Node resolves them. */
function packageClosure(name: string, from = ".", found = new Set<string>()): string[] {
  let directory = path.resolve(from);
  for (;;) {
    const candidate = path.join(directory, "node_modules", name);
    if (existsSync(path.join(candidate, "package.json"))) {
      const relative = "./" + path.relative(process.cwd(), candidate).split(path.sep).join("/");
      if (found.has(relative)) return [...found];
      found.add(relative);
      const manifest = JSON.parse(readFileSync(path.join(candidate, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
      for (const dependency of Object.keys(manifest.dependencies ?? {})) packageClosure(dependency, candidate, found);
      return [...found];
    }
    const parent = path.dirname(directory);
    if (parent === directory) return [...found];
    directory = parent;
  }
}

const config: NextConfig = {
  agentRules: false,
  devIndicators: false,
  // Versioned café professional guidance and references read at runtime.
  outputFileTracingIncludes: { "/**": ["./skills/workforce/**/*", "./src/integration/desktop/*", "./node_modules/screen-relay/dist/viewer/*"],
    "/api/square-sandbox-mcp": packageClosure("square-mcp-server").map(directory => directory + "/**/*") },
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
