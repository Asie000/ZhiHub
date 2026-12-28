import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CirclePause, CirclePlay, Plus, RotateCcw } from "lucide-react";
import { api } from "@/api/client";
import { EmptyState, PageHeading } from "@/components/AppShell";
import { useToast } from "@/components/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, selectClassName } from "@/components/ui/input";
import { cn, formatDate } from "@/lib/utils";
import type { CrawlTask } from "@/types";

const phases = ["ANSWERS", "ARTICLES", "PINS", "COMMENTS", "DONE"];
const phaseLabels: Record<string, string> = {
  ANSWERS: "回答",
  ARTICLES: "文章",
  PINS: "想法",
  COMMENTS: "热评",
  DONE: "完成"
};
const statusTone = {
  PENDING: "neutral",
  RUNNING: "green",
  PAUSED: "amber",
  DONE: "blue",
  FAILED: "red"
} as const;
const statusLabel = {
  PENDING: "等待中",
  RUNNING: "运行中",
  PAUSED: "已暂停",
  DONE: "已完成",
  FAILED: "失败"
};

export function TasksPage() {
  const [target, setTarget] = useState("");
  const [mode, setMode] = useState<"FULL" | "INCREMENTAL">("FULL");
  const toast = useToast();
  const queryClient = useQueryClient();

  const tasks = useQuery({
    queryKey: ["tasks"],
    queryFn: api.tasks,
    refetchInterval: 5000
  });
  const health = useQuery({
    queryKey: ["health"],
    queryFn: api.health,
    refetchInterval: 7000,
    retry: false
  });

  const createTask = useMutation({
    mutationFn: () => api.createTask(target, mode),
    onSuccess: (task) => {
      setTarget("");
      toast.push(`任务已建立：@${task.url_token}`, "success");
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
    },
    onError: (error: Error) => toast.push(error.message, "error")
  });

  const checkpoint = useMutation({
    mutationFn: ({ task, status }: { task: CrawlTask; status: CrawlTask["status"] }) =>
      api.checkpointTask(task.id, { status }),
    onSuccess: () => {
      toast.push("任务状态已更新", "success");
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
    },
    onError: (error: Error) => toast.push(error.message, "error")
  });

  return (
    <div className="page-enter">
      <PageHeading
        title="采集控制台"
        description="插件从队列领取任务，按回答、文章、想法、热评四阶段运行；每个完成页都会更新断点。"
        actions={
          <span className="flex items-center gap-2 rounded-[4px] border border-line bg-white px-2.5 py-1.5 text-xs">
            <span
              className={cn(
                "h-2 w-2 rounded-full",
                health.data?.status === "ok" ? "bg-jade" : "bg-vermilion"
              )}
            />
            {health.data?.status === "ok" ? "后端服务在线" : "等待后端启动"}
          </span>
        }
      />

      <section className="border-y border-line bg-white px-4 py-4 sm:px-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
          <label className="min-w-0 flex-1">
            <span className="mb-1.5 block text-xs font-semibold text-muted">
              知乎主页链接或 url_token
            </span>
            <Input
              value={target}
              onChange={(event) => setTarget(event.target.value)}
              placeholder="例如 https://www.zhihu.com/people/xxxx"
            />
          </label>
          <label className="w-full lg:w-44">
            <span className="mb-1.5 block text-xs font-semibold text-muted">
              采集模式
            </span>
            <select
              className={selectClassName}
              value={mode}
              onChange={(event) =>
                setMode(event.target.value as "FULL" | "INCREMENTAL")
              }
            >
              <option value="FULL">FULL · 全量</option>
              <option value="INCREMENTAL">INCREMENTAL · 增量</option>
            </select>
          </label>
          <Button
            disabled={!target.trim() || createTask.isPending}
            onClick={() => createTask.mutate()}
          >
            <Plus className="h-4 w-4" />
            加入采集队列
          </Button>
        </div>
      </section>

      <section className="mt-4 border-y border-line bg-white">
        {tasks.isLoading ? (
          <div className="px-4 py-14 text-center text-sm text-muted">正在读取任务…</div>
        ) : tasks.data?.length ? (
          <div className="scrollbar-thin overflow-x-auto">
            <table className="w-full min-w-[850px] border-collapse text-left">
              <thead className="bg-[var(--surface-soft)] text-[11px] font-semibold text-muted">
                <tr>
                  <th className="px-4 py-3">答主 / 模式</th>
                  <th className="px-3 py-3">状态</th>
                  <th className="px-3 py-3">断点阶段</th>
                  <th className="px-3 py-3 text-right">已入库</th>
                  <th className="px-3 py-3">更新时间</th>
                  <th className="px-4 py-3 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {tasks.data.map((task) => (
                  <tr key={task.id} className="border-t border-line hover:bg-[#f8faf7]">
                    <td className="px-4 py-3">
                      <strong className="block text-[13px]">{task.author_name}</strong>
                      <span className="text-[11px] text-muted">
                        @{task.url_token} · {task.mode}
                      </span>
                    </td>
                    <td className="px-3 py-3">
                      <Badge tone={statusTone[task.status]}>
                        {statusLabel[task.status]}
                      </Badge>
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex items-center gap-1">
                        {phases.map((phase, index) => {
                          const current = phases.indexOf(task.phase);
                          const passed = index < current || task.phase === "DONE";
                          return (
                            <span
                              key={phase}
                              title={phaseLabels[phase]}
                              className={cn(
                                "h-2 w-7 rounded-full",
                                passed
                                  ? "bg-jade"
                                  : index === current
                                    ? "bg-vermilion"
                                    : "bg-[#d9e2dc]"
                              )}
                            />
                          );
                        })}
                        <span className="ml-2 text-[11px] text-muted">
                          {phaseLabels[task.phase]}
                        </span>
                      </div>
                    </td>
                    <td className="px-3 py-3 text-right font-number">
                      {task.fetched_count}
                    </td>
                    <td className="px-3 py-3 text-xs text-muted">
                      {formatDate(task.updated_at)}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-1.5">
                        {task.status === "PAUSED" ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() =>
                              checkpoint.mutate({ task, status: "PENDING" })
                            }
                          >
                            <CirclePlay className="h-3.5 w-3.5" />
                            继续
                          </Button>
                        ) : task.status === "RUNNING" || task.status === "PENDING" ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() =>
                              checkpoint.mutate({ task, status: "PAUSED" })
                            }
                          >
                            <CirclePause className="h-3.5 w-3.5" />
                            暂停
                          </Button>
                        ) : null}
                        {task.status === "FAILED" && (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() =>
                              checkpoint.mutate({ task, status: "PENDING" })
                            }
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            重试
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            title="采集队列为空"
            text="从答主雷达一键加入，或在上方粘贴任意知乎主页链接创建任务。"
          />
        )}
      </section>
    </div>
  );
}
