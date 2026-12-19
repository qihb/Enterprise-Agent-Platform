import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // 与 tsconfig paths 的 "@/*" 对齐，保证测试能解析 shadcn 组件别名。
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    // Integration suites share a local-demo identity; avoid observing each other's synthetic rows.
    fileParallelism: false,
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
