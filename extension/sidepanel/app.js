import * as db from "../utils/db.js";
import { apiClient } from "../utils/api_client.js";
import {
  notifyCaptcha,
  notifyDone,
  releaseKeepAwake,
  requestKeepAwake
} from "../utils/keep_awake.js";
import { initializeArchivePanel } from "./archive-panel.js";
import {
  aggregateCoFollows,
  avatarTone,
  buildJsonExport,
  calculateProgress,
  dateStamp,
  escapeHtml,
  filterRanking,
  formatClock,
  formatCompactNumber,
  formatDateTime,
  formatDuration,
  formatNumber,
  initialFor,
  parseRootToken,
  profileUrl,
  rankingToCsv
} from "../utils/core.js";

const MESSAGE_SOURCE = "zhivault-sidepanel";
const ZHIHU_TAB_PATTERN = "https://www.zhihu.com/*";
const LOG_STORAGE_KEY = "scannerLogs";
const FOLLOW_SYNC_QUEUE_KEY = "zhivaultFollowSyncQueue";
const MAX_LOGS = 300;
const PAGE_SIZE = 20;
const LIST_BATCH_SIZE = 50;
const TASK_PAGE_LIMIT = 20;
const STATE_LABELS = {
  IDLE: "未开始",
  SCANNING_L1: "拉取一级",
  SCANNING_L2: "遍历二级",
  PAUSED_MANUAL: "已暂停",
  PAUSED_CAPTCHA: "待验证",
  DONE: "已完成"
};
const TASK_STATUS_LABELS = {
  pending: "待扫描",
  in_progress: "扫描中",
  done: "已完成",
  skipped: "已跳过"
};
const TABS = {
  ranking: {
    tab: document.querySelector("#tabRanking"),
    panel: document.querySelector("#panelRanking")
  },
  tasks: {
    tab: document.querySelector("#tabTasks"),
    panel: document.querySelector("#panelTasks")
  },
  logs: {
    tab: document.querySelector("#tabLogs"),
    panel: document.querySelector("#panelLogs")
  }
};

const elements = {
  resetBtn: document.querySelector("#resetBtn"),
  stateBadge: document.querySelector("#stateBadge"),
  stateDetail: document.querySelector("#stateDetail"),
  metricL1: document.querySelector("#metricL1"),
  metricCandidates: document.querySelector("#metricCandidates"),
  metricMatches: document.querySelector("#metricMatches"),
  metricEdges: document.querySelector("#metricEdges"),
  progressTrack: document.querySelector("#progressTrack"),
  progressFill: document.querySelector("#progressFill"),
  progressPercent: document.querySelector("#progressPercent"),
  currentTaskText: document.querySelector("#currentTaskText"),
  rateText: document.querySelector("#rateText"),
  scanForm: document.querySelector("#scanForm"),
  rootInput: document.querySelector("#rootInput"),
  primaryBtn: document.querySelector("#primaryBtn"),
  primaryLabel: document.querySelector("#primaryBtn span"),
  setupHint: document.querySelector("#setupHint"),
  pauseBtn: document.querySelector("#pauseBtn"),
  captchaBanner: document.querySelector("#captchaBanner"),
  captchaOpenBtn: document.querySelector("#captchaOpenBtn"),
  captchaContinueBtn: document.querySelector("#captchaContinueBtn"),
  manualBanner: document.querySelector("#manualBanner"),
  manualBannerTitle: document.querySelector("#manualBannerTitle"),
  manualBannerText: document.querySelector("#manualBannerText"),
  rankingCount: document.querySelector("#rankingCount"),
  tasksCount: document.querySelector("#tasksCount"),
  logsCount: document.querySelector("#logsCount"),
  rankingSearch: document.querySelector("#rankingSearch"),
  minCoFollow: document.querySelector("#minCoFollow"),
  excludeFollowed: document.querySelector("#excludeFollowed"),
  rankingSummary: document.querySelector("#rankingSummary"),
  exportCsvBtn: document.querySelector("#exportCsvBtn"),
  exportJsonBtn: document.querySelector("#exportJsonBtn"),
  rankingEmpty: document.querySelector("#rankingEmpty"),
  rankingEmptyTitle: document.querySelector("#rankingEmpty h3"),
  rankingEmptyText: document.querySelector("#rankingEmpty p"),
  rankingList: document.querySelector("#rankingList"),
  loadMoreRankingBtn: document.querySelector("#loadMoreRankingBtn"),
  taskSearch: document.querySelector("#taskSearch"),
  taskStatusFilter: document.querySelector("#taskStatusFilter"),
  taskEmpty: document.querySelector("#taskEmpty"),
  taskEmptyTitle: document.querySelector("#taskEmpty h3"),
  taskEmptyText: document.querySelector("#taskEmpty p"),
  taskList: document.querySelector("#taskList"),
  loadMoreTasksBtn: document.querySelector("#loadMoreTasksBtn"),
  clearLogsBtn: document.querySelector("#clearLogsBtn"),
  logEmpty: document.querySelector("#logEmpty"),
  logList: document.querySelector("#logList"),
  confirmDialog: document.querySelector("#confirmDialog"),
  confirmTitle: document.querySelector("#confirmTitle"),
  confirmText: document.querySelector("#confirmText"),
  confirmActionBtn: document.querySelector("#confirmActionBtn"),
  toast: document.querySelector("#toast")
};

function createDefaultScanner(rootInput = "") {
  return {
    key: "scanner",
    state: "IDLE",
    rootInput,
    rootToken: null,
    rootName: null,
    startedAt: null,
    updatedAt: Date.now(),
    finishedAt: null,
    stage1: {
      offset: 0,
      isEnd: false,
      totalExpected: 0,
      fetched: 0
    },
    rate: {
      requestCount: 0,
      nextThreshold: randomInt(30, 40),
      nextAllowedAt: 0,
      lastWaitMs: 0,
      lastWaitType: "short",
      backoffMultiplier: 1,
      consecutiveSuccesses: 0
    },
    relationCount: 0,
    currentTask: null,
    lastError: null
  };
}

function normalizeScanner(saved) {
  const base = createDefaultScanner(saved?.rootInput || "");
  if (!saved || typeof saved !== "object") return base;

  return {
    ...base,
    ...saved,
    key: "scanner",
    stage1: { ...base.stage1, ...(saved.stage1 || {}) },
    rate: { ...base.rate, ...(saved.rate || {}) }
  };
}

let scanner = createDefaultScanner();
let taskCounts = {
  total: 0,
  pending: 0,
  in_progress: 0,
  done: 0,
  skipped: 0,
  completed: 0
};
let taskCache = [];
let rankingAll = [];
let filteredRanking = [];
let logs = [];
let activeRun = null;
let activeZhihuTabId = null;
let currentTab = "ranking";
let rankingVisible = LIST_BATCH_SIZE;
let tasksVisible = LIST_BATCH_SIZE;
let isTransitioning = false;
let toastTimer = null;
let aggregateTimer = null;
let aggregatePromise = null;
let aggregationQueued = false;

