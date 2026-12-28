import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright-core";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const extensionDir = path.join(rootDir, "extension");
const backendUrl = process.env.ZHIVAULT_URL || "http://127.0.0.1:8765";
const playwrightDir = path.join(process.env.LOCALAPPDATA || "", "ms-playwright");
const bundled = existsSync(playwrightDir)
  ? readdirSync(playwrightDir)
      .filter((name) => name.startsWith("chromium-"))
      .flatMap((name) => [
        path.join(playwrightDir, name, "chrome-win", "chrome.exe"),
        path.join(playwrightDir, name, "chrome-win64", "chrome.exe")
      ])
  : [];
const executablePath = [
  process.env.CHROME_PATH,
  ...bundled,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
].find((candidate) => candidate && existsSync(candidate));

if (!executablePath) {
  console.log("SKIP archive E2E: Chromium executable not found.");
  process.exit(0);
}

try {
  const health = await fetch(`${backendUrl}/api/health`);
  if (!health.ok) throw new Error("backend offline");
} catch {
  console.log("SKIP archive E2E: start the local backend on 127.0.0.1:8765 first.");
  process.exit(0);
}

const profileDir = await mkdtemp(path.join(os.tmpdir(), "zhivault-archive-e2e-"));
let context;

try {
  context = await chromium.launchPersistentContext(profileDir, {
    executablePath,
    headless: process.env.ZHIVAULT_UI_HEADLESS === "1",
    viewport: { width: 400, height: 900 },
    args: [
      `--disable-extensions-except=${extensionDir}`,
      `--load-extension=${extensionDir}`,
      "--no-first-run",
      "--window-position=-32000,-32000",
      "--window-size=430,960"
    ]
  });

  let [serviceWorker] = context.serviceWorkers();
  if (!serviceWorker) {
    serviceWorker = await context.waitForEvent("serviceworker", { timeout: 15000 });
  }
  const extensionId = new URL(serviceWorker.url()).host;
  const answerRequests = [];
  const commentRequests = [];

  await context.route("https://www.zhihu.com/**", async (route) => {
    const url = new URL(route.request().url());
    const json = async (payload) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(payload)
      });

    if (url.pathname === "/") {
      await route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: "<!doctype html><html><body><h1>Mock Zhihu</h1></body></html>"
      });
      return;
    }
    if (url.pathname === "/api/v4/members/archive_e2e_token/answers") {
      answerRequests.push(url.href);
      if (url.searchParams.get("offset") === "20") {
        await json({
          data: [
            {
              id: "archive-e2e-answer-2",
              content: "<p>第二页正文，用来验证分页链接协议升级。</p>",
              question: { id: "q2", title: "归档 E2E 第二页" },
              voteup_count: 3,
              comment_count: 0,
              created_time: 1710000200,
              updated_time: 1710000300
            }
          ],
          paging: { is_end: true }
        });
        return;
      }
      await json({
        data: [
          {
            id: "archive-e2e-answer",
            content: "<p>用于验证主页采集与评论同步的正文。</p>",
            question: { id: "q1", title: "归档 E2E 问题" },
            voteup_count: 12,
            comment_count: 1,
            created_time: 1710000000,
            updated_time: 1710000100
          }
        ],
        paging: {
          is_end: false,
          next: "http://www.zhihu.com/api/v4/members/archive_e2e_token/answers?offset=20&limit=20"
        }
      });
      return;
    }
    if (
      url.pathname === "/api/v4/members/archive_e2e_token/articles" ||
      url.pathname === "/api/v4/members/archive_e2e_token/pins"
    ) {
      await json({ data: [], paging: { is_end: true } });
      return;
    }
    if (
      url.pathname ===
      "/api/v4/comment_v5/answers/archive-e2e-answer/root_comment"
    ) {
      commentRequests.push(url.href);
      await json({
        data: [
          {
            id: "archive-e2e-comment",
            content: "评论同步也正常。",
            vote_count: 5,
            author: { member: { name: "评论测试者" } },
            child_comments: []
          }
        ]
      });
      return;
    }
    await route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ error: { message: `unmocked ${url.pathname}` } })
    });
  });

  const zhihuPage = await context.newPage();
  await zhihuPage.goto("https://www.zhihu.com/", { waitUntil: "domcontentloaded" });

  const panel = await context.newPage();
  const pageErrors = [];
  panel.on("pageerror", (error) => pageErrors.push(error.message));
  await panel.goto(`chrome-extension://${extensionId}/sidepanel/index.html`, {
    waitUntil: "domcontentloaded"
  });
  await panel.click("#modeArchiveBtn");
  await panel.fill("#archiveTokenInput", "archive_e2e_token");
  await panel.click("#createTaskBtn");
  await panel.waitForFunction(
    () => document.querySelector("#archiveStateBadge")?.textContent === "已完成",
    null,
    { timeout: 60000 }
  );

  const tokenPayload = await (await fetch(`${backendUrl}/api/auth/token`)).json();
  const authHeaders = { "X-ZhiVault-Token": tokenPayload.token };
  const contents = await (
    await fetch(
      `${backendUrl}/api/contents?author_token=archive_e2e_token&page_size=20`,
      { headers: authHeaders }
    )
  ).json();
  assert.equal(contents.total, 2);
  assert.equal(answerRequests.length, 2);
  assert.ok(answerRequests.every((url) => url.startsWith("https://")));
  assert.equal(commentRequests.length, 1);
  assert.match(
    commentRequests[0],
    /\/api\/v4\/comment_v5\/answers\/archive-e2e-answer\/root_comment/
  );
  const firstContent = contents.items.find(
    (item) => item.uid === "answer_archive-e2e-answer"
  );
  assert.ok(firstContent);
  assert.match(
    firstContent.url,
    /^https:\/\/www\.zhihu\.com\/question\/q1\/answer\/archive-e2e-answer$/
  );
  const detail = await (
    await fetch(`${backendUrl}/api/contents/${firstContent.uid}`, { headers: authHeaders })
  ).json();
  assert.match(detail.markdown, /验证主页采集与评论同步/);
  assert.equal(detail.comments[0].content, "评论同步也正常。");
  assert.deepEqual(pageErrors, []);
  console.log("Archive E2E passed: content phases and root comments verified.");
} finally {
  if (context) await context.close();
  await rm(profileDir, { recursive: true, force: true });
}
