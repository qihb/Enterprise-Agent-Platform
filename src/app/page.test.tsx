import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// 门禁依赖请求上下文与数据库，这里直接放行，聚焦首页渲染内容。
vi.mock("../modules/auth/guard", () => ({ requireActor: async () => null }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

async function renderHome() {
  const page = await import("./page");
  return renderToStaticMarkup(await page.default());
}

describe("资料首页", () => {
  it("提供可渲染的首页入口", async () => {
    await expect(renderHome()).resolves.toContain("<main");
  });

  it("显示资料管理入口和首版真实范围", async () => {
    const html = await renderHome();
    expect(html).toContain("资料库");
    expect(html).toContain("上传 PDF");
  });

  it("未配置时明确说明不可保存，不假称已可问答", async () => {
    const html = await renderHome();
    expect(html).toContain("本地保存尚未配置");
    expect(html).toContain("解析需手动触发，解析完成后即可提问");
    expect(html).not.toMatch(/数据库连接成功|模型已就绪|全部服务正常/);
  });

  it("提供 PDF 文件选择，不加载外部资源", async () => {
    const html = await renderHome();
    expect(html).toContain('type="file"');
    expect(html).not.toMatch(/<img|<iframe/);
    expect(html).not.toMatch(/(?:src|href)="https?:\/\//);
  });

  it("提供资料列表与使用范围说明", async () => {
    const html = await renderHome();
    expect(html).toContain("资料列表");
    expect(html).toContain("单个文件不超过 100 MB");
  });
});
