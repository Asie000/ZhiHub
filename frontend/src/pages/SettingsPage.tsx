import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  ChevronLeft,
  ChevronRight,
  CirclePause,
  CirclePlay,
  FlaskConical,
  PlugZap,
  Plus,
  RefreshCcw,
  Save,
  Search,
  X
} from "lucide-react";
import { api } from "@/api/client";
import { PageHeading } from "@/components/AppShell";
import { useToast } from "@/components/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, selectClassName, Textarea } from "@/components/ui/input";
import { Sheet } from "@/components/ui/sheet";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { downloadBlob } from "@/lib/download";
import { cn } from "@/lib/utils";
import type { AIConfig, ExportFilters } from "@/types";

const defaultConfig: AIConfig = {
  base_url: "https://api.openai.com/v1",
  api_key: "",
  has_api_key: false,
  model: "gpt-4o-mini",
  categories: [
    "软件开发与架构",
    "AI 与大模型",
    "数码与硬件",
    "商业与行业分析",
    "投资与理财",
    "职场与个人成长",
    "社会与公共议题",
    "认知与心理",
    "历史与地缘",
    "科普与自然科学",
    "文学与思想",
    "游戏与泛娱乐",
    "生活与消费指南",
    "法律与维权",
    "其他杂谈"
  ],
  filter_prompt: "优先保留有独立观点、事实密度高或方法可复用的内容。",
  min_text_len: 50,
  min_voteups: 0,
  concurrency: 3,
  reasoning_effort: "low"
};

function formatResultTime(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  });
}

function Section({
  title,
  note,
  children
}: {
  title: string;
  note?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="border-y border-line bg-white px-4 py-5 sm:px-5">
      <div className="mb-4">
        <h2 className="font-display text-lg font-bold">{title}</h2>
        {note ? <p className="mt-0.5 text-xs text-muted">{note}</p> : null}
      </div>
      {children}
    </section>
  );
}

