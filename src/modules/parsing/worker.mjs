import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Node 24 transforms TS; resolve this project's extensionless relative imports only.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith(".ts") && specifier.startsWith(".") && !/\.[a-z]+$/.test(specifier)) {
      const candidate = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(candidate))) return nextResolve(candidate.href, context);
    }
    return nextResolve(specifier, context);
  },
});
try {
  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  const { worker } = await import("./worker-task.ts");
  await worker(process.argv.includes("--once"));
} catch {
  console.error("解析后台进程无法运行，请检查本机配置和新增迁移。");
  process.exitCode = 1;
}
