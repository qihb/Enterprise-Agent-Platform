import { DocumentError } from "../documents/errors";
import type { Capability } from "./types";

// 能力注册表：按名字登记能力，供路由选择；重名直接视为配置错误。
export class CapabilityRegistry {
  private readonly byName: Map<string, Capability>;

  constructor(capabilities: readonly Capability[]) {
    this.byName = new Map(capabilities.map((capability) => [capability.name, capability]));
    if (this.byName.size !== capabilities.length) throw new DocumentError("not_configured");
  }

  get(name: string): Capability {
    const capability = this.byName.get(name);
    if (!capability) throw new DocumentError("not_configured");
    return capability;
  }

  list(): Capability[] {
    return [...this.byName.values()];
  }
}
