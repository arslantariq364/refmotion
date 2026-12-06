import type { NextConfig } from "next";
import path from "node:path";

const config: NextConfig = {
  // This app lives in a subfolder of a larger repo; keep file tracing scoped to it.
  outputFileTracingRoot: path.join(__dirname),
  turbopack: { root: path.join(__dirname) },
};

export default config;