function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function isScanningState(state = scanner.state) {
  return state === "SCANNING_L1" || state === "SCANNING_L2";
}

function isPausedState(state = scanner.state) {
  return state === "PAUSED_MANUAL" || state === "PAUSED_CAPTCHA";
}

function abortError() {
  const error = new Error("任务已中止");
  error.name = "AbortError";
  return error;
}

function assertRun(run) {
  if (!activeRun || activeRun.id !== run.id || run.controller.signal.aborted) {
    throw abortError();
  }
}

async function persistScanner() {
  scanner.updatedAt = Date.now();
  await db.setMeta("scanner", scanner);
}

async function updateScanner(patch) {
  scanner = {
    ...scanner,
    ...(typeof patch === "function" ? patch(scanner) : patch),
    key: "scanner",
    updatedAt: Date.now()
  };
  await persistScanner();
  renderStatus();
  renderControls();
}

function showToast(message, duration = 3000) {
  clearTimeout(toastTimer);
  elements.toast.textContent = message;
  elements.toast.hidden = false;
  toastTimer = setTimeout(() => {
    elements.toast.hidden = true;
  }, duration);
}

function askConfirm({ title, text, confirmLabel = "确认" }) {
  elements.confirmTitle.textContent = title;
  elements.confirmText.textContent = text;
  elements.confirmActionBtn.textContent = confirmLabel;
  elements.confirmDialog.returnValue = "cancel";

  return new Promise((resolve) => {
    const onClose = () => {
      elements.confirmDialog.removeEventListener("close", onClose);
      resolve(elements.confirmDialog.returnValue === "confirm");
    };
    elements.confirmDialog.addEventListener("close", onClose);
    elements.confirmDialog.showModal();
  });
}

async function addLog(level, message) {
  logs.unshift({
    time: Date.now(),
    level,
    message
  });
  logs = logs.slice(0, MAX_LOGS);

  try {
    await chrome.storage.local.set({ [LOG_STORAGE_KEY]: logs });
  } catch (error) {
    console.debug("[知网扫描] 日志持久化失败", error);
  }

  renderLogs();
}

async function clearLogs() {
  logs = [];
  try {
    await chrome.storage.local.remove(LOG_STORAGE_KEY);
  } catch (error) {
    console.debug("[知网扫描] 清空日志失败", error);
  }
  renderLogs();
}

let syncChain = Promise.resolve();
let backendPausedUntil = 0;

function queueFollowSync(authors, edges) {
  if (!authors.length && !edges.length) return syncChain;
  syncChain = syncChain.then(async () => {
    let queue = [];
    try {
      const stored = await chrome.storage.local.get(FOLLOW_SYNC_QUEUE_KEY);
      queue = Array.isArray(stored?.[FOLLOW_SYNC_QUEUE_KEY])
        ? stored[FOLLOW_SYNC_QUEUE_KEY]
        : [];
    } catch {
      queue = [];
    }
    queue.push({ authors, edges });
    queue = queue.slice(-120);
    await chrome.storage.local.set({ [FOLLOW_SYNC_QUEUE_KEY]: queue });

    if (Date.now() < backendPausedUntil) return;
    try {
      await apiClient.health();
    } catch {
      backendPausedUntil = Date.now() + 30000;
      return;
    }

    const remaining = [];
    for (let index = 0; index < queue.length; index += 1) {
      try {
        await apiClient.ingestFollows(queue[index]);
      } catch {
        backendPausedUntil = Date.now() + 30000;
        remaining.push(...queue.slice(index));
        break;
      }
    }
    await chrome.storage.local.set({ [FOLLOW_SYNC_QUEUE_KEY]: remaining });
  });
  return syncChain;
}

function adjustTaskCounts(fromStatus, toStatus) {
  const mutableStatuses = new Set(["pending", "in_progress", "done", "skipped"]);
  if (mutableStatuses.has(fromStatus) && taskCounts[fromStatus] > 0) {
    taskCounts[fromStatus] -= 1;
  }
  if (mutableStatuses.has(toStatus)) {
    taskCounts[toStatus] += 1;
  }
  taskCounts.completed = taskCounts.done + taskCounts.skipped;
}

function upsertTaskCache(task, { countIfNew = true } = {}) {
  if (!task?.url_token) return;
  const index = taskCache.findIndex((item) => item.url_token === task.url_token);
  if (index >= 0) {
    taskCache[index] = { ...taskCache[index], ...task };
  } else {
    taskCache.push(task);
    if (countIfNew) {
      taskCounts.total += 1;
      if (Object.hasOwn(TASK_STATUS_LABELS, task.status)) {
        taskCounts[task.status] += 1;
      }
    }
  }
  taskCache.sort((a, b) => (a.order || 0) - (b.order || 0));
  taskCounts.completed = taskCounts.done + taskCounts.skipped;
}

async function reloadTaskCache() {
  taskCache = await db.getTasks();
  taskCache.sort((a, b) => (a.order || 0) - (b.order || 0));
  taskCounts = await db.getTaskCounts();
}

function getActiveFilters() {
  return {
    query: elements.rankingSearch.value,
    minCoFollow: Number(elements.minCoFollow.value) || 1,
    excludeFollowed: elements.excludeFollowed.checked
  };
}

