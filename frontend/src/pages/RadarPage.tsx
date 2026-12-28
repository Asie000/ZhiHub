import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Download, Search, Users } from "lucide-react";
import { api } from "@/api/client";
import { EmptyState, PageHeading } from "@/components/AppShell";
import { useToast } from "@/components/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, selectClassName } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { formatNumber, zhihuProfileUrl } from "@/lib/utils";

export function RadarPage() {
  const [search, setSearch] = useState("");
  const [excludeL1, setExcludeL1] = useState(true);
  const [sourceToken, setSourceToken] = useState("");
  const [minCoFollow, setMinCoFollow] = useState(0);
  const [minFollowers, setMinFollowers] = useState(0);
  const [sort, setSort] = useState<"co_follow" | "followers" | "name">(
    "co_follow"
  );
  const [page, setPage] = useState(1);
  const toast = useToast();
  const queryClient = useQueryClient();

  const sources = useQuery({
    queryKey: ["radar-sources"],
    queryFn: api.radarSources,
    refetchInterval: 15_000
  });

  const ranking = useQuery({
    queryKey: [
      "radar",
      search,
      excludeL1,
      sourceToken,
      minCoFollow,
      minFollowers,
      sort,
      page
    ],
    queryFn: () =>
      api.radar({
        search,
        exclude_l1: excludeL1,
        source_token: sourceToken,
        min_co_follow: sourceToken ? 0 : minCoFollow,
        min_followers: minFollowers,
        sort,
        page,
        page_size: 30
      })
  });

  const createTask = useMutation({
    mutationFn: ({ token, mode }: { token: string; mode: "FULL" | "INCREMENTAL" }) =>
      api.createTask(token, mode),
    onSuccess: (task) => {
      toast.push(
        `已加入${task.mode === "FULL" ? "全量" : "增量"}采集：@${task.url_token}`,
        "success"
      );
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
    },
    onError: (error: Error) => toast.push(error.message, "error")
  });

  const totalPages = Math.max(
    1,
    Math.ceil((ranking.data?.total || 0) / (ranking.data?.page_size || 30))
  );

  return (
    <div className="page-enter">
      <PageHeading
        title="答主雷达"
        description="选择关注主体查看该作者的关注列表，或按全部一级关注聚合共同关注排行。"
        actions={
          <div className="flex items-center gap-2 text-xs text-muted">
            <Users className="h-4 w-4 text-jade" />
            共 <strong className="font-number text-ink">{formatNumber(ranking.data?.total)}</strong>{" "}
            位候选
          </div>
        }
      />

      <section className="border-y border-line bg-white">
        <div className="grid gap-3 px-4 py-4 md:grid-cols-2 xl:grid-cols-4">
          <label>
            <span className="mb-1.5 block text-[11px] font-semibold text-muted">
              关注主体
            </span>
            <select
              className={selectClassName}
              value={sourceToken}
              onChange={(event) => {
                const value = event.target.value;
                setSourceToken(value);
                setSort(value ? "followers" : "co_follow");
                setPage(1);
              }}
            >
              <option value="">全部一级关注（聚合）</option>
              {(sources.data?.items || []).map((source) => (
                <option key={source.url_token} value={source.url_token}>
                  {source.name} (@{source.url_token}) · {source.following_count}
                </option>
              ))}
            </select>
          </label>
          <label className="relative">
            <span className="mb-1.5 block text-[11px] font-semibold text-muted">
              搜索答主
            </span>
            <Search className="absolute bottom-2.5 left-3 h-4 w-4 text-muted" />
            <Input
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(1);
              }}
              className="pl-9"
              placeholder="昵称、简介或 url_token"
              aria-label="搜索候选答主"
            />
          </label>
          <label>
            <span className="mb-1.5 block text-[11px] font-semibold text-muted">
              排序
            </span>
            <select
              className={selectClassName}
              value={sort}
              onChange={(event) => {
                setSort(event.target.value as typeof sort);
                setPage(1);
              }}
            >
              <option value="co_follow">共同关注数</option>
              <option value="followers">粉丝数</option>
              <option value="name">昵称</option>
            </select>
          </label>
          <div className="flex items-end pb-2">
            <label className="flex items-center gap-2.5 text-[13px]">
              <Switch
                checked={excludeL1}
                onCheckedChange={(checked) => {
                  setExcludeL1(checked);
                  setPage(1);
                }}
              />
              隐藏我的一级关注
            </label>
          </div>
          <label>
            <span className="mb-1.5 block text-[11px] font-semibold text-muted">
              最低共同关注
            </span>
            <Input
              type="number"
              min={0}
              value={sourceToken ? "" : minCoFollow}
              disabled={Boolean(sourceToken)}
              placeholder={sourceToken ? "指定主体时固定为 1" : "0"}
              onChange={(event) => {
                setMinCoFollow(Math.max(0, Number(event.target.value) || 0));
                setPage(1);
              }}
            />
          </label>
          <label>
            <span className="mb-1.5 block text-[11px] font-semibold text-muted">
              最低粉丝数
            </span>
            <Input
              type="number"
              min={0}
              value={minFollowers}
              onChange={(event) => {
                setMinFollowers(Math.max(0, Number(event.target.value) || 0));
                setPage(1);
              }}
            />
          </label>
          {sourceToken ? (
            <div className="flex items-end pb-2 text-xs text-muted md:col-span-2">
              当前只查看 @{sourceToken} 的关注列表
            </div>
          ) : null}
        </div>

        {ranking.isLoading ? (
          <div className="border-t border-line px-4 py-12 text-center text-sm text-muted">
            正在读取排行榜…
          </div>
        ) : ranking.isError ? (
          <div className="border-t border-line px-4 py-12 text-center text-sm text-vermilion">
            {(ranking.error as Error).message}
          </div>
        ) : ranking.data?.items.length ? (
          <div className="scrollbar-thin overflow-x-auto border-t border-line">
            <table className="w-full min-w-[840px] border-collapse text-left">
              <thead className="bg-[var(--surface-soft)] text-[11px] font-semibold text-muted">
                <tr>
                  <th className="w-14 px-2 py-2.5 text-center">名次</th>
                  <th className="px-3 py-2.5">答主</th>
                  <th className="w-28 px-3 py-2.5 text-right">共同关注</th>
                  <th className="w-28 px-3 py-2.5 text-right">粉丝数</th>
                  <th className="px-3 py-2.5">共同关注者</th>
                  <th className="w-[190px] px-4 py-2.5 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {ranking.data.items.map((row, index) => (
                  <tr
                    key={row.url_token}
                    className="border-t border-line align-middle hover:bg-[#f8faf7]"
                  >
                    <td className="px-2 py-3 text-center font-number text-sm text-muted">
                      {(page - 1) * 30 + index + 1}
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex items-center gap-3">
                        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-[5px] bg-jade-deep text-xs font-bold text-white">
                          {Array.from(row.name)[0] || "?"}
                        </span>
                        <div className="min-w-0">
                          <a
                            href={zhihuProfileUrl(row.url_token)}
                            target="_blank"
                            rel="noreferrer"
                            className="block truncate text-[13px] font-bold text-ink hover:text-jade-deep hover:underline"
                          >
                            {row.name}
                          </a>
                          <p className="mt-0.5 max-w-[430px] truncate text-xs text-muted">
                            {row.headline || `@${row.url_token}`}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-3 text-right">
                      <strong className="font-number text-xl text-vermilion">
                        {row.co_follow_count}
                      </strong>
                      <span className="ml-1 text-[11px] text-muted">人</span>
                    </td>
                    <td className="px-3 py-3 text-right font-number text-sm">
                      {formatNumber(row.follower_count)}
                    </td>
                    <td className="max-w-[260px] px-3 py-3">
                      <div className="flex flex-wrap gap-1">
                        {row.followed_by.slice(0, 3).map((follower) => (
                          <Badge key={follower.url_token}>{follower.name}</Badge>
                        ))}
                        {row.followed_by.length > 3 ? (
                          <Badge tone="green">+{row.followed_by.length - 3}</Badge>
                        ) : null}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-1.5">
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={createTask.isPending}
                          onClick={() =>
                            createTask.mutate({
                              token: row.url_token,
                              mode: "INCREMENTAL"
                            })
                          }
                        >
                          <Download className="h-3.5 w-3.5" />
                          增量
                        </Button>
                        <Button
                          size="sm"
                          disabled={createTask.isPending}
                          onClick={() =>
                            createTask.mutate({
                              token: row.url_token,
                              mode: "FULL"
                            })
                          }
                        >
                          全量
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            title="还没有可排行的候选答主"
            text="在扩展侧边栏完成一次二级关注扫描，结果会自动上报到本地后端。"
          />
        )}
      </section>

      <div className="mt-3 flex items-center justify-between text-xs text-muted">
        <span>
          第 {page} / {totalPages} 页
        </span>
        <div className="flex gap-1.5">
          <Button
            variant="secondary"
            size="icon"
            disabled={page <= 1}
            onClick={() => setPage((current) => current - 1)}
            aria-label="上一页"
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button
            variant="secondary"
            size="icon"
            disabled={page >= totalPages}
            onClick={() => setPage((current) => current + 1)}
            aria-label="下一页"
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}
