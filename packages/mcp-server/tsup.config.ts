import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  target: "node24",
  platform: "node",
  clean: true,
  banner: { js: "#!/usr/bin/env node" },
  // Workspace packages ship raw TS, so they must be bundled. The MCP SDK and zod stay external (normal deps).
  noExternal: ["tools", "sleeper"],
});