function renderStatus() {
  const progress = calculateProgress(scanner, taskCounts);
  const label = STATE_LABELS[scanner.state] || scanner.state;
  const rootLabel = scanner.rootName || scanner.rootToken || "";
  const strongMatches = rankingAll.filter((row) => row.coFollowCount >= 2).length;

  elements.stateBadge.textContent = label;
  elements.stateBadge.dataset.state = scanner.state;
  elements.metricL1.textContent = `${formatNumber(taskCounts.completed)} / ${formatNumber(taskCounts.total)}`;
  elements.metricCandidates.textContent = formatNumber(rankingAll.length);
  elements.metricMatches.textContent = formatNumber(strongMatches);
  elements.metricEdges.textContent = formatNumber(scanner.relationCount);
  elements.progressFill.style.width = `${progress}%`;
  elements.progressPercent.textContent = `${progress}%`;
  elements.progressTrack.setAttribute("aria-valuenow", String(progress));

  let detail = "等待输入扫描起点";
  let current = "尚未开始扫描";

  if (scanner.state === "SCANNING_L1") {
    detail = rootLabel ? `正在读取 @${rootLabel} 的一级关注` : "正在确认当前登录账号";
    current = scanner.stage1.offset
      ? `一级关注已读取 ${formatNumber(scanner.stage1.offset)} 条`
      : "准备请求一级关注列表";
  } else if (scanner.state === "SCANNING_L2") {
    detail = `正在遍历二级关注 · ${formatNumber(taskCounts.completed)} / ${formatNumber(taskCounts.total)}`;
    current = scanner.currentTask
      ? `@${scanner.currentTask.name || scanner.currentTask.token} · 已读取 ${formatNumber(scanner.currentTask.offset || 0)} 条`
      : "正在选择下一位一级用户";
  } else if (scanner.state === "PAUSED_CAPTCHA") {
    detail = "遇到安全验证，等待人工处理";
    current = scanner.currentTask
      ? `验证通过后从 @${scanner.currentTask.name || scanner.currentTask.token} 的当前页继续`
      : "验证通过后从失败请求继续";
  } else if (scanner.state === "PAUSED_MANUAL") {
    detail = scanner.lastError?.message || "任务已暂停，当前进度已保存";
    if (scanner.currentTask) {
      current = `断点：@${scanner.currentTask.name || scanner.currentTask.token} · ${formatNumber(scanner.currentTask.offset || 0)} 条`;
    } else if (scanner.stage1.offset) {
      current = `断点：一级关注第 ${formatNumber(scanner.stage1.offset)} 条`;
    } else {
      current = "点击“继续扫描”即可恢复";
    }
  } else if (scanner.state === "DONE") {
    const elapsed = scanner.finishedAt && scanner.startedAt ? scanner.finishedAt - scanner.startedAt : 0;
    detail = `扫描完成${elapsed ? ` · 用时 ${formatDuration(elapsed)}` : ""}`;
    current = `共聚合 ${formatNumber(rankingAll.length)} 位候选用户`;
  }

  elements.stateDetail.textContent = detail;
  elements.currentTaskText.textContent = current;

  const showCaptcha = scanner.state === "PAUSED_CAPTCHA";
  elements.captchaBanner.hidden = !showCaptcha;
  const showManual = scanner.state === "PAUSED_MANUAL";
  elements.manualBanner.hidden = !showManual;

  if (showManual) {
    const isManualPause = scanner.lastError?.code === "MANUAL_PAUSE";
    elements.manualBannerTitle.textContent = isManualPause ? "扫描已暂停" : "扫描停在当前页";
    elements.manualBannerText.textContent =
      scanner.lastError?.message ||
      "当前页尚未写入，点击“继续扫描”会从这一页重新开始。";
  }

  updateRateCountdown();
}

function renderControls() {
  const scanning = isScanningState();
  const paused = isPausedState();
  const hasData = taskCounts.total > 0 || scanner.state !== "IDLE";

  elements.rootInput.disabled = scanning || paused;
  elements.primaryBtn.disabled = scanning || isTransitioning;
  elements.pauseBtn.hidden = !scanning;
  elements.pauseBtn.disabled = isTransitioning;
  elements.resetBtn.hidden = !hasData || scanning;

  if (scanning) {
    elements.primaryLabel.textContent = "扫描中";
  } else if (scanner.state === "PAUSED_CAPTCHA") {
    elements.primaryLabel.textContent = "验证后继续";
  } else if (scanner.state === "PAUSED_MANUAL") {
    elements.primaryLabel.textContent = "继续扫描";
  } else if (scanner.state === "DONE") {
    elements.primaryLabel.textContent = "重新扫描";
  } else {
    elements.primaryLabel.textContent = "开始扫描";
  }

  if (scanning) {
    elements.setupHint.textContent = `页面会随机等待 2–4.5 秒；每 ${scanner.rate.nextThreshold} 次左右请求会自动长冷却。`;
  } else if (paused) {
    elements.setupHint.textContent = "起点已锁定；当前页未完成时不会推进 offset。";
  } else {
    elements.setupHint.textContent = "扫描会在当前知乎标签页内发起，不会读取或上传你的 Cookie。";
  }
}

function updateRateCountdown() {
  if (!isScanningState()) {
    elements.rateText.hidden = true;
    return;
  }

  const remaining = Number(scanner.rate.nextAllowedAt || 0) - Date.now();
  if (remaining <= 0) {
    elements.rateText.hidden = true;
    return;
  }

  elements.rateText.hidden = false;
  elements.rateText.textContent =
    scanner.rate.lastWaitType === "long"
      ? `长冷却中，约 ${formatDuration(remaining)} 后继续`
      : `下一次请求将在 ${formatDuration(remaining)} 后发出`;
}

function updateTabCounts() {
  elements.tasksCount.textContent = formatNumber(taskCounts.total);
  elements.logsCount.textContent = formatNumber(logs.length);
}

function renderRanking() {
  const filters = getActiveFilters();
  filteredRanking = filterRanking(rankingAll, filters);
  const visibleRows = filteredRanking.slice(0, rankingVisible);

  elements.rankingCount.textContent = formatNumber(filteredRanking.length);
  elements.rankingSummary.textContent =
    rankingAll.length > 0
      ? `筛选 ${formatNumber(filteredRanking.length)} · 全部 ${formatNumber(rankingAll.length)}`
      : "扫描后在这里聚合排序";

  const canExport = filteredRanking.length > 0;
  elements.exportCsvBtn.disabled = !canExport;
  elements.exportJsonBtn.disabled = !canExport;

  if (filteredRanking.length === 0) {
    elements.rankingList.innerHTML = "";
    elements.loadMoreRankingBtn.hidden = true;
    elements.rankingEmpty.hidden = false;

    if (rankingAll.length > 0) {
      elements.rankingEmptyTitle.textContent = "没有符合筛选的用户";
      elements.rankingEmptyText.textContent = "可以调低共同关注门槛、关闭“隐藏我已关注”或清空搜索词。";
    } else if (scanner.state === "DONE") {
      elements.rankingEmptyTitle.textContent = "没有发现候选用户";
      elements.rankingEmptyText.textContent = "可能是一级用户较少，或其关注列表均未形成共同关注。";
    } else {
      elements.rankingEmptyTitle.textContent = "排行尚未生成";
      elements.rankingEmptyText.textContent = "扫描至少一个一级账号后，会在这里按共同关注人数排序。";
    }
    return;
  }

  elements.rankingEmpty.hidden = true;
  elements.rankingList.innerHTML = visibleRows
    .map((row, index) => {
      const followers = row.followedBy.slice(0, 3).map(escapeHtml).join("、");
      const more = row.followedBy.length > 3 ? ` 等 ${row.followedBy.length} 人` : "";
      const meta = row.headline || `@${row.url_token}`;
      const followedTag = row.isFollowed ? '<span class="followed-tag">已关注</span>' : "";
      return `
        <li class="ranking-row">
          <span class="ranking-position">${index + 1}</span>
          <span class="avatar tone-${avatarTone(row.url_token)}" aria-hidden="true">${escapeHtml(initialFor(row.name))}</span>
          <div class="ranking-main">
            <div class="ranking-title-line">
              <a class="ranking-name" href="${profileUrl(row.url_token)}" target="_blank" rel="noreferrer">${escapeHtml(row.name)}</a>
              ${followedTag}
            </div>
            <p class="ranking-meta">${escapeHtml(meta)}</p>
            <p class="ranking-source">${followers}${more}</p>
          </div>
          <div class="cofollow-count" title="共同关注人数">
            <strong>${formatNumber(row.coFollowCount)}</strong>
            <span>人共同关注</span>
          </div>
        </li>
      `;
    })
    .join("");

  const remaining = filteredRanking.length - visibleRows.length;
  elements.loadMoreRankingBtn.hidden = remaining <= 0;
  elements.loadMoreRankingBtn.textContent = `再显示 ${Math.min(LIST_BATCH_SIZE, remaining)} 位`;
}

