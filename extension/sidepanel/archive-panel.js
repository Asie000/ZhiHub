import { apiClient } from "../utils/api_client.js";
import {
  notifyCaptcha,
  notifyDone,
  releaseKeepAwake,
  requestKeepAwake
} from "../utils/keep_awake.js";
import { RateLimiter } from "../utils/rate_limiter.js";
import {
  buildZhihuContentUrl,
  buildZhihuRootCommentUrl,
  normalizeZhihuApiUrl
} from "../utils/zhihu-url.js";
import { createZhihuBridge } from "./zhihu-bridge.js";

const STORAGE_KEY = "zhivaultArchiveRunner";
const MAX_LOGS = 120;
const PHASE_ORDER = ["ANSWERS", "ARTICLES", "PINS", "COMMENTS", "DONE"];
const PHASE_LABELS = {
  ANSWERS: "回答",
  ARTICLES: "文章",
  PINS: "想法",
  COMMENTS: "热评",
  DONE: "完成"
};
const PHASE_CONFIG = {
  ANSWERS: {
    path: "answers",
    type: "ANSWER",
    include:
      "data[*].id,content,excerpt,question,created_time,updated_time,voteup_count,comment_count"
  },
  ARTICLES: {
    path: "articles",
    type: "ARTICLE",
    include:
      "data[*].id,title,content,excerpt,created_time,updated_time,voteup_count,comment_count"
  },
  PINS: {
    path: "pins",
    type: "PIN",
    include: "data[*]"
  }
};

const bridge = createZhihuBridge();
let activeRun = null;
let state = createDefaultState();
let limiter = new RateLimiter({ preset: state.preset });

function createDefaultState() {
  return {
    mode: "IDLE",
    preset: "balanced",
    target: "",
    task: null,
    phase: "ANSWERS",
    next_url: "",
    fetched_count: 0,
    comments_synced: 0,
    last_wait_ms: 0,
    error: null,
    logs: []
  };
}

function getElements() {
  return {
    scanBtn: document.querySelector("#modeScanBtn"),
    archiveBtn: document.querySelector("#modeArchiveBtn"),
    scanWorkspace: document.querySelector("#scanWorkspace"),
    archiveWorkspace: document.querySelector("#archiveWorkspace"),
    stateBadge: document.querySelector("#archiveStateBadge"),
    stateDetail: document.querySelector("#archiveStateDetail"),
    metricPhase: document.querySelector("#archiveMetricPhase"),
    metricFetched: document.querySelector("#archiveMetricFetched"),
    metricComments: document.querySelector("#archiveMetricComments"),
    metricWait: document.querySelector("#archiveMetricWait"),
    tokenInput: document.querySelector("#archiveTokenInput"),
    preset: document.querySelector("#archivePreset"),
    mode: document.querySelector("#archiveMode"),
    detectBtn: document.querySelector("#detectProfileBtn"),
    claimBtn: document.querySelector("#claimTaskBtn"),
    createBtn: document.querySelector("#createTaskBtn"),
    pauseBtn: document.querySelector("#pauseArchiveBtn"),
    hint: document.querySelector("#archiveHint"),
    captchaBanner: document.querySelector("#archiveCaptchaBanner"),
    captchaOpenBtn: document.querySelector("#archiveCaptchaOpenBtn"),
    captchaContinueBtn: document.querySelector("#archiveCaptchaContinueBtn"),
    manualBanner: document.querySelector("#archiveManualBanner"),
    manualTitle: document.querySelector("#archiveManualTitle"),
    manualText: document.querySelector("#archiveManualText"),
    manualContinueBtn: document.querySelector("#archiveManualContinueBtn"),
    summary: document.querySelector("#archiveTaskSummary"),
    empty: document.querySelector("#archiveEmpty"),
    logList: document.querySelector("#archiveLogList"),
    clearLogBtn: document.querySelector("#clearArchiveLogBtn")
  };
}

const elements = getElements();

function abortError() {
  const error = new Error("采集已暂停");
  error.name = "AbortError";
  return error;
}

