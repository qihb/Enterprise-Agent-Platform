import { describe, expect, it } from "vitest";
import { CREDENTIAL_MAX } from "./credentials";
import {
  FIELD_VALUE_MAX,
  allowedArguments,
  missingRequiredParameters,
  normalizeCredential,
  normalizeEndpoint,
  normalizeOperation,
  normalizeOperations,
  normalizeServiceName,
  trimFields,
} from "./contract";

// 契约校验与字段裁剪是纯函数：非法一律拒绝，合法一律归一化，落库内容与迁移 CHECK 自洽。

const codeOf = (run: () => unknown): string | undefined => {
  try { run(); } catch (error) { return (error as { code?: string }).code; }
  return undefined;
};

const operation = (over: Partial<Parameters<typeof normalizeOperation>[0]> = {}) => ({
  operationName: "expense_claim_get",
  allowedParameters: ["claimNo"],
  requiredParameters: ["claimNo"],
  displayFields: ["claimNo", "amount"],
  ...over,
});

describe("业务服务名归一化", () => {
  it("去空白、保留合法名称", () => {
    expect(normalizeServiceName("  模拟 OA 报销服务  ")).toBe("模拟 OA 报销服务");
  });

  it("空串、超长、控制字符与非字符串一律拒绝", () => {
    expect(codeOf(() => normalizeServiceName("   "))).toBe("invalid_request");
    expect(codeOf(() => normalizeServiceName("x".repeat(121)))).toBe("invalid_request");
    expect(codeOf(() => normalizeServiceName("含\u0001控制符"))).toBe("invalid_request");
    expect(codeOf(() => normalizeServiceName(123))).toBe("invalid_request");
  });
});

describe("远端地址归一化", () => {
  it("允许 http/https", () => {
    expect(normalizeEndpoint("http://127.0.0.1:3000/api/mock-oa")).toBe("http://127.0.0.1:3000/api/mock-oa");
    expect(normalizeEndpoint("https://oa.example.com/mcp")).toBe("https://oa.example.com/mcp");
  });

  it("拒绝非 http(s)、含空白、过短与地址不可解析", () => {
    expect(codeOf(() => normalizeEndpoint("ftp://oa.example.com/mcp"))).toBe("invalid_request");
    expect(codeOf(() => normalizeEndpoint("http://oa.example.com/a b"))).toBe("invalid_request");
    expect(codeOf(() => normalizeEndpoint("http://"))).toBe("invalid_request");
    expect(codeOf(() => normalizeEndpoint("not a url"))).toBe("invalid_request");
  });

  it("始终拒绝云元数据地址", () => {
    expect(codeOf(() => normalizeEndpoint("http://169.254.169.254/latest/meta-data"))).toBe("invalid_request");
    expect(codeOf(() => normalizeEndpoint("http://metadata.google.internal/computeMetadata"))).toBe("invalid_request");
  });
});

describe("访问凭证归一化", () => {
  it("none 表示无凭证 / 清除，返回 null", () => {
    expect(normalizeCredential({ scheme: "none" })).toBeNull();
  });

  it("bearer 返回去空白后的令牌", () => {
    expect(normalizeCredential({ scheme: "bearer", token: "  afxp-token-1234  " }))
      .toEqual({ token: "afxp-token-1234" });
  });

  it("空令牌、超长令牌与控制字符一律拒绝", () => {
    expect(codeOf(() => normalizeCredential({ scheme: "bearer", token: "   " }))).toBe("invalid_request");
    expect(codeOf(() => normalizeCredential({ scheme: "bearer", token: "t".repeat(CREDENTIAL_MAX + 1) })))
      .toBe("invalid_request");
    expect(codeOf(() => normalizeCredential({ scheme: "bearer", token: "bad\ninject" }))).toBe("invalid_request");
  });

  it("未知方案、非字符串令牌与非法形状一律拒绝", () => {
    expect(codeOf(() => normalizeCredential({ scheme: "basic", token: "x" }))).toBe("invalid_request");
    expect(codeOf(() => normalizeCredential({ scheme: "bearer", token: 123 }))).toBe("invalid_request");
    expect(codeOf(() => normalizeCredential({ scheme: "bearer" }))).toBe("invalid_request");
    expect(codeOf(() => normalizeCredential(null))).toBe("invalid_request");
    expect(codeOf(() => normalizeCredential([]))).toBe("invalid_request");
    expect(codeOf(() => normalizeCredential("bearer"))).toBe("invalid_request");
  });
});

