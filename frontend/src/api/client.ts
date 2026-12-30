import type {
  AIConfig,
  AIModelsResult,
  AIRecentItem,
  AIStatus,
  ContentAuthor,
  ContentCategory,
  ContentDetail,
  ContentFilters,
  ContentItem,
  ContentStats,
  CrawlTask,
  DryRunItem,
  ExportFilters,
  PageResult,
  RadarAuthor,
  RadarSource,
  TokenEstimate
} from "@/types";

const API_BASE = import.meta.env.VITE_API_BASE || "";

let cachedToken = "";
let tokenRequest: Promise<string> | null = null;

function injectedToken(): string {
  return (window as unknown as { __ZHIVAULT_TOKEN__?: string }).__ZHIVAULT_TOKEN__ || "";
}

async function getAuthToken(forceRefresh = false): Promise<string> {
  if (!forceRefresh) {
    if (cachedToken) return cachedToken;
    if (injectedToken()) {
      cachedToken = injectedToken();
      return cachedToken;
    }
  }
  if (tokenRequest && !forceRefresh) return tokenRequest;

  tokenRequest = (async () => {
    const response = await fetch(`${API_BASE}/api/auth/token`, {
      credentials: "omit"
    });
    if (!response.ok) {
      throw new ApiError(`获取本地访问令牌失败（${response.status}）`, response.status);
    }
    const data = (await response.json()) as { token?: string };
    cachedToken = data.token || "";
    return cachedToken;
  })();

  try {
    return await tokenRequest;
  } finally {
    tokenRequest = null;
  }
}

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function authorizedFetch(path: string, init?: RequestInit): Promise<Response> {
  const send = (token: string) =>
    fetch(`${API_BASE}${path}`, {
      ...init,
      credentials: "omit",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { "X-ZhiVault-Token": token } : {}),
        ...(init?.headers || {})
      }
    });

  let token = await getAuthToken();
  let response = await send(token);
  if (response.status === 401) {
    cachedToken = "";
    token = await getAuthToken(true);
    response = await send(token);
  }
  return response;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await authorizedFetch(path, init);
  if (!response.ok) {
    let message = `请求失败（${response.status}）`;
    try {
      const payload = await response.json();
      message = payload?.detail || payload?.message || message;
    } catch {
      // Keep the status-based fallback.
    }
    throw new ApiError(message, response.status);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

function queryString(values: Record<string, unknown>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined || value === null || value === "") continue;
    params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

export const api = {
  health: () => request<{ status: string; version: string }>("/api/health"),

  radar: (params: {
    exclude_l1?: boolean;
    search?: string;
    source_token?: string;
    min_co_follow?: number;
    min_followers?: number;
    sort?: "co_follow" | "followers" | "name";
    page?: number;
    page_size?: number;
  }) =>
    request<PageResult<RadarAuthor>>(
      `/api/radar/ranking${queryString({
        exclude_l1: params.exclude_l1,
        search: params.search,
        source_token: params.source_token,
        min_co_follow: params.min_co_follow,
        min_followers: params.min_followers,
        sort: params.sort,
        page: params.page || 1,
        page_size: params.page_size || 30
      })}`
    ),
  radarSources: () =>
    request<{ items: RadarSource[] }>("/api/radar/sources"),

  tasks: () => request<CrawlTask[]>("/api/tasks"),
  createTask: (target: string, mode: "FULL" | "INCREMENTAL") =>
    request<CrawlTask>("/api/tasks", {
      method: "POST",
      body: JSON.stringify({ target, mode })
    }),
  checkpointTask: (id: number, patch: Partial<CrawlTask>) =>
    request<CrawlTask>(`/api/tasks/${id}/checkpoint`, {
      method: "PATCH",
      body: JSON.stringify(patch)
    }),

  contents: (filters: ContentFilters & { page?: number; page_size?: number; sort?: string }) =>
    request<PageResult<ContentItem>>(
      `/api/contents${queryString({
        ...filters,
        page: filters.page || 1,
        page_size: filters.page_size || 30,
        sort: filters.sort || "score"
      })}`
    ),
  contentStats: () => request<ContentStats>("/api/contents/stats"),
  contentAuthors: () =>
    request<{ items: ContentAuthor[] }>("/api/contents/authors"),
  contentCategories: () =>
    request<{ items: ContentCategory[] }>("/api/contents/categories"),
  content: (uid: string) =>
    request<ContentDetail>(`/api/contents/${encodeURIComponent(uid)}`),
  patchContent: (uid: string, patch: Partial<ContentItem>) =>
    request<ContentItem>(`/api/contents/${encodeURIComponent(uid)}`, {
      method: "PATCH",
      body: JSON.stringify(patch)
    }),
  batchPatchContents: (
    uids: string[],
    patch: { ai_category?: string; ai_keep?: boolean; is_trashed?: boolean }
  ) =>
    request<{ ok: boolean; updated: number }>("/api/contents/batch", {
      method: "POST",
      body: JSON.stringify({ uids, ...patch })
    }),
  deleteContent: (uid: string) =>
    request<{ ok: boolean; uid: string }>(`/api/contents/${encodeURIComponent(uid)}`, {
      method: "DELETE"
    }),

  aiConfig: () => request<AIConfig>("/api/ai/config"),
  saveAiConfig: (config: AIConfig) =>
    request<AIConfig>("/api/ai/config", {
      method: "PUT",
      body: JSON.stringify(config)
    }),
  testAi: (
    config: Pick<
      AIConfig,
      "base_url" | "api_key" | "model" | "reasoning_effort"
    >
  ) =>
    request<{ ok: boolean; message: string }>("/api/ai/test-connection", {
      method: "POST",
      body: JSON.stringify(config)
    }),
  aiModels: (config: Pick<AIConfig, "base_url" | "api_key">) =>
    request<AIModelsResult>("/api/ai/models", {
      method: "POST",
      body: JSON.stringify(config)
    }),
  estimate: () => request<TokenEstimate>("/api/ai/estimate"),
  dryRun: () =>
    request<{ items: DryRunItem[] }>("/api/ai/dry-run", { method: "POST" }),
  aiStart: () => request<AIStatus>("/api/ai/start", { method: "POST" }),
  aiPause: () => request<AIStatus>("/api/ai/pause", { method: "POST" }),
  aiReset: (scope: "failed" | "all") =>
    request<AIStatus>(`/api/ai/reset?scope=${scope}`, { method: "POST" }),
  aiStatus: () => request<AIStatus>("/api/ai/status"),
  aiRecent: (params: {
    page?: number;
    page_size?: number;
    ai_category?: string;
    q?: string;
    min_score?: number;
    max_score?: number;
  }) =>
    request<PageResult<AIRecentItem>>(
      `/api/ai/recent${queryString({
        page: params.page || 1,
        page_size: params.page_size || 8,
        ai_category: params.ai_category,
        q: params.q,
        min_score: params.min_score,
        max_score: params.max_score
      })}`
    ),

  async exportZip(filters: ExportFilters) {
    const response = await authorizedFetch("/api/export/zip", {
      method: "POST",
      body: JSON.stringify(filters)
    });
    if (!response.ok) {
      let detail = `导出失败（${response.status}）`;
      try {
        detail = (await response.json())?.detail || detail;
      } catch {
        // Keep default detail.
      }
      throw new ApiError(detail, response.status);
    }
    return response.blob();
  }
};