function zhihuError(payload, fallback = "知乎接口请求失败") {
  const error = new Error(payload?.message || fallback);
  error.code = payload?.code || "ZHIHU_REQUEST_FAILED";
  error.status = Number(payload?.status) || 0;
  return error;
}

function assertActive(run) {
  if (!activeRun || activeRun.id !== run.id || run.controller.signal.aborted) {
    throw abortError();
  }
}

async function saveState() {
  try {
    await chrome.storage.local.set({ [STORAGE_KEY]: state });
  } catch (error) {
    console.debug("[ZhiVault] 保存采集状态失败", error);
  }
}

async function addLog(level, message) {
  state.logs.unshift({ time: Date.now(), level, message });
  state.logs = state.logs.slice(0, MAX_LOGS);
  await saveState();
  renderLogs();
}

function isRunning() {
  return state.mode === "RUNNING";
}

function renderMode() {
  if (isRunning()) {
    elements.stateBadge.dataset.state = "SCANNING_L1";
    elements.stateBadge.textContent = "采集中";
    elements.stateDetail.textContent = state.task
      ? `@${state.task.author_name || state.task.url_token} · ${PHASE_LABELS[state.phase]}`
      : "正在采集";
  } else if (state.mode === "PAUSED_CAPTCHA") {
    elements.stateBadge.dataset.state = "PAUSED_CAPTCHA";
    elements.stateBadge.textContent = "待验证";
    elements.stateDetail.textContent = "在当前知乎标签页完成安全验证后继续";
  } else if (state.mode === "PAUSED_MANUAL") {
    elements.stateBadge.dataset.state = "PAUSED_MANUAL";
    elements.stateBadge.textContent = "已暂停";
    elements.stateDetail.textContent = state.error?.message || "断点已保存";
  } else if (state.mode === "DONE") {
    elements.stateBadge.dataset.state = "DONE";
    elements.stateBadge.textContent = "已完成";
    elements.stateDetail.textContent = "内容与热评已经写入本地知识库";
  } else {
    elements.stateBadge.dataset.state = "IDLE";
    elements.stateBadge.textContent = "未开始";
    elements.stateDetail.textContent = "从本地后端领取任务并严格串行抓取";
  }
}

function renderControls() {
  const running = isRunning();
  const paused =
    state.mode === "PAUSED_MANUAL" || state.mode === "PAUSED_CAPTCHA";
  elements.tokenInput.disabled = running;
  elements.preset.disabled = running;
  elements.mode.disabled = running;
  elements.detectBtn.disabled = running;
  elements.claimBtn.disabled = running;
  elements.createBtn.disabled = running;
  elements.pauseBtn.hidden = !running;
  elements.captchaBanner.hidden = state.mode !== "PAUSED_CAPTCHA";
  elements.manualBanner.hidden = state.mode !== "PAUSED_MANUAL";
  elements.manualContinueBtn.disabled = running;
  elements.captchaContinueBtn.textContent = paused ? "验证后继续" : "继续";
  if (state.error?.message) {
    elements.manualTitle.textContent =
      state.mode === "PAUSED_CAPTCHA" ? "知乎要求安全验证" : "采集已暂停";
    elements.manualText.textContent = state.error.message;
  }
}

function renderMetrics() {
  elements.metricPhase.textContent = PHASE_LABELS[state.phase] || "—";
  elements.metricFetched.textContent = String(state.fetched_count || 0);
  elements.metricComments.textContent = String(state.comments_synced || 0);
  elements.metricWait.textContent = `${Math.round((state.last_wait_ms || 0) / 1000)}s`;
  if (state.task) {
    elements.summary.textContent = `任务 #${state.task.id} · @${state.task.author_name || state.task.url_token} · ${state.task.mode}`;
  } else {
    elements.summary.textContent = "尚未领取任务";
  }
  elements.empty.hidden = state.logs.length > 0;
  elements.logList.hidden = state.logs.length === 0;
}

