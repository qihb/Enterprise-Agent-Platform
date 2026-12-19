import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronDownIcon, LibraryIcon, SettingsIcon, ShieldIcon, UserIcon } from "../ui/icons";

export type ShellNavKey = "documents" | "permissions" | "account" | "settings";

export type ShellUser = { name: string; meta: string };

const NAV_ITEMS: { key: ShellNavKey; href: string; label: string; icon: ReactNode }[] = [
  { key: "documents", href: "/", label: "资料库", icon: <LibraryIcon /> },
  { key: "permissions", href: "/admin/permissions", label: "权限配置", icon: <ShieldIcon /> },
  { key: "account", href: "/login", label: "账号", icon: <UserIcon /> },
  { key: "settings", href: "/settings", label: "设置", icon: <SettingsIcon /> },
];

// 统一应用外壳：左侧导航 + 顶栏（面包屑 / 当前用户 / 账号菜单）+ 内容区。
// 页面内容仍由各视图提供并保留 <main> 语义。
export function AppShell({ active, breadcrumb, user, showPermissions = true, topbarExtra, onLogout, children }: {
  active: ShellNavKey;
  breadcrumb: string;
  user: ShellUser | null;
  showPermissions?: boolean;
  topbarExtra?: ReactNode;
  onLogout?: () => void;
  children: ReactNode;
}) {
  const items = NAV_ITEMS.filter((item) => item.key !== "permissions" || showPermissions);
  return (
    <div className="app-shell">
      <aside className="app-sidebar">
        <Link className="app-brand" href="/" aria-label="企业 Agent 平台首页">
          <span className="app-brand-mark" aria-hidden="true">EAP</span>
          <span className="app-brand-text">
            <strong>Enterprise Agent</strong>
            <span>企业资料空间</span>
          </span>
        </Link>
        <nav className="app-nav" aria-label="主导航">
          {items.map((item) => (
            <Link
              key={item.key}
              href={item.href}
              className={`app-nav-item${active === item.key ? " is-active" : ""}`}
              aria-current={active === item.key ? "page" : undefined}
            >
              <span className="app-nav-icon" aria-hidden="true">{item.icon}</span>
              {item.label}
            </Link>
          ))}
        </nav>
        <div className="app-sidebar-foot">
          <p>企业身份会话鉴权</p>
          <p>部门授权与合规外发控制</p>
        </div>
      </aside>

      <div className="app-main">
        <header className="app-topbar">
          <nav className="app-breadcrumb" aria-label="面包屑">
            <span>企业 Agent 平台</span>
            <span className="app-breadcrumb-sep" aria-hidden="true">/</span>
            <span className="app-breadcrumb-current">{breadcrumb}</span>
          </nav>
          <div className="app-topbar-right">
            {topbarExtra}
            {user ? (
              <details className="app-user-menu">
                <summary className="app-user">
                  <span className="app-avatar" aria-hidden="true">{[...user.name][0] ?? "?"}</span>
                  <span className="app-user-info">
                    <strong>{user.name}</strong>
                    <span>{user.meta}</span>
                  </span>
                  <span className="app-user-caret" aria-hidden="true"><ChevronDownIcon width={14} height={14} /></span>
                </summary>
                <div className="app-user-dropdown">
                  <div className="app-user-name-row">
                    <strong>{user.name}</strong>
                    <span>{user.meta}</span>
                  </div>
                  <Link href="/login">账号管理</Link>
                  {onLogout ? <button type="button" onClick={onLogout}>退出登录</button> : null}
                </div>
              </details>
            ) : (
              <Link className="btn btn--primary btn--sm" href="/login">登录</Link>
            )}
          </div>
        </header>
        <div className="app-content">{children}</div>
      </div>
    </div>
  );
}
