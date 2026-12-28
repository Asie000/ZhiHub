const MESSAGE_SOURCE = "zhivault-sidepanel";
const ZHIHU_TAB_PATTERN = "https://www.zhihu.com/*";

function codedError(code, message, retryable = false) {
  const error = new Error(message);
  error.code = code;
  error.retryable = retryable;
  return error;
}

export function createZhihuBridge({ onTabCreated = null } = {}) {
  let activeTabId = null;

  async function waitForTabReady(tabId, timeoutMs = 18000) {
    return new Promise((resolve) => {
      let settled = false;

      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        resolve();
      };

      const onUpdated = (updatedTabId, changeInfo) => {
        if (updatedTabId === tabId && changeInfo.status === "complete") finish();
      };

      const timer = setTimeout(finish, timeoutMs);
      chrome.tabs.onUpdated.addListener(onUpdated);
      chrome.tabs
        .get(tabId)
        .then((tab) => {
          if (tab?.status === "complete") finish();
        })
        .catch(finish);
    });
  }

  async function getZhihuTab({ create = true } = {}) {
    if (activeTabId) {
      try {
        const existing = await chrome.tabs.get(activeTabId);
        if (existing?.id && /^https:\/\/www\.zhihu\.com\//i.test(existing.url || "")) {
          return existing;
        }
      } catch {
        activeTabId = null;
      }
    }

    try {
      const activeTabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const activeZhihu = activeTabs.find((tab) =>
        /^https:\/\/www\.zhihu\.com\//i.test(tab.url || "")
      );
      if (activeZhihu?.id) {
        activeTabId = activeZhihu.id;
        return activeZhihu;
      }

      const zhihuTabs = await chrome.tabs.query({ url: ZHIHU_TAB_PATTERN });
      if (zhihuTabs[0]?.id) {
        activeTabId = zhihuTabs[0].id;
        return zhihuTabs[0];
      }
    } catch (error) {
      console.warn("[知网扫描] 查询知乎标签页失败", error);
    }

    if (!create) {
      throw codedError("ZHIHU_TAB_UNAVAILABLE", "没有可用的知乎标签页");
    }

    let tab;
    try {
      tab = await chrome.tabs.create({ url: "https://www.zhihu.com/", active: true });
    } catch {
      throw codedError("ZHIHU_TAB_UNAVAILABLE", "无法打开知乎页面，请检查扩展权限");
    }

    activeTabId = tab.id;
    if (onTabCreated) await onTabCreated(tab);
    await waitForTabReady(tab.id);
    return chrome.tabs.get(tab.id);
  }

  async function ensureContentScript(tabId) {
    try {
      const ping = await chrome.tabs.sendMessage(tabId, {
        source: MESSAGE_SOURCE,
        type: "PING"
      });
      if (ping?.ok) return;
    } catch {
      // 标签页在扩展安装或刷新前就已打开时，按需补注入。
    }

    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ["content.js"]
      });
    } catch {
      throw codedError("CONTENT_INJECTION_FAILED", "无法连接知乎页面，请刷新知乎标签页后重试");
    }

    let ping;
    try {
      ping = await chrome.tabs.sendMessage(tabId, {
        source: MESSAGE_SOURCE,
        type: "PING"
      });
    } catch {
      throw codedError("CONTENT_INJECTION_FAILED", "内容脚本未响应，请刷新知乎标签页后重试");
    }

    if (!ping?.ok) {
      throw codedError("CONTENT_INJECTION_FAILED", "内容脚本未响应，请刷新知乎标签页后重试");
    }
  }

  async function sendOnce(message, create) {
    const tab = await getZhihuTab({ create });
    await ensureContentScript(tab.id);
    activeTabId = tab.id;
    return chrome.tabs.sendMessage(tab.id, {
      ...message,
      source: MESSAGE_SOURCE
    });
  }

  async function send(message, { create = true } = {}) {
    try {
      return await sendOnce(message, create);
    } catch (firstError) {
      activeTabId = null;
      try {
        return await sendOnce(message, create);
      } catch (secondError) {
        if (!secondError?.code) secondError.code = "TRANSPORT_ERROR";
        throw secondError;
      }
    }
  }

  async function focusZhihu() {
    const tab = await getZhihuTab({ create: true });
    await chrome.tabs.update(tab.id, { active: true });
    if (tab.windowId) {
      await chrome.windows.update(tab.windowId, { focused: true });
    }
    return tab;
  }

  return {
    send,
    getZhihuTab,
    focusZhihu
  };
}