function renderLogs() {
  elements.logList.replaceChildren();
  for (const log of state.logs.slice(0, 80)) {
    const row = document.createElement("li");
    row.className = `log-row ${log.level || "info"}`;
    const time = document.createElement("span");
    time.className = "log-time";
    time.textContent = new Date(log.time).toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false
    });
    const dot = document.createElement("span");
    dot.className = "log-dot";
    const message = document.createElement("span");
    message.className = "log-message";
    message.textContent = log.message;
    row.append(time, dot, message);
    elements.logList.append(row);
  }
  renderMetrics();
}

function renderAll() {
  renderMode();
  renderControls();
  renderMetrics();
  renderLogs();
}

function unwrapResponse(response) {
  if (!response?.ok) throw zhihuError(response?.error);
  return response.data;
}

async function fetchZhihuApi(url) {
  const response = await bridge.send({ type: "FETCH_ZHIHU_API", url });
  return unwrapResponse(response);
}

function toIsoTime(value) {
  if (!value) return "";
  if (typeof value === "number") {
    return new Date(value * 1000).toISOString();
  }
  if (/^\d+$/.test(String(value))) {
    return new Date(Number(value) * 1000).toISOString();
  }
  return String(value);
}

function phaseUrl(task, phase) {
  if (state.next_url) {
    try {
      return normalizeZhihuApiUrl(state.next_url);
    } catch {
      state.next_url = "";
    }
  }
  const config = PHASE_CONFIG[phase];
  return (
    `https://www.zhihu.com/api/v4/members/${encodeURIComponent(task.url_token)}/${config.path}` +
    `?include=${encodeURIComponent(config.include)}&offset=0&limit=20&sort_by=created`
  );
}

function normalizePagingUrl(value) {
  if (!value) return "";
  try {
    return normalizeZhihuApiUrl(value);
  } catch (error) {
    console.debug("[ZhiVault] 忽略无效分页地址", value, error);
    return "";
  }
}

function normalizeContent(item, phase, task) {
  const config = PHASE_CONFIG[phase];
  const sourceId = String(item.id || "");
  if (!sourceId) return null;
  let title = "";
  let rawContent = "";
  let url = "";
  if (phase === "ANSWERS") {
    title = item.question?.title || item.excerpt_title || `回答 ${sourceId}`;
    rawContent = item.content || item.excerpt || "";
    url = buildZhihuContentUrl("ANSWER", sourceId, item.question?.id);
  } else if (phase === "ARTICLES") {
    title = item.title || `文章 ${sourceId}`;
    rawContent = item.content || item.excerpt || "";
    url = buildZhihuContentUrl("ARTICLE", sourceId);
  } else {
    title = item.excerpt_title || item.title || `想法 ${sourceId}`;
    rawContent = JSON.stringify(item.content || item.blocks || []);
    url = buildZhihuContentUrl("PIN", sourceId);
  }
  return {
    uid: `${config.type.toLowerCase()}_${sourceId}`,
    author_token: task.url_token,
    type: config.type,
    title,
    raw_content: rawContent,
    voteup_count: Number(item.voteup_count) || 0,
    comment_count: Number(item.comment_count) || 0,
    url,
    created_time: toIsoTime(item.created_time || item.created),
    updated_time: toIsoTime(item.updated_time || item.updated)
  };
}

function normalizeChildComments(raw) {
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(raw?.data)
      ? raw.data
      : [];
  return list.slice(0, 5).map((child) => ({
    comment_id: String(child.id || ""),
    author_name:
      child.author?.member?.name || child.author?.name || child.author_name || "",
    content: String(child.content || ""),
    like_count: Number(child.vote_count || child.like_count) || 0
  }));
}

function normalizeComment(item, contentUid) {
  const commentId = item.id ? `${contentUid}_${item.id}` : "";
  if (!commentId) return null;
  return {
    comment_id: commentId,
    content_uid: contentUid,
    author_name:
      item.author?.member?.name || item.author?.name || item.author_name || "",
    content: String(item.content || ""),
    like_count: Number(item.vote_count || item.like_count) || 0,
    child_comments: normalizeChildComments(item.child_comments),
    created_time: toIsoTime(item.created_time || item.created)
  };
}

