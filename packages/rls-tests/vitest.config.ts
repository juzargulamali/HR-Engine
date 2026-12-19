import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Only the lv_cron_automation test imports application code (the two cron routes and their planners): their "@/" imports and the "server-only" guard resolve here.
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "../../apps/web/src"),
      "server-only": path.resolve(import.meta.dirname, "src/serverOnlyStub.ts"),
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // One shared database per test file, mutated only inside rolled-back
    // transactions — safe, but not written to defend against concurrent
    // file-level access, so keep RLS test files running one at a time.
    fileParallelism: false,
  },
});
