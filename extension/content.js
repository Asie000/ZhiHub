(() => {
  const INSTALL_FLAG = "__zhivaultContentInstalled";
  if (globalThis[INSTALL_FLAG]) return;
  globalThis[INSTALL_FLAG] = true;

  const MESSAGE_SOURCE = "zhivault-sidepanel";
  const API_BASE = `${window.location.origin}/api/v4`;
  const REQUEST_TIMEOUT_MS = 25000;
  const FOLLOWEE_INCLUDE =
    "data[*].answer_count,articles_count,gender,follower_count,is_followed,is_following,badge[?(type=best_answerer)].topics";
  const CAPTCHA_CODES = new Set([40362]);
  const CAPTCHA_PATTERN =
    /验证码|安全验证|人机验证|滑块|滑动验证|操作频繁|请求过于频繁|captcha|unhuman|security check/i;
  const SKIP_PATTERN =
    /用户不存在|已注销|账号已注销|已封禁|关注列表.*隐藏|隐藏.*关注列表|无法查看.*关注/i;
  const AUTH_PATTERN = /请先登录|登录后|未登录|unauthorized|login required/i;

  class ZhihuApiError extends Error {
    constructor(code, message, options = {}) {
      super(message);
      this.name = "ZhihuApiError";
      this.code = code;
      this.status = options.status || 0;
      this.retryable = Boolean(options.retryable);
      this.detail = options.detail || "";
    }

    toPayload() {
      return {
        code: this.code,
        message: this.message,
        status: this.status,
        retryable: this.retryable,
        detail: this.detail
      };
    }
  }

  function extractToken(raw) {
    const direct = raw?.url_token || raw?.token;
    if (direct) return String(direct);

    const url = String(raw?.url || raw?.profile_url || "");
    const match = url.match(/\/(?:people|org)\/([^/?#]+)/i);
    if (!match) return "";

    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }

  function normalizeUser(raw) {
    const urlToken = extractToken(raw);
    if (!urlToken) return null;

    const sourceUrl = String(raw.url || "");
    return {
      url_token: urlToken,
      name: String(raw.name || urlToken).trim(),
      headline: String(raw.headline || raw.description || "").trim(),
      follower_count: Number(raw.follower_count) || 0,
      avatar_url: String(raw.avatar_url || raw.avatar_url_template || ""),
      user_type: /\/org\//i.test(sourceUrl) || raw.type === "org" ? "org" : "people"
    };
  }

  function extractServerMessage(payload) {
    if (!payload || typeof payload !== "object") return "";
    const error = payload.error;
    if (typeof error === "string") return error;
    if (error && typeof error === "object") {
      return String(error.message || error.detail || error.type || error.name || "");
    }
    return String(payload.message || payload.detail || "");
  }

  function classifyPayloadFailure(payload, status) {
    const serverMessage = extractServerMessage(payload);
    const errorCode = Number(payload?.error?.code ?? payload?.code);

    if (status === 404 || status === 410) {
      return new ZhihuApiError("SKIP_USER", serverMessage || "该用户已注销或不存在", { status });
    }

    if (status === 401 || AUTH_PATTERN.test(serverMessage)) {
      return new ZhihuApiError("AUTH_REQUIRED", "知乎登录状态已失效，请重新登录", { status });
    }

    if (SKIP_PATTERN.test(serverMessage)) {
      return new ZhihuApiError("SKIP_USER", serverMessage || "无法查看该用户的关注列表", {
        status
      });
    }

    if (
      status === 403 ||
      status === 429 ||
      CAPTCHA_CODES.has(errorCode) ||
      CAPTCHA_PATTERN.test(serverMessage)
    ) {
      return new ZhihuApiError(
        "CAPTCHA_REQUIRED",
        serverMessage || "知乎要求完成安全验证",
        { status }
      );
    }

    if (status >= 500) {
      return new ZhihuApiError("HTTP_ERROR", serverMessage || `知乎接口暂时不可用（${status}）`, {
        status,
        retryable: true
      });
    }

    return new ZhihuApiError("REQUEST_FAILED", serverMessage || `知乎接口请求失败（${status}）`, {
      status
    });
  }

  function redirectFailure(response, bodyText) {
    let pathname = "";
    try {
      pathname = new URL(response.url).pathname.toLowerCase();
    } catch {
      pathname = "";
    }

    if (/signin|login/.test(pathname)) {
      return new ZhihuApiError("AUTH_REQUIRED", "知乎登录状态已失效，请重新登录", {
        status: response.status
      });
    }

    if (/captcha|unhuman|security/.test(pathname) || CAPTCHA_PATTERN.test(bodyText)) {
      return new ZhihuApiError("CAPTCHA_REQUIRED", "知乎要求完成安全验证", {
        status: response.status
      });
    }

    return null;
  }

  function resolveZhihuUrl(path) {
    const input = String(path || "");
    const absolute = input.startsWith("//") ? `https:${input}` : input;
    if (/^https?:\/\//i.test(absolute)) {
      let parsed;
      try {
        parsed = new URL(absolute);
      } catch {
        throw new ZhihuApiError("INVALID_ARGUMENT", "知乎接口 URL 格式无效");
      }
      if (!/(^|\.)zhihu\.com$/i.test(parsed.hostname)) {
        throw new ZhihuApiError("INVALID_ARGUMENT", "只允许请求知乎同源接口");
      }
      // Zhihu's paging.next frequently uses http:// and would be blocked on HTTPS pages.
      parsed.protocol = "https:";
      return parsed.href;
    }
    return `${API_BASE}${input.startsWith("/") ? input : `/${input}`}`;
  }

  async function requestJson(path) {
    const requestUrl = resolveZhihuUrl(path);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    let response;
    try {
      response = await fetch(requestUrl, {
        method: "GET",
        credentials: "include",
        cache: "no-store",
        redirect: "follow",
        headers: {
          Accept: "application/json, text/plain, */*",
          "X-Requested-With": "XMLHttpRequest"
        },
        signal: controller.signal
      });
    } catch (error) {
      const isTimeout = error?.name === "AbortError";
      const detail = [error?.name, error?.message].filter(Boolean).join(": ");
      console.warn("[ZhiVault] 知乎接口连接失败", requestUrl, detail);
      throw new ZhihuApiError(
        isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
        isTimeout
          ? "知乎接口响应超时"
          : "无法连接知乎接口。请刷新知乎页面并确认登录状态。",
        { retryable: true, detail }
      );
    } finally {
      clearTimeout(timeoutId);
    }

    let bodyText = "";
    try {
      bodyText = await response.text();
    } catch {
      throw new ZhihuApiError("NETWORK_ERROR", "读取知乎响应失败", {
        status: response.status,
        retryable: true
      });
    }

    let payload = null;
    try {
      payload = bodyText ? JSON.parse(bodyText) : null;
    } catch {
      payload = null;
    }

    if (!payload) {
      const redirectError = redirectFailure(response, bodyText);
      if (redirectError) throw redirectError;

      if (!response.ok) throw classifyPayloadFailure(null, response.status);
      throw new ZhihuApiError("INVALID_RESPONSE", "知乎返回了无法识别的数据格式", {
        status: response.status,
        retryable: true
      });
    }

    const payloadError = payload.error;
    const hasPayloadError =
      payloadError &&
      (typeof payloadError === "string" ||
        (typeof payloadError === "object" && Number(payloadError.code) !== 0));

    if (!response.ok || hasPayloadError) {
      throw classifyPayloadFailure(payload, response.status);
    }

    return payload;
  }

  async function getCurrentUser() {
    const payload = await requestJson("/me");
    const user = normalizeUser(payload?.data || payload);
    if (!user) {
      throw new ZhihuApiError("AUTH_REQUIRED", "未找到当前知乎登录用户，请先登录");
    }
    return user;
  }

  async function getMemberProfile(token) {
    const safeToken = encodeURIComponent(token);
    const include = encodeURIComponent("url_token,name,headline,follower_count,avatar_url");
    const payload = await requestJson(`/members/${safeToken}?include=${include}`);
    const user = normalizeUser(payload?.data || payload);
    if (!user) {
      throw new ZhihuApiError("SKIP_USER", "未找到该知乎用户");
    }
    return user;
  }

  async function getFolloweesPage({ token, offset, limit }) {
    const safeToken = encodeURIComponent(token);
    const safeOffset = Math.max(0, Number(offset) || 0);
    const safeLimit = Math.min(50, Math.max(1, Number(limit) || 20));
    const path =
      `/members/${safeToken}/followees?include=${encodeURIComponent(FOLLOWEE_INCLUDE)}` +
      `&offset=${safeOffset}&limit=${safeLimit}`;
    const payload = await requestJson(path);

    if (!Array.isArray(payload?.data)) {
      throw new ZhihuApiError("INVALID_RESPONSE", "关注列表响应缺少 data 数组", {
        retryable: true
      });
    }

    const items = payload.data.map(normalizeUser).filter(Boolean);
    const paging = payload.paging || {};
    const rawTotal = Number(paging.totals ?? paging.total);
    const totalExpected = Number.isFinite(rawTotal) && rawTotal >= 0 ? rawTotal : items.length;
    const isEnd = Boolean(paging.is_end) || Number(payload.data.length) === 0;

    return {
      items,
      offset: safeOffset,
      limit: safeLimit,
      isEnd,
      totalExpected,
      rawCount: payload.data.length
    };
  }

  function currentProfileFromPage() {
    const match = window.location.pathname.match(/\/(?:people|org)\/([^/?#]+)/i);
    if (!match) return null;
    let urlToken = match[1];
    try {
      urlToken = decodeURIComponent(urlToken);
    } catch {
      // Keep raw path segment.
    }
    const selectors = [
      "h1.ProfileHeader-name",
      ".ProfileHeader-name",
      '[class*="UserProfileHeader-name"]',
      "main h1"
    ];
    let name = "";
    for (const selector of selectors) {
      const node = document.querySelector(selector);
      if (node?.textContent?.trim()) {
        name = node.textContent.trim();
        break;
      }
    }
    return {
      url_token: urlToken,
      name: name || urlToken,
      href: window.location.href
    };
  }

  async function handleMessage(message) {
    switch (message?.type) {
      case "PING":
        return {
          ok: true,
          data: {
            href: window.location.href,
            ready: true
          }
        };
      case "GET_ME":
        return { ok: true, data: await getCurrentUser() };
      case "GET_PROFILE":
        if (!message.token) {
          throw new ZhihuApiError("INVALID_ARGUMENT", "缺少知乎用户 token");
        }
        return { ok: true, data: await getMemberProfile(message.token) };
      case "GET_FOLLOWEES":
        if (!message.token) {
          throw new ZhihuApiError("INVALID_ARGUMENT", "缺少关注列表 token");
        }
        return { ok: true, data: await getFolloweesPage(message) };
      case "GET_CURRENT_PROFILE":
        return { ok: true, data: currentProfileFromPage() };
      case "FETCH_ZHIHU_API":
        if (!message.url) {
          throw new ZhihuApiError("INVALID_ARGUMENT", "缺少知乎接口 URL");
        }
        return { ok: true, data: await requestJson(message.url) };
      default:
        throw new ZhihuApiError("UNKNOWN_MESSAGE", "未知的内容脚本指令");
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.source !== MESSAGE_SOURCE) return undefined;

    handleMessage(message)
      .then((result) => sendResponse(result))
      .catch((error) => {
        if (error instanceof ZhihuApiError) {
          sendResponse({ ok: false, error: error.toPayload() });
          return;
        }
        sendResponse({
          ok: false,
          error: {
            code: "CONTENT_ERROR",
            message: error?.message || "内容脚本发生未知错误",
            status: 0,
            retryable: false
          }
        });
      });

    return true;
  });
})();