export function SettingsPage() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<AIConfig>(defaultConfig);
  const [models, setModels] = useState<string[]>([]);
  const [recentCategory, setRecentCategory] = useState("");
  const [recentMinScore, setRecentMinScore] = useState(0);
  const [recentMaxScore, setRecentMaxScore] = useState(10);
  const [recentQuery, setRecentQuery] = useState("");
  const [recentPage, setRecentPage] = useState(1);
  const [categoryDraft, setCategoryDraft] = useState("");
  const [dryOpen, setDryOpen] = useState(false);
  const [exportFilters, setExportFilters] = useState<ExportFilters>({
    ai_keep: null,
    min_score: 0,
    min_text_len: 0,
    min_voteups: 0,
    min_comments: 0,
    author_token: "",
    type: "",
    ai_status: "",
    ai_category: "",
    hide_paywalled: false,
    group_by: "category",
    is_trashed: false
  });

  const config = useQuery({ queryKey: ["ai-config"], queryFn: api.aiConfig });
  const authors = useQuery({
    queryKey: ["content-authors"],
    queryFn: api.contentAuthors,
    refetchInterval: 15_000
  });
  const contentCategories = useQuery({
    queryKey: ["content-categories"],
    queryFn: api.contentCategories,
    refetchInterval: 15_000
  });
  const status = useQuery({
    queryKey: ["ai-status"],
    queryFn: api.aiStatus,
    refetchInterval: 3000
  });
  const estimate = useQuery({
    queryKey: ["ai-estimate"],
    queryFn: api.estimate,
    refetchInterval: 12_000
  });
  const recent = useQuery({
    queryKey: [
      "ai-recent",
      recentCategory,
      recentQuery,
      recentMinScore,
      recentMaxScore,
      recentPage
    ],
    queryFn: () =>
      api.aiRecent({
        page: recentPage,
        page_size: 8,
        ai_category: recentCategory,
        q: recentQuery,
        min_score: recentMinScore,
        max_score: recentMaxScore
      }),
    refetchInterval: status.data?.running ? 2000 : 15_000
  });

  useEffect(() => {
    if (config.data) setForm(config.data);
  }, [config.data]);

  const saveConfig = useMutation({
    mutationFn: () => api.saveAiConfig(form),
    onSuccess: (saved) => {
      setForm(saved);
      toast.push("AI 配置已保存到本机", "success");
      void queryClient.invalidateQueries({ queryKey: ["ai-config"] });
      void queryClient.invalidateQueries({ queryKey: ["ai-estimate"] });
    },
    onError: (error: Error) => toast.push(error.message, "error")
  });

  const testConnection = useMutation({
    mutationFn: () =>
      api.testAi({
        base_url: form.base_url,
        api_key: form.api_key,
        model: form.model,
        reasoning_effort: form.reasoning_effort
      }),
    onSuccess: (result) => toast.push(`连接成功：${result.message}`, "success"),
    onError: (error: Error) => toast.push(error.message, "error")
  });

  const fetchModels = useMutation({
    mutationFn: () =>
      api.aiModels({
        base_url: form.base_url,
        api_key: form.api_key
      }),
    onSuccess: (result) => {
      setModels(result.models);
      if (result.models.length) {
        setForm((current) => ({
          ...current,
          model: result.models.includes(current.model)
            ? current.model
            : result.models[0]
        }));
        toast.push(`已读取 ${result.count} 个可用模型`, "success");
      } else {
        toast.push("供应商返回了空模型列表，请手动填写模型名称", "info");
      }
    },
    onError: (error: Error) => toast.push(error.message, "error")
  });

  const dryRun = useMutation({
    mutationFn: api.dryRun,
    onSuccess: () => setDryOpen(true),
    onError: (error: Error) => toast.push(error.message, "error")
  });

  const startAi = useMutation({
    mutationFn: api.aiStart,
    onSuccess: () => {
      toast.push("后台 AI 队列已启动", "success");
      void queryClient.invalidateQueries({ queryKey: ["ai-status"] });
      void queryClient.invalidateQueries({ queryKey: ["ai-recent"] });
      setRecentPage(1);
    },
    onError: (error: Error) => toast.push(error.message, "error")
  });

  const pauseAi = useMutation({
    mutationFn: api.aiPause,
    onSuccess: () => {
      toast.push("AI 队列已暂停", "success");
      void queryClient.invalidateQueries({ queryKey: ["ai-status"] });
      void queryClient.invalidateQueries({ queryKey: ["ai-recent"] });
    },
    onError: (error: Error) => toast.push(error.message, "error")
  });

  const resetAi = useMutation({
    mutationFn: (scope: "failed" | "all") => api.aiReset(scope),
    onSuccess: () => {
      toast.push("AI 状态已重置", "success");
      void queryClient.invalidateQueries({ queryKey: ["ai-status"] });
      void queryClient.invalidateQueries({ queryKey: ["ai-recent"] });
    },
    onError: (error: Error) => toast.push(error.message, "error")
  });

  const exportZip = useMutation({
    mutationFn: async () => {
      const blob = await api.exportZip(exportFilters);
      downloadBlob(
        blob,
        `zhivault-export-${new Date().toISOString().slice(0, 10)}.zip`
      );
    },
    onSuccess: () => toast.push("ZIP 已生成并开始下载", "success"),
    onError: (error: Error) => toast.push(error.message, "error")
  });
  const exportCategoryOptions = useMemo(() => {
    const counts = new Map(
      (contentCategories.data?.items || []).map((item) => [
        item.name,
        item.content_count
      ])
    );
    const names = new Set([
      ...form.categories,
      ...(contentCategories.data?.items || []).map((item) => item.name)
    ]);
    return Array.from(names).map((name) => ({
      name,
      count: counts.get(name) || 0
    }));
  }, [contentCategories.data, form.categories]);
  const recentTotalPages = Math.max(
    1,
    Math.ceil((recent.data?.total || 0) / (recent.data?.page_size || 8))
  );

  const totalProcessed = useMemo(() => {
    if (!status.data) return 0;
    return status.data.done + status.data.skipped + status.data.failed;
  }, [status.data]);

  const updateForm = <K extends keyof AIConfig>(key: K, value: AIConfig[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  const addCategory = () => {
    const value = categoryDraft.trim();
    if (!value || form.categories.includes(value)) return;
    updateForm("categories", [...form.categories, value]);
    setCategoryDraft("");
  };

  return (
    <div className="page-enter">
      <PageHeading
        title="AI 与导出"
        description="模型调用、筛选规则和导出全部在本地后端执行；只向模型发送截断后的纯文本，不发送登录 Cookie 或原始 HTML。"
        actions={
          <Button
            onClick={() => saveConfig.mutate()}
            disabled={saveConfig.isPending}
          >
            <Save className="h-4 w-4" />
            保存配置
          </Button>
        }
      />

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(320px,0.65fr)]">
        <Section
          title="模型连接"
          note="兼容 OpenAI 协议接口；本地 Ollama 可将 Base URL 指向 /v1 并填写任意非空 Key。"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="sm:col-span-2">
              <span className="mb-1.5 block text-xs font-semibold text-muted">Base URL</span>
              <Input
                value={form.base_url}
                onChange={(event) => {
                  updateForm("base_url", event.target.value);
                  setModels([]);
                }}
                placeholder="https://api.openai.com/v1"
              />
            </label>
            <label className="sm:col-span-2">
              <span className="mb-1.5 block text-xs font-semibold text-muted">
                API Key {form.has_api_key ? "（已保存，留空将保留旧值）" : ""}
              </span>
              <Input
                type="password"
                autoComplete="new-password"
                value={form.api_key}
                onChange={(event) => {
                  updateForm("api_key", event.target.value);
                  setModels([]);
                }}
                placeholder={form.has_api_key ? "••••••••••••" : "sk-..."}
              />
            </label>
            <div className="sm:col-span-2">
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-muted">Model</span>
                <span className="text-[11px] text-muted">可自动获取，也可手动输入兼容模型名</span>
              </div>
              <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
                <Input
                  list="aiModelList"
                  value={form.model}
                  onChange={(event) => updateForm("model", event.target.value)}
                  placeholder="gpt-4o-mini"
                />
                <Button
                  variant="secondary"
                  onClick={() => fetchModels.mutate()}
                  disabled={fetchModels.isPending || !form.base_url.trim()}
                >
                  <RefreshCcw
                    className={cn("h-4 w-4", fetchModels.isPending && "animate-spin")}
                  />
                  {fetchModels.isPending ? "获取中…" : "获取模型列表"}
                </Button>
              </div>
              <datalist id="aiModelList">
                {models.map((model) => (
                  <option key={model} value={model} />
                ))}
              </datalist>
              {models.length ? (
                <select
                  aria-label="可用模型列表"
                  className={cn(selectClassName, "mt-2")}
                  value={models.includes(form.model) ? form.model : ""}
                  onChange={(event) =>
                    updateForm("model", event.target.value)
                  }
                >
                  <option value="">从已获取的 {models.length} 个模型中选择</option>
                  {models.map((model) => (
                    <option key={model} value={model}>
                      {model}
                    </option>
                  ))}
                </select>
              ) : null}
              <p
                className={cn(
                  "mt-1.5 text-[11px]",
                  fetchModels.isError ? "text-vermilion" : "text-muted"
                )}
              >
                {fetchModels.isError
                  ? (fetchModels.error as Error).message
                  : models.length
                    ? `已获取 ${models.length} 个模型；如果列表中没有所需模型，仍可直接手动输入。`
                    : "通过 OpenAI 兼容接口读取 /models；供应商不支持时可直接手动输入。"}
              </p>
            </div>
            <label className="sm:col-span-2 sm:max-w-xs">
              <span className="mb-1.5 block text-xs font-semibold text-muted">
                思考强度
              </span>
              <select
                className={selectClassName}
                value={form.reasoning_effort}
                onChange={(event) =>
                  updateForm(
                    "reasoning_effort",
                    event.target.value as AIConfig["reasoning_effort"]
                  )
                }
              >
                <option value="low">低（默认）</option>
                <option value="medium">中</option>
                <option value="high">高</option>
                <option value="off">不传（兼容模式）</option>
              </select>
              <p className="mt-1.5 text-[11px] text-muted">
                默认传递 low；供应商不支持该参数时自动回退为不传。
              </p>
            </label>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              onClick={() => testConnection.mutate()}
              disabled={testConnection.isPending}
            >
              <PlugZap className="h-4 w-4" />
              {testConnection.isPending ? "正在测试…" : "测试连通性"}
            </Button>
            <span className="text-[11px] text-muted">
              测试使用表单当前配置；API Key 留空时复用已保存值，并且只写入本机 SQLite。
            </span>
          </div>
        </Section>

        <Section
          title="Token 预估"
          note="按待处理内容、截断规则和当前并发数估算。"
        >
          <div className="grid grid-cols-2 gap-x-4 gap-y-1">
            <span className="text-xs text-muted">可处理内容</span>
            <strong className="text-right font-number">
              {estimate.data?.eligible_count ?? 0} 篇
            </strong>
            <span className="text-xs text-muted">截断后字符</span>
            <strong className="text-right font-number">
              {estimate.data?.truncated_chars ?? 0}
            </strong>
            <span className="text-xs text-muted">预估 Input Token</span>
            <strong className="text-right font-number text-vermilion">
              {estimate.data?.estimated_input_tokens ?? 0}
            </strong>
            <span className="text-xs text-muted">预估耗时</span>
            <strong className="text-right font-number">
              {Math.ceil((estimate.data?.estimated_seconds || 0) / 60)} 分钟
            </strong>
          </div>
          <Button
            variant="secondary"
            className="mt-4 w-full"
            onClick={() => dryRun.mutate()}
            disabled={dryRun.isPending}
          >
            <FlaskConical className="h-4 w-4" />
            {dryRun.isPending ? "正在试跑 5 篇…" : "随机试跑 5 篇"}
          </Button>
        </Section>
      </div>

      <Section
        title="分类与预过滤"
        note="分类会直接写入 Prompt，并要求模型严格从列表中选择。"
      >
        <div className="flex flex-wrap gap-2">
          {form.categories.map((category) => (
            <span
              key={category}
              className="inline-flex items-center gap-1.5 rounded-[4px] bg-jade-soft px-2 py-1 text-xs font-semibold text-jade-deep"
            >
              {category}
              <button
                type="button"
                aria-label={`移除 ${category}`}
                onClick={() =>
                  updateForm(
                    "categories",
                    form.categories.filter((item) => item !== category)
                  )
                }
                className="rounded-sm hover:bg-[#c4ded4]"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
        <div className="mt-3 flex max-w-md gap-2">
          <Input
            value={categoryDraft}
            onChange={(event) => setCategoryDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                addCategory();
              }
            }}
            placeholder="添加分类"
          />
          <Button variant="secondary" onClick={addCategory}>
            <Plus className="h-4 w-4" />
            添加
          </Button>
        </div>

        <div className="mt-5 grid gap-4 border-t border-line pt-4 lg:grid-cols-3">
          <label className="lg:col-span-2">
            <span className="mb-1.5 block text-xs font-semibold text-muted">
              筛选偏好 Prompt
            </span>
            <Textarea
              rows={3}
              value={form.filter_prompt}
              onChange={(event) => updateForm("filter_prompt", event.target.value)}
            />
          </label>
          <div className="grid gap-3">
            <label>
              <span className="mb-1.5 block text-xs font-semibold text-muted">
                最小纯文本字数
              </span>
              <Input
                type="number"
                min={0}
                value={form.min_text_len}
                onChange={(event) =>
                  updateForm("min_text_len", Number(event.target.value) || 0)
                }
              />
            </label>
            <label>
              <span className="mb-1.5 block text-xs font-semibold text-muted">
                最小赞同数
              </span>
              <Input
                type="number"
                min={0}
                value={form.min_voteups}
                onChange={(event) =>
                  updateForm("min_voteups", Number(event.target.value) || 0)
                }
              />
            </label>
            <label>
              <span className="mb-1.5 block text-xs font-semibold text-muted">
                模型并发数（1–5）
              </span>
              <select
                className={selectClassName}
                value={form.concurrency}
                onChange={(event) =>
                  updateForm("concurrency", Number(event.target.value))
                }
              >
                {[1, 2, 3, 4, 5].map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
      </Section>

      <Section
        title="后台 AI 队列"
        note="遇到 429 或 5xx 时按 2s → 4s → 8s 重试；单篇失败不会中断全量任务。"
      >
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            {[
              ["待处理", status.data?.pending, "text-ink"],
              ["已完成", status.data?.done, "text-jade-deep"],
              ["已跳过", status.data?.skipped, "text-amber"],
              ["失败", status.data?.failed, "text-vermilion"]
            ].map(([label, value, tone]) => (
              <div key={String(label)}>
                <span className="block text-[11px] text-muted">{label}</span>
                <strong className={cn("font-number text-xl", String(tone))}>
                  {Number(value || 0)}
                </strong>
              </div>
            ))}
            <div className="border-l border-line pl-5">
              <span className="block text-[11px] text-muted">运行状态</span>
              <Badge tone={status.data?.running ? "green" : "neutral"}>
                {status.data?.running ? "AI Worker 运行中" : "已停止"}
              </Badge>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {status.data?.running ? (
              <Button
                variant="secondary"
                onClick={() => pauseAi.mutate()}
                disabled={pauseAi.isPending}
              >
                <CirclePause className="h-4 w-4" />
                暂停
              </Button>
            ) : (
              <Button
                onClick={() => startAi.mutate()}
                disabled={startAi.isPending}
              >
                <CirclePlay className="h-4 w-4" />
                启动全量 AI
              </Button>
            )}
            <Button
              variant="secondary"
              onClick={() => resetAi.mutate("failed")}
              disabled={!status.data?.failed || resetAi.isPending}
            >
              <RefreshCcw className="h-4 w-4" />
              仅重试失败项
            </Button>
            <Button
              variant="outlineDanger"
              onClick={() => {
                if (
                  window.confirm(
                    "将清空全部 AI 分类、评分和摘要，并把所有内容恢复为待处理。确定继续吗？"
                  )
                ) {
                  resetAi.mutate("all");
                }
              }}
              disabled={!totalProcessed || resetAi.isPending}
            >
              <RefreshCcw className="h-4 w-4" />
              重置全部
            </Button>
          </div>
        </div>
        {status.data && totalProcessed > 0 ? (
          <div className="mt-4 h-2 overflow-hidden rounded-full bg-[#dbe4de]">
            <div
              className="h-full bg-jade transition-[width]"
              style={{
                width: `${Math.round(
                  ((totalProcessed) /
                    Math.max(
                      1,
                      totalProcessed + (status.data?.pending || 0)
                    )) *
                    100
                )}%`
              }}
            />
          </div>
        ) : null}

        <div className="mt-5 border-t border-line pt-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-[13px] font-bold">实时结果</h3>
            <div className="flex flex-wrap items-center gap-2">
              <label className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                <Input
                  aria-label="搜索实时结果"
                  value={recentQuery}
                  onChange={(event) => {
                    setRecentQuery(event.target.value);
                    setRecentPage(1);
                  }}
                  className="min-h-8 w-44 py-1 pl-8 text-xs"
                  placeholder="搜索标题、摘要或 ID"
                />
              </label>
              <select
                aria-label="实时结果分类"
                className={cn(selectClassName, "min-h-8 w-48 py-1 text-xs")}
                value={recentCategory}
                onChange={(event) => {
                  setRecentCategory(event.target.value);
                  setRecentPage(1);
                }}
              >
                <option value="">全部分类</option>
                {exportCategoryOptions.map((category) => (
                  <option key={category.name} value={category.name}>
                    {category.name}
                    {category.count ? ` · ${category.count}` : ""}
                  </option>
                ))}
              </select>
              <select
                aria-label="实时结果最低分"
                className={cn(selectClassName, "min-h-8 w-24 py-1 text-xs")}
                value={recentMinScore}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  setRecentMinScore(value);
                  if (value > recentMaxScore) setRecentMaxScore(value);
                  setRecentPage(1);
                }}
              >
                {Array.from({ length: 11 }, (_, score) => (
                  <option key={score} value={score}>
                    ≥ {score} 分
                  </option>
                ))}
              </select>
              <select
                aria-label="实时结果最高分"
                className={cn(selectClassName, "min-h-8 w-24 py-1 text-xs")}
                value={recentMaxScore}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  setRecentMaxScore(value);
                  if (value < recentMinScore) setRecentMinScore(value);
                  setRecentPage(1);
                }}
              >
                {Array.from({ length: 11 }, (_, score) => (
                  <option key={score} value={score}>
                    ≤ {score} 分
                  </option>
                ))}
              </select>
              <span className="text-[11px] text-muted">
                {status.data?.running ? "处理中自动刷新" : "最近处理结果"}
              </span>
            </div>
          </div>
          {recent.data?.items.length ? (
            <div className="mt-2 divide-y divide-line">
              {recent.data.items.map((item) => (
                <article
                  key={item.uid}
                  className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto]"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      {item.ai_status === "DONE" ? (
                        <Badge tone={item.ai_keep ? "green" : "neutral"}>
                          {item.ai_keep ? "推荐保留" : "建议过滤"}
                        </Badge>
                      ) : item.ai_status === "SKIPPED" ? (
                        <Badge tone="amber">已跳过</Badge>
                      ) : (
                        <Badge tone="red">失败</Badge>
                      )}
                      {item.ai_category ? (
                        <Badge tone="green">{item.ai_category}</Badge>
                      ) : null}
                      {item.ai_score != null ? (
                        <span className="font-number text-xs font-bold text-vermilion">
                          {item.ai_score} 分
                        </span>
                      ) : null}
                    </div>
                    <h4 className="mt-1.5 truncate text-[13px] font-semibold">
                      {item.title || item.uid}
                    </h4>
                    <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-muted">
                      {item.ai_summary || item.ai_error || "无摘要"}
                    </p>
                  </div>
                  <time className="text-[11px] text-muted sm:text-right">
                    {formatResultTime(
                      item.ai_processed_at || item.ingested_at
                    )}
                  </time>
                </article>
              ))}
            </div>
          ) : (
            <p className="py-5 text-center text-xs text-muted">
              暂无已处理结果
            </p>
          )}
          <div className="mt-3 flex items-center justify-between border-t border-line pt-3 text-[11px] text-muted">
            <span>
              第 {recentPage} / {recentTotalPages} 页 · 共{" "}
              {recent.data?.total || 0} 条
            </span>
            <div className="flex gap-1.5">
              <Button
                variant="secondary"
                size="icon"
                disabled={recentPage <= 1}
                onClick={() => setRecentPage((current) => current - 1)}
                aria-label="实时结果上一页"
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <Button
                variant="secondary"
                size="icon"
                disabled={recentPage >= recentTotalPages}
                onClick={() => setRecentPage((current) => current + 1)}
                aria-label="实时结果下一页"
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>
      </Section>

      <Section
        title="Obsidian ZIP 导出"
        note="仅打包符合当前筛选条件的内容，自动生成 Frontmatter、热门评论和 00_AI精选总览.md。"
      >
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          <label>
            <span className="mb-1.5 block text-xs font-semibold text-muted">
              作者
            </span>
            <select
              className={selectClassName}
              value={exportFilters.author_token || ""}
              onChange={(event) =>
                setExportFilters((current) => ({
                  ...current,
                  author_token: event.target.value
                }))
              }
            >
              <option value="">全部作者</option>
              {(authors.data?.items || []).map((author) => (
                <option key={author.url_token} value={author.url_token}>
                  {author.name} (@{author.url_token}) · {author.content_count}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="mb-1.5 block text-xs font-semibold text-muted">
              内容类型
            </span>
            <select
              className={selectClassName}
              value={exportFilters.type || ""}
              onChange={(event) =>
                setExportFilters((current) => ({
                  ...current,
                  type: event.target.value
                }))
              }
            >
              <option value="">全部类型</option>
              <option value="ANSWER">回答</option>
              <option value="ARTICLE">文章</option>
              <option value="PIN">想法</option>
            </select>
          </label>
          <label>
            <span className="mb-1.5 block text-xs font-semibold text-muted">主分类</span>
            <select
              className={selectClassName}
              value={exportFilters.ai_category || ""}
              onChange={(event) =>
                setExportFilters((current) => ({
                  ...current,
                  ai_category: event.target.value
                }))
              }
            >
              <option value="">全部分类</option>
              {exportCategoryOptions.map((category) => (
                <option key={category.name} value={category.name}>
                  {category.name}
                  {category.count ? ` · ${category.count}` : ""}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="mb-1.5 block text-xs font-semibold text-muted">
              处理状态
            </span>
            <select
              className={selectClassName}
              value={exportFilters.ai_status || ""}
              onChange={(event) =>
                setExportFilters((current) => ({
                  ...current,
                  ai_status: event.target.value
                }))
              }
            >
              <option value="">全部状态</option>
              <option value="DONE">已完成</option>
              <option value="PENDING">待处理</option>
              <option value="SKIPPED">已跳过</option>
              <option value="FAILED">失败</option>
            </select>
          </label>
          <label>
            <span className="mb-1.5 block text-xs font-semibold text-muted">
              AI 推荐
            </span>
            <select
              className={selectClassName}
              value={
                exportFilters.ai_keep === true
                  ? "keep"
                  : exportFilters.ai_keep === false
                    ? "reject"
                    : "all"
              }
              onChange={(event) =>
                setExportFilters((current) => ({
                  ...current,
                  ai_keep:
                    event.target.value === "keep"
                      ? true
                      : event.target.value === "reject"
                        ? false
                        : null
                }))
              }
            >
              <option value="all">全部</option>
              <option value="keep">仅推荐保留</option>
              <option value="reject">仅建议过滤</option>
            </select>
          </label>
          <label>
            <span className="mb-1.5 block text-xs font-semibold text-muted">
              目录组织
            </span>
            <select
              className={selectClassName}
              value={exportFilters.group_by}
              onChange={(event) =>
                setExportFilters((current) => ({
                  ...current,
                  group_by: event.target.value as "category" | "type"
                }))
              }
            >
              <option value="category">按 AI 分类</option>
              <option value="type">按内容类型</option>
            </select>
          </label>
          <div>
            <span className="mb-1.5 block text-xs font-semibold text-muted">
              最低评分：{exportFilters.min_score}
            </span>
            <Slider
              className="mt-2"
              min={0}
              max={10}
              step={1}
              value={[exportFilters.min_score || 0]}
              onValueChange={([value]) =>
                setExportFilters((current) => ({
                  ...current,
                  min_score: value
                }))
              }
            />
          </div>
          <label>
            <span className="mb-1.5 block text-xs font-semibold text-muted">
              最低字数
            </span>
            <Input
              type="number"
              min={0}
              value={exportFilters.min_text_len || 0}
              onChange={(event) =>
                setExportFilters((current) => ({
                  ...current,
                  min_text_len: Number(event.target.value) || 0
                }))
              }
            />
          </label>
          <label>
            <span className="mb-1.5 block text-xs font-semibold text-muted">
              最低赞同
            </span>
            <Input
              type="number"
              min={0}
              value={exportFilters.min_voteups || 0}
              onChange={(event) =>
                setExportFilters((current) => ({
                  ...current,
                  min_voteups: Number(event.target.value) || 0
                }))
              }
            />
          </label>
          <label>
            <span className="mb-1.5 block text-xs font-semibold text-muted">
              最低评论数
            </span>
            <Input
              type="number"
              min={0}
              value={exportFilters.min_comments || 0}
              onChange={(event) =>
                setExportFilters((current) => ({
                  ...current,
                  min_comments: Number(event.target.value) || 0
                }))
              }
            />
          </label>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-line pt-4">
          <label className="flex items-center gap-2 text-xs">
            <Switch
              checked={Boolean(exportFilters.hide_paywalled)}
              onCheckedChange={(checked) =>
                setExportFilters((current) => ({
                  ...current,
                  hide_paywalled: checked
                }))
              }
            />
            隐藏盐选截断
          </label>
          <label className="flex items-center gap-2 text-xs">
            <Switch
              checked={Boolean(exportFilters.is_trashed)}
              onCheckedChange={(checked) =>
                setExportFilters((current) => ({
                  ...current,
                  is_trashed: checked
                }))
              }
            />
            仅导出回收站
          </label>
          <Button
            className="ml-auto"
            onClick={() => exportZip.mutate()}
            disabled={exportZip.isPending}
          >
            <Archive className="h-4 w-4" />
            {exportZip.isPending ? "正在打包…" : "导出 ZIP"}
          </Button>
        </div>
      </Section>

      <Sheet
        open={dryOpen}
        onOpenChange={setDryOpen}
        title="5 篇试跑结果"
        description="试跑不会修改数据库里的 AI 状态。"
      >
        <div className="divide-y divide-line px-5">
          {(dryRun.data?.items || []).map((item) => (
            <article key={item.uid} className="py-4">
              <div className="flex items-start justify-between gap-3">
                <h3 className="font-display text-base font-bold">{item.title || item.uid}</h3>
                {item.ok ? (
                  <Badge tone={item.result?.keep ? "green" : "neutral"}>
                    {item.result?.keep ? "建议保留" : "建议过滤"}
                  </Badge>
                ) : (
                  <Badge tone="red">失败</Badge>
                )}
              </div>
              {item.ok && item.result ? (
                <div className="mt-2 space-y-2 text-[13px]">
                  <div className="flex flex-wrap gap-2">
                    <Badge tone="green">{item.result.category}</Badge>
                    <Badge tone="amber">评分 {item.result.quality_score}</Badge>
                    {item.result.tags.map((tag) => (
                      <Badge key={tag}>{tag}</Badge>
                    ))}
                  </div>
                  <p className="text-muted">{item.result.summary}</p>
                </div>
              ) : (
                <p className="mt-2 text-xs text-vermilion">{item.error}</p>
              )}
            </article>
          ))}
        </div>
      </Sheet>
    </div>
  );
}
