export const DEFAULT_BACKEND_BASE = "http://127.0.0.1:8765";
export const BACKEND_BASE = DEFAULT_BACKEND_BASE;
export const BACKEND_STORAGE_KEY = "zhivaultBackendUrl";

let cachedBackendBase = "";
let cachedToken = "";
let tokenInflight = null;

class BackendError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = "BackendError";
    this.status = status;
  }
}

function storageArea() {
  return globalThis.chrome?.storage?.local || null;
}

function normalizeBackendBase(value) {
  const raw = String(value || "").trim();
  if (!raw) return DEFAULT_BACKEND_BASE;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("后端地址不是合法 URL，例如 http://127.0.0.1:8765");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("后端地址仅支持 http:// 或 https:// 协议");
  }
  if (url.username || url.password) {
    throw new Error("后端地址不能包含用户名或密码");
  }
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.origin}${path}`;
}

export async function getBackendBase(forceReload = false) {
  if (cachedBackendBase && !forceReload) return cachedBackendBase;
  const storage = storageArea();
  if (storage) {
    const stored = await storage.get(BACKEND_STORAGE_KEY);
    if (stored?.[BACKEND_STORAGE_KEY]) {
      try {
        cachedBackendBase = normalizeBackendBase(stored[BACKEND_STORAGE_KEY]);
        return cachedBackendBase;
      } catch {
        // 配置损坏时回退默认地址。
      }
    }
  }
  cachedBackendBase = DEFAULT_BACKEND_BASE;
  return cachedBackendBase;
}

export async function setBackendBase(value) {
  const base = normalizeBackendBase(value);
  const origin = new URL(base).origin;
  const host = new URL(base).hostname;
  const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1";

  if (!isLoopback && globalThis.chrome?.permissions?.request) {
    const granted = await chrome.permissions.request({ origins: [`${origin}/*`] });
    if (!granted) {
      throw new Error(`未获得访问 ${origin} 的主机权限`);
    }
  }

  const storage = storageArea();
  if (storage) {
    await storage.set({ [BACKEND_STORAGE_KEY]: base });
  }
  cachedBackendBase = base;
  cachedToken = "";
  tokenInflight = null;
  return base;
}

async function fetchAuthToken(base) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(`${base}/api/auth/token`, {
      method: "GET",
      signal: controller.signal
    });
    if (!response.ok) {
      throw new BackendError(`获取本地后端令牌失败（${response.status}）`, response.status);
    }
    const payload = await response.json();
    cachedToken = String(payload?.token || "");
    return cachedToken;
  } catch (error) {
    if (error instanceof BackendError) throw error;
    throw new BackendError("无法获取本地后端令牌，请确认后端已启动");
  } finally {
    clearTimeout(timer);
  }
}

async function getAuthToken(base, forceRefresh = false) {
  if (!forceRefresh && cachedToken) return cachedToken;
  if (tokenInflight && !forceRefresh) return tokenInflight;
  tokenInflight = fetchAuthToken(base).finally(() => {
    tokenInflight = null;
  });
  return tokenInflight;
}

async function request(path, options = {}) {
  const { timeout = 20000, headers: customHeaders = {}, ...rest } = options;
  const base = await getBackendBase();

  const send = async (token) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout || 20000);
    try {
      return await fetch(`${base}${path}`, {
        ...rest,
        headers: {
          "Content-Type": "application/json",
          ...(token ? { "X-ZhiVault-Token": token } : {}),
          ...customHeaders
        },
        signal: controller.signal
      });
    } catch (error) {
      throw new BackendError(
        error?.name === "AbortError"
          ? "本地后端响应超时"
          : "无法连接本地后端，请先启动 backend"
      );
    } finally {
      clearTimeout(timer);
    }
  };

  let response = await send(await getAuthToken(base));
  if (response.status === 401) {
    cachedToken = "";
    response = await send(await getAuthToken(base, true));
  }

  if (!response.ok) {
    let detail = `本地后端请求失败（${response.status}）`;
    try {
      const payload = await response.json();
      detail = payload?.detail || payload?.message || detail;
    } catch {
      // Keep status fallback.
    }
    throw new BackendError(detail, response.status);
  }
  return response.status === 204 ? null : response.json();
}

if (globalThis.chrome?.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && changes[BACKEND_STORAGE_KEY]) {
      cachedBackendBase = "";
      cachedToken = "";
      tokenInflight = null;
    }
  });
}

export const apiClient = {
  getBackendBase,
  setBackendBase,
  health: () => request("/api/health", { timeout: 2000 }),
  ingestFollows: (payload) =>
    request("/api/ingest/follows", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  nextTask: () => request("/api/tasks/next"),
  listTasks: () => request("/api/tasks"),
  createTask: (target, mode = "FULL") =>
    request("/api/tasks", {
      method: "POST",
      body: JSON.stringify({ target, mode })
    }),
  checkpoint: (taskId, payload) =>
    request(`/api/tasks/${taskId}/checkpoint`, {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),
  ingestContents: (contents) =>
    request("/api/ingest/contents", {
      method: "POST",
      body: JSON.stringify({ contents }),
      timeout: 30000
    }),
  pendingComments: (taskId) =>
    request(`/api/tasks/${taskId}/pending-comments`),
  ingestComments: (comments, syncedUids = []) =>
    request("/api/ingest/comments", {
      method: "POST",
      body: JSON.stringify({ comments, synced_uids: syncedUids })
    })
};