describe("单条操作契约归一化", () => {
  it("补齐缺省值并透传白名单", () => {
    expect(normalizeOperation(operation())).toEqual({
      operationName: "expense_claim_get",
      description: "",
      allowedParameters: ["claimNo"],
      requiredParameters: ["claimNo"],
      displayFields: ["claimNo", "amount"],
      externalAllowed: false,
      timeoutMs: 5000,
    });
  });

  it("操作名需满足 OpenAI 命名规则", () => {
    expect(codeOf(() => normalizeOperation(operation({ operationName: "含空格 名" })))).toBe("invalid_request");
    expect(codeOf(() => normalizeOperation(operation({ operationName: "" })))).toBe("invalid_request");
    expect(normalizeOperation(operation({ operationName: "a-b_c1" })).operationName).toBe("a-b_c1");
  });

  it("必填参数必须是参数白名单的子集", () => {
    expect(codeOf(() => normalizeOperation(operation({ requiredParameters: ["other"] })))).toBe("invalid_request");
    expect(normalizeOperation(operation({ allowedParameters: ["claimNo", "kind"], requiredParameters: ["claimNo"] }))
      .requiredParameters).toEqual(["claimNo"]);
  });

  it("超时与字段列表越界一律拒绝", () => {
    expect(codeOf(() => normalizeOperation(operation({ timeoutMs: 100 })))).toBe("invalid_request");
    expect(codeOf(() => normalizeOperation(operation({ timeoutMs: 40000 })))).toBe("invalid_request");
    expect(codeOf(() => normalizeOperation(operation({ displayFields: Array.from({ length: 41 }, (_, i) => `f${i}`) }))))
      .toBe("invalid_request");
  });

  it("externalAllowed 取真值，非布尔拒绝", () => {
    expect(normalizeOperation(operation({ externalAllowed: true })).externalAllowed).toBe(true);
    expect(codeOf(() => normalizeOperation(operation({ externalAllowed: "yes" as unknown as boolean }))))
      .toBe("invalid_request");
  });
});

describe("操作列表归一化", () => {
  it("操作名不可重复", () => {
    expect(codeOf(() => normalizeOperations([operation(), operation()]))).toBe("invalid_request");
  });

  it("非数组即拒绝", () => {
    expect(codeOf(() => normalizeOperations("x"))).toBe("invalid_request");
  });
});

describe("必填参数缺失判断", () => {
  const spec = { requiredParameters: ["claimNo", "kind"] };

  it("缺省、null 与空串都算缺失", () => {
    expect(missingRequiredParameters(spec, {})).toEqual(["claimNo", "kind"]);
    expect(missingRequiredParameters(spec, { claimNo: null, kind: "   " })).toEqual(["claimNo", "kind"]);
  });

  it("已填写则不算缺失", () => {
    expect(missingRequiredParameters(spec, { claimNo: "BX-1", kind: "差旅" })).toEqual([]);
  });
});

describe("参数白名单透传", () => {
  it("只透传白名单内的入参，丢弃模型自造字段", () => {
    const args = allowedArguments({ allowedParameters: ["claimNo"] }, { claimNo: "BX-1", evil: "drop" });
    expect(args).toEqual({ claimNo: "BX-1" });
  });

  it("白名单内缺省参数不出现", () => {
    expect(allowedArguments({ allowedParameters: ["claimNo", "kind"] }, { claimNo: "BX-1" })).toEqual({ claimNo: "BX-1" });
  });
});

describe("可展示字段裁剪", () => {
  it("只保留契约列出的字段，顺序按契约", () => {
    const fields = trimFields({ claimNo: "BX-1", amount: 100, secret: "不该出现" }, ["claimNo", "amount"]);
    expect(fields).toEqual({ claimNo: "BX-1", amount: 100 });
    expect(fields).not.toHaveProperty("secret");
  });

  it("非对象一律视为无字段", () => {
    expect(trimFields(null, ["a"])).toEqual({});
    expect(trimFields([{ a: 1 }], ["a"])).toEqual({});
  });

  it("超长字段值截断并加省略号，避免超长正文外发", () => {
    const long = "甲".repeat(FIELD_VALUE_MAX + 50);
    const fields = trimFields({ note: long }, ["note"]);
    expect((fields.note as string).length).toBe(FIELD_VALUE_MAX + 1);
    expect((fields.note as string).endsWith("…")).toBe(true);
  });
});
