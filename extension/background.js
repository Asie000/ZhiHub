const ZHIHU_TAB_PATTERN = "https://www.zhihu.com/*";

async function enableActionSidePanel() {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (error) {
    console.warn("[ZhiVault] 无法设置侧边栏行为", error);
  }
}

async function injectIntoExistingZhihuTabs() {
  try {
    const tabs = await chrome.tabs.query({ url: ZHIHU_TAB_PATTERN });
    await Promise.all(
      tabs.map(async (tab) => {
        if (!tab.id) return;
        try {
          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ["content.js"]
          });
        } catch (error) {
          console.debug("[ZhiVault] 跳过无法注入的标签页", tab.id, error);
        }
      })
    );
  } catch (error) {
    console.warn("[ZhiVault] 无法扫描现有知乎标签页", error);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void enableActionSidePanel();
  void injectIntoExistingZhihuTabs();
});

chrome.runtime.onStartup.addListener(() => {
  void enableActionSidePanel();
});

chrome.notifications?.onClicked.addListener(async () => {
  try {
    const tabs = await chrome.tabs.query({ url: ZHIHU_TAB_PATTERN });
    const target = tabs.find((tab) => tab.active) || tabs[0];
    if (!target?.id) {
      await chrome.tabs.create({ url: "https://www.zhihu.com/", active: true });
      return;
    }
    await chrome.tabs.update(target.id, { active: true });
    if (target.windowId) {
      await chrome.windows.update(target.windowId, { focused: true });
    }
  } catch (error) {
    console.debug("[ZhiVault] 无法聚焦知乎标签页", error);
  }
});

void enableActionSidePanel();
