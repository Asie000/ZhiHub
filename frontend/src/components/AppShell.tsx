import { useQuery } from "@tanstack/react-query";
import {
  Database,
  FileSearch,
  LibraryBig,
  Radar,
  Settings2,
  Sparkles
} from "lucide-react";
import { NavLink, Outlet } from "react-router-dom";
import { api } from "@/api/client";
import { cn } from "@/lib/utils";

const nav = [
  { to: "/", label: "答主雷达", icon: Radar, end: true },
  { to: "/tasks", label: "采集控制台", icon: Database },
  { to: "/library", label: "内容库", icon: LibraryBig },
  { to: "/settings", label: "AI 与导出", icon: Sparkles }
];

export function AppShell() {
  const health = useQuery({
    queryKey: ["health"],
    queryFn: api.health,
    refetchInterval: 10_000,
    retry: false
  });
  const online = health.data?.status === "ok";

  return (
    <div className="min-h-screen bg-canvas text-ink lg:grid lg:grid-cols-[236px_minmax(0,1fr)]">
      <aside className="border-b border-line bg-[#182721] text-[#edf5f1] lg:sticky lg:top-0 lg:flex lg:h-screen lg:flex-col lg:border-b-0 lg:border-r lg:border-[#263a33]">
        <div className="flex items-center gap-3 px-4 py-4 lg:px-5 lg:py-5">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-[6px] bg-[#d8ede4] text-jade-deep">
            <LibraryBig className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <strong className="block font-display text-[19px] font-bold tracking-[0]">
              ZhiVault
            </strong>
            <span className="mt-0.5 block text-[11px] text-[#a8beb5]">
              本地知乎知识库
            </span>
          </div>
        </div>

        <nav
          className="scrollbar-thin flex gap-1 overflow-x-auto border-t border-[#2a4038] px-3 py-2 lg:flex-col lg:overflow-visible lg:border-t-0 lg:px-3 lg:py-3"
          aria-label="主导航"
        >
          {nav.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  cn(
                    "flex min-h-10 shrink-0 items-center gap-2.5 rounded-[5px] px-3 py-2 text-[13px] font-medium transition-colors",
                    isActive
                      ? "bg-[#d7ebe3] text-[#123d34]"
                      : "text-[#c5d6cf] hover:bg-[#243a32] hover:text-white"
                  )
                }
              >
                <Icon className="h-4 w-4" />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </nav>

        <div className="mt-auto hidden px-5 py-5 lg:block">
          <div className="border-t border-[#2a4038] pt-4 text-[11px] text-[#a8beb5]">
            <div className="flex items-center gap-2">
              <span
                className={cn(
                  "h-2 w-2 rounded-full",
                  online ? "bg-[#71c6a5]" : "bg-[#d46d4f]"
                )}
              />
              {online ? "本地服务已连接" : "本地服务未启动"}
            </div>
            <p className="mt-2 leading-relaxed">
              数据保存在本机 SQLite，AI Key 不会进入插件或导出文件。
            </p>
          </div>
        </div>
      </aside>

      <main className="min-w-0">
        <header className="flex min-h-12 items-center justify-between border-b border-line bg-white/70 px-4 text-xs text-muted backdrop-blur lg:px-7">
          <div className="flex items-center gap-2">
            <FileSearch className="h-4 w-4" />
            <span>采集、阅读与 AI 提纯都在本机完成</span>
          </div>
          <span className="hidden sm:inline">127.0.0.1:8765</span>
        </header>
        <div className="px-4 py-5 sm:px-6 lg:px-7 lg:py-7">
          <Outlet />
        </div>
      </main>
    </div>
  );
}

export function PageHeading({
  title,
  description,
  actions
}: {
  title: string;
  description: string;
  actions?: React.ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-col justify-between gap-4 border-b border-line pb-5 sm:flex-row sm:items-end">
      <div>
        <h1 className="font-display text-[28px] font-bold leading-tight text-ink">
          {title}
        </h1>
        <p className="mt-1.5 max-w-[68ch] text-[13px] text-muted">{description}</p>
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}

export function EmptyState({
  title,
  text
}: {
  title: string;
  text: string;
}) {
  return (
    <div className="border-t border-line py-14 text-center">
      <div className="mx-auto mb-3 grid h-10 w-10 place-items-center rounded-[6px] bg-jade-soft text-jade">
        <Settings2 className="h-5 w-5" />
      </div>
      <h3 className="text-sm font-bold">{title}</h3>
      <p className="mx-auto mt-1.5 max-w-[44ch] text-xs leading-relaxed text-muted">
        {text}
      </p>
    </div>
  );
}