function renderTasks() {
  const query = elements.taskSearch.value.trim().toLocaleLowerCase("zh-CN");
  const statusFilter = elements.taskStatusFilter.value;
  const filtered = taskCache.filter((task) => {
    if (statusFilter !== "all" && task.status !== statusFilter) return false;
    if (!query) return true;
    return (
      String(task.name || "").toLocaleLowerCase("zh-CN").includes(query) ||
      String(task.url_token || "").toLocaleLowerCase("zh-CN").includes(query)
    );
  });

  const visibleRows = filtered.slice(0, tasksVisible);
  if (filtered.length === 0) {
    elements.taskList.innerHTML = "";
    elements.loadMoreTasksBtn.hidden = true;
    elements.taskEmpty.hidden = false;
    elements.taskEmptyTitle.textContent = taskCache.length > 0 ? "没有匹配的一级任务" : "还没有一级任务";
    elements.taskEmptyText.textContent =
      taskCache.length > 0
        ? "调整搜索词或状态筛选后再试。"
        : "开始扫描后，起点账号关注的用户会出现在这里。";
    return;
  }

  elements.taskEmpty.hidden = true;
  elements.taskList.innerHTML = visibleRows
    .map((task) => {
      const current = scanner.currentTask?.token === task.url_token && task.status === "in_progress";
      const status = task.status in TASK_STATUS_LABELS ? task.status : "pending";
      const total = Number(task.total_expected) || 0;
      const progress = total > 0 ? `${formatNumber(task.offset)} / ${formatNumber(total)}` : `${formatNumber(task.offset)} 条`;
      return `
        <li class="task-row${current ? " is-current" : ""}">
          <div class="task-main">
            <div class="task-name-row">
              <a class="task-name" href="${profileUrl(task.url_token)}" target="_blank" rel="noreferrer">${escapeHtml(task.name || task.url_token)}</a>
              <span class="task-status ${status}">${TASK_STATUS_LABELS[status]}</span>
            </div>
            <p class="task-meta">@${escapeHtml(task.url_token)}${task.error ? ` · ${escapeHtml(task.error)}` : ""}</p>
          </div>
          <span class="task-progress">${progress}</span>
        </li>
      `;
    })
    .join("");

  const remaining = filtered.length - visibleRows.length;
  elements.loadMoreTasksBtn.hidden = remaining <= 0;
  elements.loadMoreTasksBtn.textContent = `再显示 ${Math.min(LIST_BATCH_SIZE, remaining)} 位`;
}

function renderLogs() {
  elements.logsCount.textContent = formatNumber(logs.length);
  elements.clearLogsBtn.hidden = logs.length === 0;

  if (logs.length === 0) {
    elements.logList.innerHTML = "";
    elements.logEmpty.hidden = false;
    return;
  }

  elements.logEmpty.hidden = true;
  const levelClass = {
    warn: "warn",
    error: "error"
  };
  elements.logList.innerHTML = logs
    .map(
      (entry) => `
        <li class="log-row ${levelClass[entry.level] || ""}">
          <span class="log-time">${escapeHtml(formatClock(entry.time))}</span>
          <span class="log-dot" aria-hidden="true"></span>
          <span class="log-message">${escapeHtml(entry.message)}</span>
        </li>
      `
    )
    .join("");
}

function activateTab(name) {
  if (!TABS[name]) return;
  currentTab = name;

  for (const [tabName, definition] of Object.entries(TABS)) {
    const active = tabName === name;
    definition.tab.classList.toggle("is-active", active);
    definition.tab.setAttribute("aria-selected", String(active));
    definition.tab.tabIndex = active ? 0 : -1;
    definition.panel.hidden = !active;
  }

  if (name === "ranking") renderRanking();
  if (name === "tasks") renderTasks();
  if (name === "logs") renderLogs();
}

function renderAll() {
  renderStatus();
  renderControls();
  updateTabCounts();
  renderRanking();
  renderTasks();
  renderLogs();
}

async function refreshAggregate() {
  if (aggregatePromise) {
    aggregationQueued = true;
    return aggregatePromise;
  }

  aggregatePromise = (async () => {
    do {
      aggregationQueued = false;
      const capturedRoot = scanner.rootToken;
      const [tasks, users, edges] = await Promise.all([db.getTasks(), db.getUsers(), db.getEdges()]);
      if (scanner.rootToken !== capturedRoot) continue;

      rankingAll = aggregateCoFollows({
        edges,
        users,
        tasks,
        rootToken: capturedRoot
      });
      renderStatus();
      renderRanking();
    } while (aggregationQueued);
  })();

  try {
    await aggregatePromise;
  } finally {
    aggregatePromise = null;
  }
}

function scheduleAggregateRefresh() {
  clearTimeout(aggregateTimer);
  aggregateTimer = setTimeout(() => {
    aggregateTimer = null;
    void refreshAggregate().catch((error) => {
      console.warn("[知网扫描] 聚合刷新失败", error);
    });
  }, 1800);
}

function abortableSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }

    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, ms));

    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };

    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function waitForTabReady(tabId, timeoutMs = 18000) {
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
    chrome.tabs.get(tabId).then((tab) => {
      if (tab?.status === "complete") finish();
    }).catch(finish);
  });
}

async function getZhihuTab({ create = true } = {}) {
  if (activeZhihuTabId) {
    try {
      const existing = await chrome.tabs.get(activeZhihuTabId);
      if (existing?.id && /^https:\/\/www\.zhihu\.com\//i.test(existing.url || "")) {
        return existing;
      }
    } catch {
      activeZhihuTabId = null;
    }
  }

  try {
    const activeTabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const activeZhihu = activeTabs.find((tab) => /^https:\/\/www\.zhihu\.com\//i.test(tab.url || ""));
    if (activeZhihu?.id) {
      activeZhihuTabId = activeZhihu.id;
      return activeZhihu;
    }

    const zhihuTabs = await chrome.tabs.query({ url: ZHIHU_TAB_PATTERN });
    if (zhihuTabs[0]?.id) {
      activeZhihuTabId = zhihuTabs[0].id;
      return zhihuTabs[0];
    }
  } catch (error) {
    console.warn("[知网扫描] 查询知乎标签页失败", error);
  }

  if (!create) {
    const error = new Error("没有可用的知乎标签页");
    error.code = "ZHIHU_TAB_UNAVAILABLE";
    throw error;
  }

  let tab;
  try {
    tab = await chrome.tabs.create({ url: "https://www.zhihu.com/", active: true });
  } catch (error) {
    const wrapped = new Error("无法打开知乎页面，请检查扩展权限");
    wrapped.code = "ZHIHU_TAB_UNAVAILABLE";
    throw wrapped;
  }

  activeZhihuTabId = tab.id;
  await addLog("info", "未找到知乎标签页，已自动打开知乎首页");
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
    // 页面在扩展安装前已经打开时，需要按需注入。
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content.js"]
    });
  } catch (error) {
    const wrapped = new Error("无法连接知乎页面，请刷新知乎标签页后重试");
    wrapped.code = "CONTENT_INJECTION_FAILED";
    throw wrapped;
  }

  let ping;
  try {
    ping = await chrome.tabs.sendMessage(tabId, {
      source: MESSAGE_SOURCE,
      type: "PING"
    });
  } catch {
    const wrapped = new Error("内容脚本未响应，请刷新知乎标签页后重试");
    wrapped.code = "CONTENT_INJECTION_FAILED";
    throw wrapped;
  }

  if (!ping?.ok) {
    const wrapped = new Error("内容脚本未响应，请刷新知乎标签页后重试");
    wrapped.code = "CONTENT_INJECTION_FAILED";
    throw wrapped;
  }
}