async function waitForRequest(run, kind) {
  assertActive(run);
  const result = await limiter.wait(kind);
  state.last_wait_ms = result.delay;
  renderMetrics();
  if (result.type !== "short") {
    await addLog(
      "info",
      `${result.type === "cooldown" ? "分段冷却" : "阅读停顿"} ${Math.round(result.delay / 1000)} 秒`
    );
  }
  assertActive(run);
}

async function requestPage(run, url, kind) {
  await waitForRequest(run, kind);
  try {
    const payload = await fetchZhihuApi(url);
    limiter.onSuccess();
    return payload;
  } catch (error) {
    if (error.code === "CAPTCHA_REQUIRED" || error.status === 403 || error.status === 429) {
      limiter.onRateLimit();
    }
    throw error;
  }
}

async function checkpoint(patch) {
  if (!state.task?.id) return;
  await apiClient.checkpoint(state.task.id, patch);
}

async function runContentPhase(run, task, phase) {
  state.phase = phase;
  state.error = null;
  await saveState();
  renderAll();

  while (true) {
    assertActive(run);
    const url = phaseUrl(task, phase);
    const payload = await requestPage(run, url, "content");
    assertActive(run);
    const rawItems = Array.isArray(payload?.data) ? payload.data : [];
    const contents = rawItems
      .map((item) => normalizeContent(item, phase, task))
      .filter(Boolean);
    const nextUrl = normalizePagingUrl(payload?.paging?.next);
    const isEnd =
      Boolean(payload?.paging?.is_end) || rawItems.length === 0;

    let existingUids = [];
    if (contents.length) {
      const result = await apiClient.ingestContents(contents);
      existingUids = Array.isArray(result?.existing_uids)
        ? result.existing_uids
        : [];
      let streak = 0;
      let hitIncrementalStop = false;
      for (const content of contents) {
        if (existingUids.includes(content.uid)) {
          streak += 1;
          if (task.mode === "INCREMENTAL" && streak >= 5) {
            hitIncrementalStop = true;
            break;
          }
        } else {
          streak = 0;
        }
      }
      state.fetched_count += contents.length;
      await checkpoint({
        status: "RUNNING",
        phase,
        next_url: isEnd ? "" : nextUrl,
        fetched_count: state.fetched_count,
        error_msg: ""
      });
      if (hitIncrementalStop) {
        await addLog("info", `${PHASE_LABELS[phase]}增量命中 5 条已有内容，切换到下一阶段`);
        state.next_url = "";
        return;
      }
    }

    state.next_url = isEnd ? "" : nextUrl;
    await saveState();
    renderAll();
    await addLog(
      "info",
      `${PHASE_LABELS[phase]}：读取 ${contents.length} 条，累计 ${state.fetched_count} 条`
    );
    if (isEnd || !state.next_url) return;
  }
}

async function runComments(run, task) {
  state.phase = "COMMENTS";
  state.next_url = "";
  await saveState();
  renderAll();

  while (true) {
    assertActive(run);
    const pending = await apiClient.pendingComments(task.id);
    if (!Array.isArray(pending) || pending.length === 0) return;

    for (const item of pending) {
      assertActive(run);
      let url;
      try {
        url = buildZhihuRootCommentUrl(item.type, item.source_id);
      } catch (error) {
        await apiClient.ingestComments([], [item.uid]);
        await addLog("warn", `跳过无法识别类型的热评请求：${item.uid}`);
        continue;
      }
      let payload;
      try {
        payload = await requestPage(run, url, "comment");
      } catch (error) {
        if (error?.status === 404 || error?.status === 410) {
          await apiClient.ingestComments([], [item.uid]);
          state.comments_synced += 1;
          await saveState();
          renderMetrics();
          await addLog(
            "warn",
            `该内容已删除或关闭评论，已跳过热评：${item.uid}`
          );
          continue;
        }
        throw error;
      }
      const roots = Array.isArray(payload?.data) ? payload.data : [];
      const comments = roots
        .map((comment) => normalizeComment(comment, item.uid))
        .filter(Boolean);
      await apiClient.ingestComments(comments, [item.uid]);
      state.comments_synced += 1;
      await checkpoint({
        status: "RUNNING",
        phase: "COMMENTS",
        next_url: "",
        fetched_count: state.fetched_count,
        error_msg: ""
      });
      await saveState();
      renderMetrics();
    }
    await addLog("info", `热评：同步 ${pending.length} 篇内容`);
  }
}

