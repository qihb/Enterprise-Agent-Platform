import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // Integration suites share a local-demo identity; avoid observing each other's synthetic rows.
    fileParallelism: false,
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
