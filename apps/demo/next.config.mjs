import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  // The workspace packages ship TypeScript source (exports point at src/index.ts).
  transpilePackages: ["agent", "sleeper", "tools"],
  // Trace from the repo root so the bundled fixture league (read with fs at runtime) ships with the route.
  outputFileTracingRoot: repoRoot,
  outputFileTracingIncludes: { "/api/ask": ["../../fixtures/nba-2026/**"] },
  // Webpack, not Turbopack: the workspace packages use NodeNext-style "./x.js" specifiers for .ts files,
  // which Turbopack can't map. extensionAlias does.
  webpack(config) {
    config.resolve.extensionAlias = { ".js": [".ts", ".tsx", ".js"] };
    return config;
  },
  poweredByHeader: false,
  devIndicators: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};

export default nextConfig;
