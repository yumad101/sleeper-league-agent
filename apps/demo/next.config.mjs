import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const dev = process.env.NODE_ENV !== "production";

/**
 * Content-Security-Policy. Next's App Router hydrates with inline <script> tags, so script-src needs
 * 'unsafe-inline' unless every page is rendered per request with a nonce (this page is static).
 * React's dev build also needs 'unsafe-eval', and dev HMR needs a websocket; neither is in production.
 * Inline styles come from React/Next, hence style-src 'unsafe-inline'.
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  `connect-src 'self'${dev ? " ws:" : ""}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** @type {import('next').NextConfig} */
const nextConfig = {
  // The workspace packages ship TypeScript source (exports point at src/index.ts).
  transpilePackages: ["agent", "sleeper", "tools"],
  // Trace from the repo root: the workspace packages live outside apps/demo.
  outputFileTracingRoot: repoRoot,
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
          { key: "Content-Security-Policy", value: csp },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};

export default nextConfig;