async function sendToZhihuOnce(message, create) {
  const tab = await getZhihuTab({ create });
  await ensureContentScript(tab.id);
  activeZhihuTabId = tab.id;
  return chrome.tabs.sendMessage(tab.id, {
    ...message,
    source: MESSAGE_SOURCE
  });
}

async function sendToZhihu(message, { create = true } = {}) {
  try {
    return await sendToZhihuOnce(message, create);
  } catch (firstError) {
    activeZhihuTabId = null;
    try {
      return await sendToZhihuOnce(message, create);
    } catch (secondError) {
      if (!secondError?.code) secondError.code = "TRANSPORT_ERROR";
      throw secondError;
    }
  }
}

async function waitForRequestSlot(run) {
  while (true) {
    assertRun(run);
    const remaining = Number(scanner.rate.nextAllowedAt || 0) - Date.now();
    if (remaining <= 0) return;
    await abortableSleep(remaining, run.controller.signal);
  }
}

async function markRequestCompleted(run) {
  assertRun(run);
  const now = Date.now();
  const rate = { ...scanner.rate };
  rate.requestCount = Number(rate.requestCount || 0) + 1;
  rate.consecutiveSuccesses = Number(rate.consecutiveSuccesses || 0) + 1;
  rate.backoffMultiplier = Math.max(1, Number(rate.backoffMultiplier || 1));
  if (rate.consecutiveSuccesses >= 30) {
    rate.consecutiveSuccesses = 0;
    rate.backoffMultiplier = Math.max(
      1,
      Math.round((rate.backoffMultiplier - 0.1) * 10) / 10
    );
  }

  let waitMs;
  let isLongCooldown = false;
  rate.lastWaitType = "short";
  if (rate.requestCount >= Number(rate.nextThreshold || 35)) {
    waitMs = randomInt(20000, 40000);
    isLongCooldown = true;
    rate.requestCount = 0;
    rate.nextThreshold = randomInt(30, 40);
  } else if (Math.random() < 0.12) {
    waitMs = randomInt(6000, 12000);
    rate.lastWaitType = "reading";
  } else {
    waitMs = Math.round(randomInt(2000, 4000) * rate.backoffMultiplier);
  }

  rate.nextAllowedAt = now + waitMs;
  rate.lastWaitMs = waitMs;
  if (isLongCooldown) rate.lastWaitType = "long";
  scanner = { ...scanner, rate, updatedAt: now };
  await persistScanner();
  renderStatus();
  renderControls();

  if (isLongCooldown) {
    await addLog("info", `已完成一批请求，进入 ${formatDuration(waitMs)} 的长冷却`);
  } else if (rate.lastWaitType === "reading") {
    await addLog("info", `插入 ${formatDuration(waitMs)} 的阅读停顿`);
  }
}

function normalizeRequestError(error) {
  if (error?.code) {
    return {
      code: error.code,
      message: error.message || "请求失败",
      status: error.status || 0,
      retryable: Boolean(error.retryable)
    };
  }
  return {
    code: "TRANSPORT_ERROR",
    message: error?.message || "扩展与知乎页面通信失败",
    status: 0,
    retryable: true
  };
}

async function requestWithRetries(message, run, contextLabel, maxAttempts = 3) {
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    assertRun(run);
    await waitForRequestSlot(run);
    assertRun(run);

    let response;
    let transportFailed = false;

    try {
      response = await sendToZhihu(message);
    } catch (error) {
      transportFailed = true;
      response = { ok: false, error: normalizeRequestError(error) };
    }

    assertRun(run);

    if (response?.ok) {
      await markRequestCompleted(run);
      assertRun(run);
      return response.data;
    }

    const info = response?.error || {
      code: "EMPTY_RESPONSE",
      message: "知乎页面没有返回有效结果",
      retryable: true
    };
    const apiError = Object.assign(new Error(info.message || "知乎请求失败"), info);
    lastError = apiError;

    if (!(transportFailed && apiError.code === "ZHIHU_TAB_UNAVAILABLE")) {
      await markRequestCompleted(run);
      assertRun(run);
    }

    const nonRetryableCodes = new Set([
      "CAPTCHA_REQUIRED",
      "AUTH_REQUIRED",
      "SKIP_USER",
      "ZHIHU_TAB_UNAVAILABLE",
      "CONTENT_INJECTION_FAILED",
      "INVALID_ARGUMENT"
    ]);
    if (nonRetryableCodes.has(apiError.code) || !apiError.retryable || attempt >= maxAttempts) {
      throw apiError;
    }

    await addLog(
      "warn",
      `${contextLabel}：${apiError.message}，${attempt < maxAttempts ? `准备第 ${attempt + 1} 次尝试` : "停止重试"}`
    );
  }

  throw lastError || new Error("请求失败");
}

async function runStage1(run) {
  await updateScanner({ state: "SCANNING_L1", finishedAt: null, lastError: null });

  while (!scanner.stage1.isEnd) {
    assertRun(run);
    const offset = Number(scanner.stage1.offset) || 0;
    const contextLabel = `一级关注 offset ${offset}`;
    const page = await requestWithRetries(
      {
        type: "GET_FOLLOWEES",
        token: scanner.rootToken,
        offset,
        limit: PAGE_SIZE
      },
      run,
      contextLabel
    );
    assertRun(run);

    const startOrder = Number(scanner.stage1.fetched) || 0;
    const result = await db.saveL1Page({
      rootToken: scanner.rootToken,
      items: page.items,
      startOrder
    });
    assertRun(run);
    void queueFollowSync(
      page.items.map((item) => ({ ...item, is_l1_following: true })),
      page.items
        .filter((item) => item.url_token && item.url_token !== scanner.rootToken)
        .map((item) => ({
          from_token: scanner.rootToken,
          to_token: item.url_token
        }))
    );

    const advance = Math.max(Number(page.rawCount) || 0, page.items.length);
    const nextOffset = offset + advance;
    const isEnd = Boolean(page.isEnd) || page.items.length === 0;
    const totalExpected = Math.max(Number(page.totalExpected) || 0, nextOffset);

    taskCounts.total += result.newTasks;
    taskCounts.pending += result.newTasks;
    taskCounts.completed = taskCounts.done + taskCounts.skipped;
    scanner = {
      ...scanner,
      stage1: {
        offset: nextOffset,
        isEnd,
        totalExpected,
        fetched: result.nextOrder
      },
      updatedAt: Date.now()
    };
    await persistScanner();
    await reloadTaskCache();
    renderAll();

    await addLog(
      "info",
      `一级关注第 ${Math.floor(offset / PAGE_SIZE) + 1} 页：读取 ${page.items.length} 位，累计 ${result.nextOrder} 位`
    );
  }

  await updateScanner({ currentTask: null });
}

