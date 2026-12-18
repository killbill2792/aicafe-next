import type { NextConfig } from "next";

const config: NextConfig = {
  agentRules: false,
  devIndicators: false,
  // Versioned café professional guidance and references read at runtime.
  outputFileTracingIncludes: { "/**": ["./skills/workforce/**/*", "./src/integration/desktop/*"] },
};

export default config;
