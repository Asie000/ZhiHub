const NOTIFICATION_ID = "zhivault-captcha";

export async function requestKeepAwake() {
  try {
    await chrome.power?.requestKeepAwake?.("system");
  } catch (error) {
    console.debug("[ZhiVault] 无法申请防休眠", error);
  }
}

export async function releaseKeepAwake() {
  try {
    await chrome.power?.releaseKeepAwake?.();
  } catch (error) {
    console.debug("[ZhiVault] 无法释放防休眠", error);
  }
}

export async function notifyCaptcha(message) {
  try {
    await chrome.notifications?.create?.(NOTIFICATION_ID, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/icon128.png"),
      title: "ZhiVault 需要人工验证",
      message: message || "请在知乎页面完成安全验证，再回到侧边栏继续。",
      priority: 2,
      requireInteraction: true
    });
  } catch (error) {
    console.debug("[ZhiVault] 无法发送系统通知", error);
  }
}

export async function notifyDone(title, message) {
  try {
    await chrome.notifications?.create?.("zhivault-done", {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/icon128.png"),
      title: title || "ZhiVault 采集完成",
      message: message || "任务已经完成，可以打开管理台查看。",
      priority: 1
    });
  } catch (error) {
    console.debug("[ZhiVault] 无法发送系统通知", error);
  }
}