async function markTaskSkipped(task, error, run) {
  assertRun(run);
  const updated = await db.updateTask(task.url_token, {
    status: "skipped",
    error: error.message
  });
  adjustTaskCounts(task.status, "skipped");
  upsertTaskCache(updated, { countIfNew: false });
  scanner = {
    ...scanner,
    relationCount: scanner.relationCount,
    currentTask: null
  };
  await persistScanner();
  await addLog("warn", `跳过 @${task.name || task.url_token}：${error.message}`);
  renderAll();
}

async function runTask(task, run) {
  let current = task;
  if (current.status !== "in_progress") {
    current = await db.updateTask(current.url_token, {
      status: "in_progress",
      error: null
    });
    adjustTaskCounts(task.status, "in_progress");
    upsertTaskCache(current, { countIfNew: false });
  }

  scanner = {
    ...scanner,
    currentTask: {
      token: current.url_token,
      name: current.name || current.url_token,
      offset: Number(current.offset) || 0,
      totalExpected: Number(current.total_expected) || 0
    }
  };
  await persistScanner();
  renderAll();

  while (true) {
    assertRun(run);
    const offset = Number(current.offset) || 0;
    const contextLabel = `@${current.name || current.url_token} offset ${offset}`;
    let page;

    try {
      page = await requestWithRetries(
        {
          type: "GET_FOLLOWEES",
          token: current.url_token,
          offset,
          limit: PAGE_SIZE
        },
        run,
        contextLabel
      );
    } catch (error) {
      if (error.code === "SKIP_USER") {
        await markTaskSkipped(current, error, run);
        return;
      }
      throw error;
    }

    assertRun(run);
    const result = await db.saveFolloweesPage({
      fromToken: current.url_token,
      items: page.items,
      offset,
      isEnd: page.isEnd,
      totalExpected: page.totalExpected
    });
    assertRun(run);
    void queueFollowSync(
      page.items.map((item) => ({ ...item, is_l1_following: false })),
      page.items
        .filter((item) => item.url_token && item.url_token !== current.url_token)
        .map((item) => ({
          from_token: current.url_token,
          to_token: item.url_token
        }))
    );

    if (result.task.status !== current.status) {
      adjustTaskCounts(current.status, result.task.status);
    }
    current = result.task;
    upsertTaskCache(current, { countIfNew: false });

    scanner = {
      ...scanner,
      relationCount: Number(scanner.relationCount || 0) + result.newEdges,
      currentTask: {
        token: current.url_token,
        name: current.name || current.url_token,
        offset: Number(current.offset) || 0,
        totalExpected: Number(current.total_expected) || 0
      },
      updatedAt: Date.now()
    };
    await persistScanner();
    renderAll();

    await addLog(
      "info",
      `@${current.name || current.url_token} 第 ${Math.floor(offset / PAGE_SIZE) + 1} 页：新增 ${result.newEdges} 条关系${result.task.status === "done" ? "，任务完成" : ""}`
    );

    if (result.task.status === "done") {
      scheduleAggregateRefresh();
      return;
    }
  }
}

async function finishScan() {
  clearTimeout(aggregateTimer);
  aggregateTimer = null;
  await reloadTaskCache();
  const totalEdges = await db.getEdgeCount();
  scanner = {
    ...scanner,
    state: "DONE",
    finishedAt: Date.now(),
    currentTask: null,
    lastError: null,
    relationCount: Math.max(0, totalEdges - taskCounts.total),
    rate: { ...scanner.rate, nextAllowedAt: 0 }
  };
  await persistScanner();
  await refreshAggregate();
  await releaseKeepAwake();
  renderAll();
  await addLog(
    "success",
    `扫描完成：${taskCounts.total} 位一级用户，${scanner.relationCount} 条二级关系，${rankingAll.length} 位候选用户`
  );
  await notifyDone(
    "ZhiVault 关注扫描完成",
    `共同关注排行已经同步到本地管理台。`
  );
}

async function runStage2(run) {
  await updateScanner({
    state: "SCANNING_L2",
    finishedAt: null,
    lastError: null
  });

  while (true) {
    assertRun(run);
    const task = await db.chooseNextTask();
    if (!task) break;
    await runTask(task, run);
  }

  await finishScan();
}

async function runScan(run) {
  assertRun(run);

  if (!scanner.rootToken) {
    const parsedRoot = parseRootToken(scanner.rootInput);
    await addLog("info", parsedRoot ? `正在读取 @${parsedRoot} 的主页信息` : "正在读取当前知乎登录账号");

    let rootUser;
    if (parsedRoot) {
      rootUser = await requestWithRetries(
        { type: "GET_PROFILE", token: parsedRoot },
        run,
        `读取起点 @${parsedRoot}`
      );
    } else {
      rootUser = await requestWithRetries({ type: "GET_ME" }, run, "读取当前登录账号");
    }
    assertRun(run);

    await db.putRootUser(rootUser);
    scanner = {
      ...scanner,
      rootToken: rootUser.url_token,
      rootName: rootUser.name,
      updatedAt: Date.now()
    };
    await persistScanner();
    await addLog("info", `扫描起点：${rootUser.name}（@${rootUser.url_token}）`);
    renderAll();
  }

  if (!scanner.stage1.isEnd) {
    await runStage1(run);
  }

  if (taskCounts.total === 0) {
    await reloadTaskCache();
  }

  if (taskCounts.total === 0) {
    await finishScan();
    return;
  }

  await runStage2(run);
}

