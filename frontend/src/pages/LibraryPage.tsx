import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  RotateCcw,
  Search,
  Trash2
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { api } from "@/api/client";
import { EmptyState, PageHeading } from "@/components/AppShell";
import { useToast } from "@/components/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, selectClassName } from "@/components/ui/input";
import { Sheet } from "@/components/ui/sheet";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { downloadBlob } from "@/lib/download";
import { cn, formatNumber } from "@/lib/utils";
import type { ContentFilters, ContentItem } from "@/types";

const typeLabels: Record<string, string> = {
  ANSWER: "回答",
  ARTICLE: "文章",
  PIN: "想法"
};

const statusLabels: Record<string, string> = {
  PENDING: "待处理",
  SKIPPED: "已跳过",
  DONE: "已提纯",
  FAILED: "失败"
};

function statusTone(status: string) {
  if (status === "DONE") return "green" as const;
  if (status === "FAILED") return "red" as const;
  if (status === "SKIPPED") return "amber" as const;
  return "neutral" as const;
}

export function LibraryPage() {
  const [filters, setFilters] = useState<ContentFilters>({
    author_token: "",
    type: "",
    ai_category: "",
    ai_status: "",
    min_score: 0,
    min_text_len: 0,
    min_voteups: 0,
    min_comments: 0,
    ai_keep: null,
    hide_paywalled: false,
    is_trashed: false,
    q: ""
  });
  const [keepFilter, setKeepFilter] = useState<"all" | "yes" | "no">("all");
  const [sort, setSort] = useState("score");
  const [page, setPage] = useState(1);
  const [openUid, setOpenUid] = useState<string | null>(null);
  const [selectedUids, setSelectedUids] = useState<string[]>([]);
  const toast = useToast();
  const queryClient = useQueryClient();

  const config = useQuery({ queryKey: ["ai-config"], queryFn: api.aiConfig });
  const stats = useQuery({
    queryKey: ["content-stats"],
    queryFn: api.contentStats,
    refetchInterval: 15_000
  });
  const authors = useQuery({
    queryKey: ["content-authors"],
    queryFn: api.contentAuthors,
    refetchInterval: 15_000
  });
  const categories = useQuery({
    queryKey: ["content-categories"],
    queryFn: api.contentCategories,
    refetchInterval: 15_000
  });
  const contents = useQuery({
    queryKey: ["contents", filters, keepFilter, sort, page],
    queryFn: () =>
      api.contents({
        ...filters,
        ai_keep:
          keepFilter === "all" ? null : keepFilter === "yes" ? true : false,
        sort,
        page,
        page_size: 30
      }),
    refetchInterval: 10_000
  });
  const detail = useQuery({
    queryKey: ["content", openUid],
    queryFn: () => api.content(openUid as string),
    enabled: Boolean(openUid)
  });

  const patch = useMutation({
    mutationFn: ({
      uid,
      patchData
    }: {
      uid: string;
      patchData: Partial<ContentItem>;
    }) => api.patchContent(uid, patchData),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["contents"] });
      void queryClient.invalidateQueries({ queryKey: ["content"] });
      void queryClient.invalidateQueries({ queryKey: ["content-stats"] });
      toast.push("内容设置已更新", "success");
    },
    onError: (error: Error) => toast.push(error.message, "error")
  });

  const batchPatch = useMutation({
    mutationFn: (patchData: { ai_keep?: boolean; is_trashed?: boolean }) =>
      api.batchPatchContents(selectedUids, patchData),
    onSuccess: (res) => {
      setSelectedUids([]);
      void queryClient.invalidateQueries({ queryKey: ["contents"] });
      void queryClient.invalidateQueries({ queryKey: ["content-stats"] });
      toast.push(`已批量更新 ${res.updated} 篇内容`, "success");
    },
    onError: (error: Error) => toast.push(error.message, "error")
  });

  const exportZip = useMutation({
    mutationFn: async () => {
      const blob = await api.exportZip({
        ...filters,
        ai_keep:
          keepFilter === "all" ? null : keepFilter === "yes" ? true : false,
        group_by: "category"
      });
      downloadBlob(
        blob,
        `zhivault-export-${new Date().toISOString().slice(0, 10)}.zip`
      );
    },
    onSuccess: () => toast.push("ZIP 已生成并开始下载", "success"),
    onError: (error: Error) => toast.push(error.message, "error")
  });

  const updateFilter = <K extends keyof ContentFilters>(
    key: K,
    value: ContentFilters[K]
  ) => {
    setFilters((current) => ({ ...current, [key]: value }));
    setPage(1);
  };

  const totalPages = useMemo(
    () => Math.max(1, Math.ceil((contents.data?.total || 0) / 30)),
    [contents.data?.total]
  );
  const categoryOptions = useMemo(() => {
    const counts = new Map(
      (categories.data?.items || []).map((item) => [
        item.name,
        item.content_count
      ])
    );
    const names = new Set([
      ...(config.data?.categories || []),
      ...(categories.data?.items || []).map((item) => item.name)
    ]);
    return Array.from(names).map((name) => ({
      name,
      count: counts.get(name) || 0
    }));
  }, [categories.data, config.data]);

  return (
    <div className="page-enter">
      <PageHeading
        title="内容库"
        description="检索已采集的回答、文章与想法；正文只在阅读时清洗，图片通过本地代理稳定加载。"
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs text-muted">
              当前筛选{" "}
              <strong className="font-number text-ink">
                {formatNumber(contents.data?.total)}
              </strong>{" "}
              篇
            </span>
            <Button
              size="sm"
              onClick={() => exportZip.mutate()}
              disabled={exportZip.isPending || !contents.data?.total}
            >
              <Archive className="h-3.5 w-3.5" />
              {exportZip.isPending ? "正在打包…" : "导出当前结果"}
            </Button>
          </div>
        }
      />

      {stats.data ? (
        <section className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="border border-line bg-white px-4 py-3">
            <span className="text-[11px] text-muted">有效内容</span>
            <div className="mt-1 font-number text-2xl font-bold text-ink">
              {formatNumber(stats.data.active)}
            </div>
          </div>
          <div className="border border-line bg-white px-4 py-3">
            <span className="text-[11px] text-muted">AI 推荐保留</span>
            <div className="mt-1 font-number text-2xl font-bold text-jade-deep">
              {formatNumber(stats.data.kept_count)}
            </div>
          </div>
          <div className="border border-line bg-white px-4 py-3">
            <span className="text-[11px] text-muted">平均 AI 评分</span>
            <div className="mt-1 font-number text-2xl font-bold text-ink">
              {stats.data.avg_score ?? "—"}
            </div>
          </div>
          <div className="border border-line bg-white px-4 py-3">
            <span className="text-[11px] text-muted">回收站</span>
            <div className="mt-1 font-number text-2xl font-bold text-muted">
              {formatNumber(stats.data.trashed)}
            </div>
          </div>
        </section>
      ) : null}

      <section className="border-y border-line bg-white px-4 py-4">
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-[minmax(220px,1.3fr)_170px_150px_1fr]">
          <label className="relative">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
            <Input
              value={filters.q}
              onChange={(event) => updateFilter("q", event.target.value)}
              className="pl-9"
              placeholder="搜索标题或 AI 摘要"
              aria-label="搜索标题或 AI 摘要"
            />
          </label>
          <select
            className={selectClassName}
            value={filters.author_token}
            onChange={(event) => updateFilter("author_token", event.target.value)}
            aria-label="选择作者"
          >
            <option value="">全部作者</option>
            {(authors.data?.items || []).map((author) => (
              <option key={author.url_token} value={author.url_token}>
                {author.name} (@{author.url_token}) · {author.content_count}
              </option>
            ))}
          </select>
          <select
            className={selectClassName}
            value={filters.type}
            onChange={(event) => updateFilter("type", event.target.value)}
          >
            <option value="">全部类型</option>
            <option value="ANSWER">回答</option>
            <option value="ARTICLE">文章</option>
            <option value="PIN">想法</option>
          </select>
          <select
            className={selectClassName}
            value={filters.ai_category || ""}
            onChange={(event) => updateFilter("ai_category", event.target.value)}
          >
            <option value="">全部分类</option>
            {categoryOptions.map((category) => (
              <option key={category.name} value={category.name}>
                {category.name}
                {category.count ? ` · ${category.count}` : ""}
              </option>
            ))}
          </select>
        </div>

        <div className="mt-4 grid gap-3 border-t border-line pt-4 md:grid-cols-3 xl:grid-cols-6">
          <label>
            <span className="mb-1.5 block text-[11px] font-semibold text-muted">
              AI 状态
            </span>
            <select
              className={selectClassName}
              value={filters.ai_status || ""}
              onChange={(event) => updateFilter("ai_status", event.target.value)}
            >
              <option value="">全部状态</option>
              <option value="DONE">已完成</option>
              <option value="PENDING">待处理</option>
              <option value="SKIPPED">已跳过</option>
              <option value="FAILED">失败</option>
            </select>
          </label>
          <label>
            <span className="mb-1.5 block text-[11px] font-semibold text-muted">
              AI 推荐
            </span>
            <select
              className={selectClassName}
              value={keepFilter}
              onChange={(event) => {
                setKeepFilter(event.target.value as "all" | "yes" | "no");
                setPage(1);
              }}
            >
              <option value="all">全部</option>
              <option value="yes">仅推荐保留</option>
              <option value="no">仅建议过滤</option>
            </select>
          </label>
          <label>
            <span className="mb-1.5 block text-[11px] font-semibold text-muted">
              排序
            </span>
            <select
              className={selectClassName}
              value={sort}
              onChange={(event) => {
                setSort(event.target.value);
                setPage(1);
              }}
            >
              <option value="score">AI 评分</option>
              <option value="latest">最近入库</option>
              <option value="votes">赞同数</option>
              <option value="comments">评论数</option>
              <option value="created">发布时间</option>
            </select>
          </label>
          <label>
            <span className="mb-1.5 block text-[11px] font-semibold text-muted">
              最低字数
            </span>
            <Input
              type="number"
              min={0}
              value={filters.min_text_len || 0}
              onChange={(event) =>
                updateFilter("min_text_len", Number(event.target.value) || 0)
              }
            />
          </label>
          <label>
            <span className="mb-1.5 block text-[11px] font-semibold text-muted">
              最低赞同
            </span>
            <Input
              type="number"
              min={0}
              value={filters.min_voteups || 0}
              onChange={(event) =>
                updateFilter("min_voteups", Number(event.target.value) || 0)
              }
            />
          </label>
          <label>
            <span className="mb-1.5 block text-[11px] font-semibold text-muted">
              最低评论
            </span>
            <Input
              type="number"
              min={0}
              value={filters.min_comments || 0}
              onChange={(event) =>
                updateFilter("min_comments", Number(event.target.value) || 0)
              }
            />
          </label>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-line pt-3">
          <label className="flex items-center gap-2 text-xs">
            最低评分
            <Slider
              className="w-28"
              min={0}
              max={10}
              step={1}
              value={[filters.min_score || 0]}
              onValueChange={([value]) => updateFilter("min_score", value)}
            />
            <span className="w-5 font-number font-bold">{filters.min_score || 0}</span>
          </label>
          <label className="flex items-center gap-2 text-xs">
            <Switch
              checked={filters.hide_paywalled}
              onCheckedChange={(checked) => updateFilter("hide_paywalled", checked)}
            />
            隐藏盐选/付费截断
          </label>
          <label className="flex items-center gap-2 text-xs">
            <Switch
              checked={filters.is_trashed}
              onCheckedChange={(checked) => updateFilter("is_trashed", checked)}
            />
            查看回收站
          </label>
        </div>
      </section>

      {selectedUids.length > 0 ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border border-line bg-[#f3f7f2] px-4 py-2.5 text-xs">
          <span>
            已选 <strong className="font-number">{selectedUids.length}</strong> 篇内容
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={batchPatch.isPending}
              onClick={() => batchPatch.mutate({ ai_keep: true })}
            >
              批量推荐保留
            </Button>
            {filters.is_trashed ? (
              <Button
                size="sm"
                variant="secondary"
                disabled={batchPatch.isPending}
                onClick={() => batchPatch.mutate({ is_trashed: false })}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                批量还原
              </Button>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                disabled={batchPatch.isPending}
                onClick={() => batchPatch.mutate({ is_trashed: true })}
              >
                <Trash2 className="h-3.5 w-3.5" />
                移入回收站
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setSelectedUids([])}
            >
              取消选择
            </Button>
          </div>
        </div>
      ) : null}

      <section className="mt-4 border-y border-line bg-white">
        {contents.isLoading ? (
          <div className="px-4 py-14 text-center text-sm text-muted">正在读取内容库…</div>
        ) : contents.data?.items.length ? (
          <div className="divide-y divide-line">
            {contents.data.items.map((item) => (
              <article
                key={item.uid}
                className="group grid cursor-pointer gap-3 px-4 py-4 transition-colors hover:bg-[#f8faf7] sm:grid-cols-[minmax(0,1fr)_auto]"
                onClick={() => setOpenUid(item.uid)}
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="checkbox"
                      aria-label={`选择 ${item.title || item.uid}`}
                      checked={selectedUids.includes(item.uid)}
                      onClick={(event) => event.stopPropagation()}
                      onChange={(event) => {
                        setSelectedUids((prev) =>
                          event.target.checked
                            ? Array.from(new Set([...prev, item.uid]))
                            : prev.filter((id) => id !== item.uid)
                        );
                      }}
                      className="h-3.5 w-3.5 accent-jade-deep"
                    />
                    <Badge tone="neutral">{typeLabels[item.type] || item.type}</Badge>
                    {item.ai_category ? (
                      <Badge tone="green">{item.ai_category}</Badge>
                    ) : (
                      <Badge tone={statusTone(item.ai_status)}>
                        {statusLabels[item.ai_status] || item.ai_status}
                      </Badge>
                    )}
                    {item.is_paywalled ? <Badge tone="amber">盐选截断</Badge> : null}
                    {item.is_trashed ? <Badge tone="red">回收站</Badge> : null}
                  </div>
                  <h2 className="mt-2 truncate font-display text-[17px] font-bold text-ink group-hover:text-jade-deep">
                    {item.title || "未命名内容"}
                  </h2>
                  <p className="mt-1 line-clamp-2 max-w-[90ch] text-[13px] leading-relaxed text-muted">
                    {item.ai_summary || "尚未生成摘要。等待后台 AI 提纯后，这里会显示一句话结论。"}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-x-4 text-[11px] text-muted">
                    <span>@{item.author_name || item.author_token}</span>
                    <span>{formatNumber(item.voteup_count)} 赞同</span>
                    <span>{formatNumber(item.comment_count)} 评论</span>
                    <span>{formatNumber(item.plain_text_len)} 字</span>
                    {item.url ? (
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noreferrer"
                        onClick={(event) => event.stopPropagation()}
                        className="inline-flex items-center gap-1 font-semibold text-jade-deep hover:underline"
                      >
                        知乎原文
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    ) : null}
                  </div>
                </div>
                <div className="flex items-center gap-2 sm:flex-col sm:items-end sm:justify-between">
                  <div className="text-right">
                    <span className="block text-[10px] text-muted">AI 评分</span>
                    <strong
                      className={cn(
                        "font-number text-2xl",
                        item.ai_keep ? "text-vermilion" : "text-muted"
                      )}
                    >
                      {item.ai_score ?? "—"}
                    </strong>
                  </div>
                  <Button size="sm" variant="ghost">
                    <BookOpen className="h-3.5 w-3.5" />
                    阅读
                  </Button>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <EmptyState
            title="内容库暂时为空"
            text="先在采集控制台创建任务，再在知乎标签页打开扩展侧边栏执行采集。"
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

      <Sheet
        open={Boolean(openUid)}
        onOpenChange={(open) => {
          if (!open) setOpenUid(null);
        }}
        title={detail.data?.title || "正在读取内容"}
        description={
          detail.data
            ? `@${detail.data.author_name || detail.data.author_token} · ${typeLabels[detail.data.type]}`
            : undefined
        }
      >
        {detail.isLoading ? (
          <div className="px-5 py-16 text-center text-sm text-muted">正在清洗正文…</div>
        ) : detail.isError ? (
          <div className="px-5 py-16 text-center text-sm text-vermilion">
            {(detail.error as Error).message}
          </div>
        ) : detail.data ? (
          <div>
            <div className="grid gap-4 border-b border-line bg-[var(--surface-soft)] px-5 py-4 sm:grid-cols-3">
              <label className="text-xs text-muted">
                主分类
                <select
                  className={cn(selectClassName, "mt-1")}
                  value={detail.data.ai_category || ""}
                  onChange={(event) =>
                    patch.mutate({
                      uid: detail.data.uid,
                      patchData: { ai_category: event.target.value || null }
                    })
                  }
                >
                  <option value="">未分类</option>
                  {categoryOptions.map((category) => (
                    <option key={category.name} value={category.name}>
                      {category.name}
                    </option>
                  ))}
                </select>
              </label>
              <div className="text-xs text-muted">
                AI 推荐
                <div className="mt-2 flex items-center gap-2">
                  <Switch
                    checked={Boolean(detail.data.ai_keep)}
                    onCheckedChange={(checked) =>
                      patch.mutate({
                        uid: detail.data.uid,
                        patchData: { ai_keep: checked }
                      })
                    }
                  />
                  <span className="text-ink">{detail.data.ai_keep ? "保留" : "不保留"}</span>
                </div>
              </div>
              <div className="text-xs text-muted">
                人工评分：{detail.data.ai_score ?? "—"}
                <Slider
                  className="mt-2"
                  min={1}
                  max={10}
                  step={1}
                  value={[detail.data.ai_score || 1]}
                  onValueCommit={([value]) =>
                    patch.mutate({
                      uid: detail.data.uid,
                      patchData: { ai_score: value }
                    })
                  }
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-3">
              <Badge tone="green">{detail.data.ai_category || "未分类"}</Badge>
              {(detail.data.ai_tags || []).map((tag) => (
                <Badge key={tag}>{tag}</Badge>
              ))}
              <a
                href={detail.data.url}
                target="_blank"
                rel="noreferrer"
                className="ml-auto inline-flex items-center gap-1 text-xs font-semibold text-jade-deep hover:underline"
              >
                知乎原文
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
              <Button
                size="sm"
                variant={detail.data.is_trashed ? "secondary" : "outlineDanger"}
                onClick={() =>
                  patch.mutate({
                    uid: detail.data.uid,
                    patchData: { is_trashed: !detail.data.is_trashed }
                  })
                }
              >
                {detail.data.is_trashed ? (
                  <RotateCcw className="h-3.5 w-3.5" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                {detail.data.is_trashed ? "恢复" : "移入回收站"}
              </Button>
            </div>

            {detail.data.ai_summary ? (
              <div className="mx-5 mt-5 border-l-[3px] border-vermilion bg-vermilion-soft px-4 py-3 text-[13px] leading-relaxed text-[#76321f]">
                <strong>AI 摘要</strong>
                <span className="ml-2">{detail.data.ai_summary}</span>
              </div>
            ) : null}

            <article className="markdown-body px-5 py-6 sm:px-8">
              <ReactMarkdown
                remarkPlugins={[remarkGfm, remarkMath]}
                rehypePlugins={[rehypeKatex]}
              >
                {detail.data.markdown}
              </ReactMarkdown>
            </article>

            {detail.data.comments.length ? (
              <section className="border-t border-line px-5 py-5 sm:px-8">
                <h2 className="font-display text-lg font-bold">热门评论</h2>
                <div className="mt-3 divide-y divide-line">
                  {detail.data.comments.map((comment) => (
                    <div key={comment.comment_id} className="py-3">
                      <div className="flex items-center justify-between gap-3 text-xs">
                        <strong>{comment.author_name || "匿名用户"}</strong>
                        <span className="text-muted">{comment.like_count} 赞</span>
                      </div>
                      <p className="mt-1.5 text-[13px] leading-relaxed text-[#35433e]">
                        {comment.content}
                      </p>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}
          </div>
        ) : null}
      </Sheet>
    </div>
  );
}