async function executeTask(run, task) {
  await requestKeepAwake();
  await checkpoint({
    status: "RUNNING",
    phase: state.phase || task.phase || "ANSWERS",
    next_url: state.next_url || "",
    fetched_count: state.fetched_count,
    error_msg: ""
  });

  if (state.phase === "DONE") {
    state.mode = "DONE";
    renderAll();
    return;
  }

  for (const phase of PHASE_ORDER.slice(0, 3)) {
    if (PHASE_ORDER.indexOf(phase) < PHASE_ORDER.indexOf(state.phase)) continue;
    await runContentPhase(run, task, phase);
    state.phase = PHASE_ORDER[PHASE_ORDER.indexOf(phase) + 1];
    state.next_url = "";
    await saveState();
  }

  await runComments(run, task);
  assertActive(run);
  state.phase = "DONE";
  state.mode = "DONE";
  state.next_url = "";
  state.error = null;
  await checkpoint({
    status: "DONE",
    phase: "DONE",
    next_url: "",
    fetched_count: state.fetched_count,
    error_msg: ""
  });
  await saveState();
  renderAll();
  await addLog("success", `采集完成：@${task.author_name || task.url_token}`);
  await releaseKeepAwake();
  await notifyDone(
    "ZhiVault 采集完成",
    `@${task.author_name || task.url_token} 已写入本地知识库。`
  );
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
  const captcha = error?.code === "CAPTCHA_REQUIRED";
  state.mode = captcha ? "PAUSED_CAPTCHA" : "PAUSED_MANUAL";
  state.error = {
    code: error?.code || "ARCHIVE_ERROR",
    message: error?.message || "主页采集遇到错误"
  };
  try {
    await checkpoint({
      status: "PAUSED",
      phase: state.phase,
      next_url: state.next_url,
      fetched_count: state.fetched_count,
      error_msg: state.error.message
    });
  } catch (checkpointError) {
    console.debug("[ZhiVault] 更新失败断点失败", checkpointError);
  }
  await releaseKeepAwake();
  await saveState();
  await addLog("error", state.error.message);
  renderAll();
  if (captcha) {
    await notifyCaptcha(state.error.message);
  }
}

function launchTask(task, fresh = false) {
  if (activeRun) return;
  const run = {
    id: crypto.randomUUID(),
    controller: new AbortController()
  };
  activeRun = run;
  if (fresh) {
    state.phase = task.phase || "ANSWERS";
    state.next_url = task.next_url || "";
    state.fetched_count = Number(task.fetched_count) || 0;
    state.comments_synced = 0;
  }
  state.task = task;
  state.mode = "RUNNING";
  state.error = null;
  limiter.setPreset(state.preset);
  renderAll();
  void saveState();

  void executeTask(run, task)
    .catch((error) => handleRunError(run, error))
    .finally(() => {
      if (activeRun?.id === run.id) {
        activeRun = null;
        renderControls();
      }
    });
}

async function detectCurrentProfile() {
  try {
    let profile = unwrapResponse(
      await bridge.send({ type: "GET_CURRENT_PROFILE" })
    );
    if (!profile?.url_token) {
      profile = unwrapResponse(await bridge.send({ type: "GET_ME" }));
    }
    state.target = profile.url_token;
    elements.tokenInput.value = profile.url_token;
    await addLog("info", `已识别当前账号：${profile.name || profile.url_token}`);
  } catch (error) {
    await addLog("error", error.message || "无法识别当前知乎主页");
  }
}

async function claimTask() {
  try {
    const task = await apiClient.nextTask();
    if (!task) {
      await addLog("info", "队列中没有等待中的任务");
      return;
    }
    await addLog("info", `领取任务 #${task.id}：@${task.url_token}`);
    launchTask(task, true);
  } catch (error) {
    await addLog("error", error.message || "领取任务失败");
  }
}

