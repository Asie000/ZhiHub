import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright-core";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const baseUrl = process.env.ZHIVAULT_URL || "http://127.0.0.1:8765";
const screenshotDir = path.join(rootDir, "tests", ".screenshots");

function findChrome() {
  const playwrightBase = path.join(
    process.env.LOCALAPPDATA || "",
    "ms-playwright"
  );
  const bundled = existsSync(playwrightBase)
    ? readdirSync(playwrightBase)
        .filter((name) => name.startsWith("chromium-"))
        .flatMap((name) => [
          path.join(playwrightBase, name, "chrome-win", "chrome.exe"),
          path.join(playwrightBase, name, "chrome-win64", "chrome.exe")
        ])
    : [];
  return [
    process.env.CHROME_PATH,
    ...bundled,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe"
  ].find((candidate) => candidate && existsSync(candidate));
}

let authToken = "";

async function getAuthToken() {
  if (authToken) return authToken;
  const response = await fetch(`${baseUrl}/api/auth/token`);
  if (!response.ok) throw new Error(`token -> ${response.status}`);
  authToken = (await response.json()).token;
  return authToken;
}

async function post(pathname, body) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-ZhiVault-Token": await getAuthToken() },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    throw new Error(`${pathname} -> ${response.status}: ${await response.text()}`);
  }
  return response.json();
}

async function patch(pathname, body) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "X-ZhiVault-Token": await getAuthToken() },
    body: JSON.stringify(body)
  });
  if (!response.ok) throw new Error(`${pathname} -> ${response.status}`);
  return response.json();
}

async function seed() {
  await post("/api/ingest/follows", {
    authors: [
      { url_token: "demo_l1", name: "一级好友", is_l1_following: true },
      {
        url_token: "demo_target",
        name: "林墨",
        headline: "产品研究者，长期记录软件与知识管理",
        follower_count: 12800,
        is_l1_following: false
      },
      {
        url_token: "demo_other",
        name: "周行",
        headline: "独立开发者",
        is_l1_following: false
      }
    ],
    edges: [
      { from_token: "demo_l1", to_token: "demo_target" },
      { from_token: "demo_other", to_token: "demo_target" }
    ]
  });
  const raw =
    "<p>真正好用的知识库，不是把文章堆进文件夹，而是让采集、判断和再次检索形成闭环。</p>" +
    "<h2>三个判断标准</h2><p>第一，原始内容不能被摘要替代；第二，分类必须服务下一步行动；第三，导出结果要能长期阅读。</p>" +
    '<p><img data-formula="E=mc^2" src="https://www.zhihu.com/equation"></p>' +
    "<blockquote>信息的价值来自被重新组织之后。</blockquote>";
  await post("/api/ingest/contents", {
    contents: [
      {
        uid: "answer_ui_demo",
        author_token: "demo_target",
        type: "ANSWER",
        title: "如何搭建一套真正会复用的个人知识库",
        raw_content: raw,
        voteup_count: 842,
        comment_count: 1,
        url: "https://www.zhihu.com/question/1/answer/ui_demo",
        created_time: "2025-03-12T08:00:00Z"
      },
      {
        uid: "article_ui_demo",
        author_token: "demo_other",
        type: "ARTICLE",
        title: "独立开发者的信息饮食",
        raw_content: "<p>减少输入噪音，保留可验证的事实和能改变行为的方法。</p>",
        voteup_count: 276,
        comment_count: 0,
        url: "https://zhuanlan.zhihu.com/p/ui_demo",
        created_time: "2025-04-02T08:00:00Z"
      }
    ]
  });
  await post("/api/ingest/comments", {
    comments: [
      {
        comment_id: "answer_ui_demo_c1",
        content_uid: "answer_ui_demo",
        author_name: "陈屿",
        content: "把原始数据、清洗和 AI 判断分开，这一点很关键。",
        like_count: 46
      }
    ],
    synced_uids: ["answer_ui_demo"]
  });
  await patch("/api/contents/answer_ui_demo", {
    ai_keep: true,
    ai_score: 9,
    ai_category: "产品与商业"
  });
  await patch("/api/contents/article_ui_demo", {
    ai_keep: false,
    ai_score: 6,
    ai_category: "社会观察"
  });
  await post("/api/tasks", {
    target: "demo_target",
    mode: "FULL"
  });
}

async function assertNoHorizontalOverflow(page, label) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth
  }));
  assert.ok(
    metrics.scrollWidth <= metrics.clientWidth + 1,
    `${label} overflow: ${metrics.scrollWidth} > ${metrics.clientWidth}`
  );
}

const executablePath = findChrome();
if (!executablePath) {
  console.log("SKIP frontend smoke: Chrome executable not found.");
  process.exit(0);
}

for (let attempt = 0; attempt < 20; attempt += 1) {
  try {
    const response = await fetch(`${baseUrl}/api/health`);
    if (response.ok) break;
  } catch {
    // Wait for the local server.
  }
  await new Promise((resolve) => setTimeout(resolve, 250));
}

await seed();
await mkdir(screenshotDir, { recursive: true });

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ["--disable-gpu"]
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 980 },
  deviceScaleFactor: 1
});
const page = await context.newPage();
const consoleErrors = [];
page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push(message.text());
});

try {
  await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "答主雷达", level: 1 }).waitFor();
  await page.getByText("林墨").waitFor();
  await assertNoHorizontalOverflow(page, "radar desktop");
  await page.screenshot({
    path: path.join(screenshotDir, "radar-desktop.png"),
    fullPage: true
  });

  await page.goto(`${baseUrl}/tasks`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "采集控制台", level: 1 }).waitFor();
  await page.getByText("@demo_target").first().waitFor();
  await assertNoHorizontalOverflow(page, "tasks desktop");

  await page.goto(`${baseUrl}/library`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "内容库", level: 1 }).waitFor();
  await page.getByText("如何搭建一套真正会复用的个人知识库").first().click();
  await page.getByRole("heading", { name: "热门评论" }).waitFor();
  await page.getByText("把原始数据、清洗和 AI 判断分开").waitFor();
  await page.screenshot({
    path: path.join(screenshotDir, "library-sheet.png"),
    fullPage: true
  });

  await page.goto(`${baseUrl}/settings`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "AI 与导出", level: 1 }).waitFor();
  await assertNoHorizontalOverflow(page, "settings desktop");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${baseUrl}/library`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "内容库", level: 1 }).waitFor();
  await assertNoHorizontalOverflow(page, "library mobile");
  await page.screenshot({
    path: path.join(screenshotDir, "library-mobile.png"),
    fullPage: true
  });

  assert.deepEqual(
    consoleErrors.filter((message) => !message.includes("favicon")),
    []
  );
  console.log("Frontend smoke passed.");
} finally {
  await browser.close();
}
