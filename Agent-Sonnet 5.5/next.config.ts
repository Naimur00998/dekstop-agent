import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Standalone server bundled into the exe; it serves ONLY the app's own window (127.0.0.1).
  output: "standalone",
  poweredByHeader: false,
  reactStrictMode: true,
  // Never trace the build output, the native host, the scripts or any data/credential file into the bundle.
  // Next 16 route handlers need these runtime bundles; make sure the standalone trace always keeps them.
  outputFileTracingIncludes: {
    "/**": ["./node_modules/next/dist/compiled/next-server/**/*"],
  },
  outputFileTracingExcludes: {
    "*": ["dist/**", "agent/**", "scripts/**", "data/**", ".env*", "vendor/**", "*.md"],
  },
};

export default nextConfig;
