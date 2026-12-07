import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Emit .next/standalone (server.js + traced node_modules) for the Docker image.
  output: "standalone",
  experimental: {
    // Security-focused upgrade nudges for coding agents. The Playwright dev
    // server disables them: the nudge exits `next dev` once to print the
    // advisory, which would kill the server in the middle of a test run.
    agentUpgrade:
      process.env.OFFSCRIPT_DISABLE_UPGRADE_NUDGE === "1" ? false : "security",
  },
  images: {
    // Post images live in Supabase Storage (any project URL) or /public/uploads.
    remotePatterns: [{ protocol: "https", hostname: "**" }],
  },
  turbopack: {
    // Explicit project root (a stray package-lock.json in a parent directory
    // would otherwise make Turbopack infer a much larger root).
    root: __dirname,
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
