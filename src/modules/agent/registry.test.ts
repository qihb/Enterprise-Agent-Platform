import { describe, expect, it } from "vitest";
import { CapabilityRegistry } from "./registry";
import type { Capability } from "./types";

const stub = (name: string): Capability => ({
  name, description: name, examples: [],
  run: async () => ({ level: "l0", found: false, answer: null, citations: [], reason: "found" }),
});

describe("能力注册表", () => {
  it("按名字取回已登记的能力，并可按注册顺序列出", () => {
    const registry = new CapabilityRegistry([stub("a"), stub("b")]);
    expect(registry.get("b").name).toBe("b");
    expect(registry.list().map((capability) => capability.name)).toEqual(["a", "b"]);
  });

  it("取用未登记的能力按配置错误处理", () => {
    expect(() => new CapabilityRegistry([stub("a")]).get("missing")).toThrow();
  });

  it("拒绝重名能力", () => {
    expect(() => new CapabilityRegistry([stub("a"), stub("a")])).toThrow();
  });
});
