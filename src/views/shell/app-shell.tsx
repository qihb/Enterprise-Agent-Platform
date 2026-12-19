"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronDown, Library, LogOut, Settings, ShieldCheck } from "lucide-react";
import { cn } from "@/lib/utils";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export type ShellNavKey = "documents" | "permissions" | "settings";

export type ShellUser = { name: string; meta: string };

const NAV_ITEMS: { key: ShellNavKey; href: string; label: string; icon: ReactNode }[] = [
  { key: "documents", href: "/", label: "资料库", icon: <Library /> },
  { key: "permissions", href: "/admin/permissions", label: "权限配置", icon: <ShieldCheck /> },
  { key: "settings", href: "/settings", label: "设置", icon: <Settings /> },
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
    <div className="grid min-h-dvh grid-cols-[var(--sidebar-w)_1fr] bg-background max-[960px]:grid-cols-1">
      <aside className="sticky top-0 flex h-dvh flex-col gap-2 border-r border-border bg-card px-3 py-4 max-[960px]:static max-[960px]:h-auto max-[960px]:flex-row max-[960px]:items-center max-[960px]:gap-3 max-[960px]:overflow-x-auto max-[960px]:border-r-0 max-[960px]:border-b max-[960px]:border-border">
        <Link className="flex items-center gap-3 px-3 pt-2 pb-5 max-[960px]:px-2 max-[960px]:py-1" href="/" aria-label="企业 Agent 平台首页">
          <span className="grid size-[34px] shrink-0 place-items-center rounded-md bg-primary font-mono text-xs font-bold tracking-[0.04em] text-primary-foreground" aria-hidden="true">EAP</span>
          <span className="flex flex-col leading-tight max-[960px]:hidden">
            <strong className="text-[13px]">Enterprise Agent</strong>
            <span className="text-[11px] text-ink-muted">企业资料空间</span>
          </span>
        </Link>
        <nav className="flex flex-col gap-0.5 max-[960px]:flex-row max-[960px]:gap-1" aria-label="主导航">
          {items.map((item) => (
            <Link
              key={item.key}
              href={item.href}
              className={cn(
                "flex items-center gap-3 rounded-md px-3 py-2 text-[13px] font-medium text-ink-muted transition-colors hover:bg-muted hover:text-ink max-[960px]:whitespace-nowrap",
                active === item.key && "bg-primary-soft font-semibold text-primary hover:bg-primary-soft hover:text-primary",
              )}
              aria-current={active === item.key ? "page" : undefined}
            >
              <span className="inline-flex text-current" aria-hidden="true">{item.icon}</span>
              {item.label}
            </Link>
          ))}
        </nav>
        <div className="mt-auto border-t border-border p-3 text-[11px] leading-relaxed text-subtle max-[960px]:hidden">
          <p>企业身份会话鉴权</p>
          <p>部门授权与合规外发控制</p>
        </div>
      </aside>

      <div className="flex min-w-0 flex-col">
        <header className="sticky top-0 z-30 flex min-h-[var(--topbar-h)] items-center justify-between gap-4 border-b border-border bg-card/85 px-8 backdrop-blur-md max-[960px]:px-4">
          <nav className="flex items-center gap-2 text-[13px] text-subtle" aria-label="面包屑">
            <span>企业 Agent 平台</span>
            <span className="text-line-strong" aria-hidden="true">/</span>
            <span className="font-semibold text-ink">{breadcrumb}</span>
          </nav>
          <div className="flex items-center gap-3">
            {topbarExtra}
            {user ? (
              <DropdownMenu>
                <DropdownMenuTrigger render={<button type="button" className="flex items-center gap-2 rounded-full border border-border bg-card py-1 pr-2 pl-1 transition-colors hover:border-line-strong" />}>
                  <Avatar size="sm" className="size-7">
                    <AvatarFallback className="bg-primary-soft text-xs font-semibold text-primary">{[...user.name][0] ?? "?"}</AvatarFallback>
                  </Avatar>
                  <span className="flex flex-col leading-tight max-[640px]:hidden">
                    <strong className="text-xs">{user.name}</strong>
                    <span className="text-[11px] text-ink-muted">{user.meta}</span>
                  </span>
                  <ChevronDown className="size-3.5 text-subtle" aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-[180px]">
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>
                      <span className="flex flex-col">
                        <strong className="text-[13px] text-ink">{user.name}</strong>
                        <span className="text-[11px] font-normal text-ink-muted">{user.meta}</span>
                      </span>
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem render={<Link href="/login" />}>账号管理</DropdownMenuItem>
                    {onLogout ? (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" onClick={onLogout}><LogOut />退出登录</DropdownMenuItem>
                      </>
                    ) : null}
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <Button size="sm" render={<Link href="/login" />}>登录</Button>
            )}
          </div>
        </header>
        <div className="flex-1 px-8 pt-6 pb-12 max-[960px]:px-4">
          <div className="mx-auto w-full max-w-[1440px]">{children}</div>
        </div>
      </div>
    </div>
  );
}