async function handleRunError(run, error) {
  if (
    error?.name === "AbortError" ||
    !activeRun ||
    activeRun.id !== run.id ||
    run.controller.signal.aborted
  ) {
    return;
  }

  const state = error?.code === "CAPTCHA_REQUIRED" ? "PAUSED_CAPTCHA" : "PAUSED_MANUAL";
  const payload = {
    code: error?.code || "UNKNOWN_ERROR",
    message: error?.message || "扫描遇到未知错误",
    at: Date.now()
  };
  const currentMultiplier = Number(scanner.rate?.backoffMultiplier || 1);
  scanner = {
    ...scanner,
    state,
    lastError: payload,
    rate: {
      ...scanner.rate,
      backoffMultiplier:
        error?.code === "CAPTCHA_REQUIRED"
          ? Math.min(
              2.5,
              currentMultiplier < 1.5 ? 1.5 : currentMultiplier + 0.5
            )
          : currentMultiplier,
      consecutiveSuccesses: 0,
      nextAllowedAt: 0,
      lastWaitType: "short"
    },
    updatedAt: Date.now()
  };
  await persistScanner();
  await releaseKeepAwake();
  renderAll();
  await addLog(
    "error",
    state === "PAUSED_CAPTCHA"
      ? `知乎要求安全验证：${payload.message}`
      : `扫描暂停：${payload.message}`
  );
  if (state === "PAUSED_CAPTCHA") {
    await notifyCaptcha(payload.message);
  }
}

function launchRun() {
  const run = {
    id: crypto.randomUUID(),
    controller: new AbortController()
  };
  activeRun = run;
  void requestKeepAwake();
  renderControls();

  void runScan(run)
    .catch((error) => handleRunError(run, error))
    .finally(() => {
      if (activeRun?.id === run.id) {
        activeRun = null;
        renderControls();
      }
    });
}

async function ensureZhihuReady() {
  const response = await sendToZhihu({ type: "PING" });
  if (!response?.ok) {
    throw new Error(response?.error?.message || "无法连接知乎页面");
  }
}

async function startNewScan(rawRootInput) {
  if (isTransitioning || isScanningState()) return;
  const trimmed = String(rawRootInput || "").trim();
  const parsedRoot = parseRootToken(trimmed);

  if (trimmed && !parsedRoot) {
    showToast("无法识别起点，请输入知乎个人主页链接或 url_token");
    elements.rootInput.focus();
    return;
  }

  isTransitioning = true;
  renderControls();
  const previousScanner = scanner;
  let cleared = false;

  try {
    await ensureZhihuReady();
    clearTimeout(aggregateTimer);
    aggregateTimer = null;
    activeRun = null;

    scanner = createDefaultScanner(trimmed);
    scanner.state = "SCANNING_L1";
    scanner.startedAt = Date.now();
    taskCounts = {
      total: 0,
      pending: 0,
      in_progress: 0,
      done: 0,
      skipped: 0,
      completed: 0
    };
    taskCache = [];
    rankingAll = [];
    filteredRanking = [];
    rankingVisible = LIST_BATCH_SIZE;
    tasksVisible = LIST_BATCH_SIZE;

    await db.clearDatabase();
    cleared = true;
    await db.setMeta("scanner", scanner);
    await clearLogs();
    elements.rankingSearch.value = "";
    elements.taskSearch.value = "";
    elements.taskStatusFilter.value = "all";
    renderAll();

    await addLog("info", "开始新的扫描任务");
    launchRun();
  } catch (error) {
    if (!cleared) {
      scanner = previousScanner;
    } else {
      scanner = {
        ...scanner,
        state: "IDLE",
        lastError: {
          code: error.code || "START_FAILED",
          message: error.message || "无法开始扫描",
          at: Date.now()
        }
      };
      await persistScanner();
    }
    renderAll();
    showToast(error.message || "无法开始扫描");
    await addLog("error", `无法开始扫描：${error.message || "未知错误"}`);
  } finally {
    isTransitioning = false;
    renderControls();
  }
}

async function pauseScan() {
  if (!isScanningState() || isTransitioning) return;
  const run = activeRun;
  activeRun = null;
  if (run) run.controller.abort();
  await releaseKeepAwake();

  scanner = {
    ...scanner,
    state: "PAUSED_MANUAL",
    lastError: {
      code: "MANUAL_PAUSE",
      message: "已由你暂停，当前页断点已保留",
      at: Date.now()
    },
    rate: {
      ...scanner.rate,
      nextAllowedAt: 0,
      lastWaitType: "short"
    },
    updatedAt: Date.now()
  };
  await persistScanner();
  renderAll();
  await addLog("warn", "已暂停扫描，当前页将在继续后重新请求");
}

async function resumeScan() {
  if (!isPausedState() || isTransitioning) return;
  isTransitioning = true;
  renderControls();

  try {
    await ensureZhihuReady();
    const nextState = scanner.stage1?.isEnd ? "SCANNING_L2" : "SCANNING_L1";
    scanner = {
      ...scanner,
      state: nextState,
      lastError: null,
      finishedAt: null,
      rate: {
        ...scanner.rate,
        nextAllowedAt: 0,
        lastWaitType: "short"
      },
      updatedAt: Date.now()
    };
    await persistScanner();
    renderAll();
    await addLog("info", scanner.currentTask ? `继续扫描 @${scanner.currentTask.name || scanner.currentTask.token}` : "继续扫描");
    launchRun();
  } catch (error) {
    scanner = {
      ...scanner,
      state: "PAUSED_MANUAL",
      lastError: {
        code: error.code || "RESUME_FAILED",
        message: error.message || "无法连接知乎页面",
        at: Date.now()
      }
    };
    await persistScanner();
    renderAll();
    showToast(error.message || "无法继续扫描");
  } finally {
    isTransitioning = false;
    renderControls();
  }
}

async function resetScan() {
  clearTimeout(aggregateTimer);
  aggregateTimer = null;
  const run = activeRun;
  activeRun = null;
  if (run) run.controller.abort();

  scanner = createDefaultScanner("");
  taskCounts = {
    total: 0,
    pending: 0,
    in_progress: 0,
    done: 0,
    skipped: 0,
    completed: 0
  };
  taskCache = [];
  rankingAll = [];
  filteredRanking = [];
  rankingVisible = LIST_BATCH_SIZE;
  tasksVisible = LIST_BATCH_SIZE;
  elements.rootInput.value = "";
  elements.rankingSearch.value = "";
  elements.taskSearch.value = "";
  elements.taskStatusFilter.value = "all";

  await db.clearDatabase();
  await db.setMeta("scanner", scanner);
  await releaseKeepAwake();
  await clearLogs();
  renderAll();
  showToast("本地扫描数据已清空");
}

async function confirmAndReset() {
  const confirmed = await askConfirm({
    title: "清空本地扫描？",
    text: "已保存的一级任务、关系边、排行结果和运行日志都会从这台设备上删除。",
    confirmLabel: "清空并重置"
  });
  if (!confirmed) return;

  await resetScan();
}

