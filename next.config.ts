import type { NextConfig } from "next";

// Pin the workspace root to this project: the parent folder contains another lockfile,
// which makes Next guess the wrong root and warn on every build.
const root = process.cwd();

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    root,
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