async function createAndStart() {
  const target = elements.tokenInput.value.trim();
  if (!target) {
    elements.hint.textContent = "请先输入知乎主页链接或 url_token";
    return;
  }
  try {
    const task = await apiClient.createTask(target, elements.mode.value);
    state.target = target;
    await addLog("info", `创建任务 #${task.id}：@${task.url_token}`);
    launchTask(task, true);
  } catch (error) {
    await addLog("error", error.message || "创建任务失败");
  }
}

async function pauseTask() {
  if (!isRunning()) return;
  const run = activeRun;
  activeRun = null;
  if (run) run.controller.abort();
  state.mode = "PAUSED_MANUAL";
  state.error = {
    code: "MANUAL_PAUSE",
    message: "已由你暂停，当前页断点已保留"
  };
  try {
    await checkpoint({
      status: "PAUSED",
      phase: state.phase,
      next_url: state.next_url,
      fetched_count: state.fetched_count,
      error_msg: state.error.message
    });
  } catch (error) {
    console.debug("[ZhiVault] 暂停断点保存失败", error);
  }
  await releaseKeepAwake();
  await saveState();
  await addLog("warn", "已暂停主页采集");
  renderAll();
}

async function resumeTask() {
  if (!state.task || activeRun) return;
  state.mode = "RUNNING";
  state.error = null;
  renderAll();
  launchTask(state.task, false);
}

async function clearLogs() {
  state.logs = [];
  await saveState();
  renderAll();
}

function bindEvents() {
  elements.scanBtn.addEventListener("click", () => {
    elements.scanBtn.classList.add("is-active");
    elements.archiveBtn.classList.remove("is-active");
    elements.scanBtn.setAttribute("aria-selected", "true");
    elements.archiveBtn.setAttribute("aria-selected", "false");
    elements.scanWorkspace.hidden = false;
    elements.archiveWorkspace.hidden = true;
  });
  elements.archiveBtn.addEventListener("click", () => {
    elements.archiveBtn.classList.add("is-active");
    elements.scanBtn.classList.remove("is-active");
    elements.archiveBtn.setAttribute("aria-selected", "true");
    elements.scanBtn.setAttribute("aria-selected", "false");
    elements.scanWorkspace.hidden = true;
    elements.archiveWorkspace.hidden = false;
  });
  elements.preset.addEventListener("change", () => {
    state.preset = elements.preset.value;
    limiter.setPreset(state.preset);
    void saveState();
  });
  elements.detectBtn.addEventListener("click", () => void detectCurrentProfile());
  elements.claimBtn.addEventListener("click", () => void claimTask());
  elements.createBtn.addEventListener("click", () => void createAndStart());
  elements.pauseBtn.addEventListener("click", () => void pauseTask());
  elements.captchaContinueBtn.addEventListener("click", () => void resumeTask());
  elements.manualContinueBtn.addEventListener("click", () => void resumeTask());
  elements.captchaOpenBtn.addEventListener("click", () => void bridge.focusZhihu());
  elements.clearLogBtn.addEventListener("click", () => void clearLogs());
}

export async function initializeArchivePanel() {
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEY);
    const saved = stored?.[STORAGE_KEY];
    if (saved && typeof saved === "object") {
      state = {
        ...createDefaultState(),
        ...saved,
        logs: Array.isArray(saved.logs) ? saved.logs : []
      };
    }
    if (state.mode === "RUNNING") {
      state.mode = "PAUSED_MANUAL";
      state.error = {
        code: "SIDEPANEL_INTERRUPTED",
        message: "侧边栏曾经关闭，任务停在最后一个完整页面"
      };
    }
    elements.tokenInput.value = state.target || state.task?.url_token || "";
    elements.preset.value = state.preset || "balanced";
    limiter.setPreset(state.preset || "balanced");
    await saveState();
    bindEvents();
    renderAll();
  } catch (error) {
    console.error("[ZhiVault] 主页采集面板初始化失败", error);
  }
}
