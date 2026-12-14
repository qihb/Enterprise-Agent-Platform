import { CLARIFY } from "./names";
import type { Capability } from "./types";

// 交给模型的能力目录文本；澄清是兜底，不进候选，避免被模型当成答案。
export function capabilityCatalog(capabilities: readonly Capability[]): string {
  return capabilities
    .filter((capability) => capability.name !== CLARIFY)
    .map((capability) => {
      const examples = capability.examples.length ? `；例如「${capability.examples.join("」「")}」` : "";
      return `- ${capability.name}：${capability.description}${examples}`;
    })
    .join("\n");
}