function downloadFile(content, fileName, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function safeFileSegment(value) {
  return String(value || "scan").replace(/[^a-z0-9_-]/gi, "_").slice(0, 40) || "scan";
}

function exportCsv() {
  if (filteredRanking.length === 0) {
    showToast("当前筛选没有可导出的用户");
    return;
  }
  const content = rankingToCsv(filteredRanking);
  const fileName = `zhihu-cofollow-${safeFileSegment(scanner.rootToken)}-${dateStamp()}.csv`;
  downloadFile(content, fileName, "text/csv;charset=utf-8");
  showToast(`已导出 ${filteredRanking.length} 位用户`);
}

function exportJson() {
  if (filteredRanking.length === 0) {
    showToast("当前筛选没有可导出的用户");
    return;
  }
  const content = buildJsonExport({
    rows: filteredRanking,
    rootToken: scanner.rootToken,
    rootName: scanner.rootName,
    filters: getActiveFilters()
  });
  const fileName = `zhihu-cofollow-${safeFileSegment(scanner.rootToken)}-${dateStamp()}.json`;
  downloadFile(content, fileName, "application/json;charset=utf-8");
  showToast(`已导出 ${filteredRanking.length} 位用户`);
}

async function openZhihuForManualAction() {
  try {
    const tab = await getZhihuTab({ create: true });
    await chrome.tabs.update(tab.id, { active: true });
    if (tab.windowId) {
      await chrome.windows.update(tab.windowId, { focused: true });
    }
    showToast("已切换到知乎标签页，处理后回到这里继续");
  } catch (error) {
    showToast(error.message || "无法打开知乎页面");
  }
}

function bindEvents() {
  elements.scanForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    if (isTransitioning || isScanningState()) return;
    if (isPausedState()) {
      await resumeScan();
      return;
    }

    const hasData = taskCounts.total > 0 || scanner.state === "DONE";
    if (hasData) {
      const candidateRoot = elements.rootInput.value.trim();
      if (candidateRoot && !parseRootToken(candidateRoot)) {
        showToast("无法识别起点，请输入知乎个人主页链接或 url_token");
        elements.rootInput.focus();
        return;
      }

      const confirmed = await askConfirm({
        title: "开始一次新的扫描？",
        text: "当前保存的任务进度和排行结果会被清空，然后按新的扫描起点重新开始。",
        confirmLabel: "清空并开始"
      });
      if (!confirmed) return;
    }

    await startNewScan(elements.rootInput.value);
  });

  elements.pauseBtn.addEventListener("click", () => {
    void pauseScan();
  });

  elements.captchaOpenBtn.addEventListener("click", () => {
    void openZhihuForManualAction();
  });

  elements.captchaContinueBtn.addEventListener("click", () => {
    void resumeScan();
  });

  elements.resetBtn.addEventListener("click", () => {
    void confirmAndReset();
  });

  elements.loadMoreRankingBtn.addEventListener("click", () => {
    rankingVisible += LIST_BATCH_SIZE;
    renderRanking();
  });

  elements.loadMoreTasksBtn.addEventListener("click", () => {
    tasksVisible += LIST_BATCH_SIZE;
    renderTasks();
  });

  elements.rankingSearch.addEventListener("input", () => {
    rankingVisible = LIST_BATCH_SIZE;
    renderRanking();
  });

  elements.minCoFollow.addEventListener("change", () => {
    rankingVisible = LIST_BATCH_SIZE;
    renderRanking();
  });

  elements.excludeFollowed.addEventListener("change", () => {
    rankingVisible = LIST_BATCH_SIZE;
    renderRanking();
  });

  elements.taskSearch.addEventListener("input", () => {
    tasksVisible = LIST_BATCH_SIZE;
    renderTasks();
  });

  elements.taskStatusFilter.addEventListener("change", () => {
    tasksVisible = LIST_BATCH_SIZE;
    renderTasks();
  });

  elements.exportCsvBtn.addEventListener("click", exportCsv);
  elements.exportJsonBtn.addEventListener("click", exportJson);
  elements.clearLogsBtn.addEventListener("click", () => {
    void clearLogs();
  });

  for (const [name, definition] of Object.entries(TABS)) {
    definition.tab.addEventListener("click", () => activateTab(name));
    definition.tab.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
      event.preventDefault();
      const names = Object.keys(TABS);
      const direction = event.key === "ArrowRight" ? 1 : -1;
      const nextIndex = (names.indexOf(name) + direction + names.length) % names.length;
      const nextName = names[nextIndex];
      activateTab(nextName);
      TABS[nextName].tab.focus();
    });
  }
}

async function initialize() {
  try {
    await db.openDatabase();
    const savedScanner = await db.getMeta("scanner", null);
    scanner = normalizeScanner(savedScanner);
    const storedLogs = await chrome.storage.local.get(LOG_STORAGE_KEY);
    logs = Array.isArray(storedLogs?.[LOG_STORAGE_KEY])
      ? storedLogs[LOG_STORAGE_KEY].slice(0, MAX_LOGS)
      : [];

    await reloadTaskCache();
    const totalEdges = await db.getEdgeCount();
    const reconciledRelations = Math.max(0, totalEdges - taskCounts.total);
    if (reconciledRelations > Number(scanner.relationCount || 0)) {
      scanner = {
        ...scanner,
        relationCount: reconciledRelations,
        updatedAt: Date.now()
      };
      await persistScanner();
    }
    elements.rootInput.value = scanner.rootInput || scanner.rootToken || "";

    if (isScanningState()) {
      scanner = {
        ...scanner,
        state: "PAUSED_MANUAL",
        lastError: {
          code: "SIDEPANEL_INTERRUPTED",
          message: "侧边栏曾经关闭，任务已停在最后一个完整页面",
          at: Date.now()
        },
        rate: {
          ...scanner.rate,
          nextAllowedAt: 0,
          lastWaitType: "short"
        },
        updatedAt: Date.now()
      };
      await persistScanner();
      await addLog("warn", "检测到上次任务被侧边栏关闭中断，已恢复到当前断点");
    }

    if (scanner.rootToken && taskCounts.total > 0 && taskCounts.completed > 0) {
      await refreshAggregate();
    }

    bindEvents();
    renderAll();
    activatedTabsAfterInit();

    setInterval(() => {
      if (isScanningState()) updateRateCountdown();
    }, 500);
  } catch (error) {
    console.error("[知网扫描] 初始化失败", error);
    showToast(`初始化失败：${error.message || "无法读取本地数据"}`, 6000);
    renderAll();
  }
}

function activatedTabsAfterInit() {
  for (const [name, definition] of Object.entries(TABS)) {
    definition.tab.tabIndex = name === currentTab ? 0 : -1;
  }
}

async function setupBackendSettings() {
  const input = document.querySelector("#backendUrlInput");
  const button = document.querySelector("#saveBackendUrlBtn");
  const hint = document.querySelector("#backendUrlHint");
  if (!input || !button) return;

  try {
    input.value = await apiClient.getBackendBase();
  } catch {
    input.value = "http://127.0.0.1:8765";
  }

  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      const saved = await apiClient.setBackendBase(input.value);
      input.value = saved;
      if (hint) hint.textContent = `已保存：${saved}`;
      showToast("本地后端地址已保存");
    } catch (error) {
      if (hint) hint.textContent = error.message || "保存失败";
      showToast(error.message || "后端地址保存失败", 5000);
    } finally {
      button.disabled = false;
    }
  });
}

void initialize();
void initializeArchivePanel();
void setupBackendSettings();
