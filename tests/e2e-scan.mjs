import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright-core";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const extensionDir = path.join(rootDir, "extension");
const localPlaywrightDir = path.join(
  process.env.LOCALAPPDATA || "",
  "ms-playwright"
);
const bundledChromiumCandidates = existsSync(localPlaywrightDir)
  ? readdirSync(localPlaywrightDir)
      .filter((name) => name.startsWith("chromium-"))
      .flatMap((name) => [
        path.join(localPlaywrightDir, name, "chrome-win", "chrome.exe"),
        path.join(localPlaywrightDir, name, "chrome-win64", "chrome.exe")
      ])
  : [];
const chromeCandidates = [
  process.env.CHROME_PATH,
  ...bundledChromiumCandidates,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
].filter(Boolean);
const executablePath = chromeCandidates.find((candidate) => existsSync(candidate));

if (!executablePath) {
  console.log("SKIP scan E2E: Chromium executable not found.");
  process.exit(0);
}

const profileDir = await mkdtemp(path.join(os.tmpdir(), "zhivault-e2e-"));
let context;

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

try {
  context = await chromium.launchPersistentContext(profileDir, {
    executablePath,
    headless: (process.env.ZHIVAULT_UI_HEADLESS || process.env.ZHIHUB_UI_HEADLESS) === "1",
    viewport: { width: 400, height: 860 },
    args: [
      `--disable-extensions-except=${extensionDir}`,
      `--load-extension=${extensionDir}`,
      "--no-first-run",
      "--window-position=-32000,-32000",
      "--window-size=430,940"
    ]
  });

  let [serviceWorker] = context.serviceWorkers();
  if (!serviceWorker) {
    serviceWorker = await context.waitForEvent("serviceworker", { timeout: 15000 });
  }
  const extensionId = new URL(serviceWorker.url()).host;

  let captchaPending = true;
  let holdAlice = true;
  const aliceRequested = deferred();
  const releaseAlice = deferred();
  const requests = [];

  await context.route("https://www.zhihu.com/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    requests.push(`${url.pathname}${url.search}`);

    if (url.pathname === "/") {
      await route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: "<!doctype html><html><body><h1>Mock Zhihu</h1></body></html>"
      });
      return;
    }

    if (url.pathname === "/api/v4/me") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          data: {
            url_token: "root-user",
            name: "扫描起点",
            headline: "测试账号",
            follower_count: 99
          }
        })
      });
      return;
    }

    if (url.pathname === "/api/v4/members/root-user/followees") {
      if (captchaPending) {
        captchaPending = false;
        await route.fulfill({
          status: 403,
          contentType: "application/json",
          body: JSON.stringify({
            error: {
              code: 40362,
              message: "请完成安全验证"
            }
          })
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          data: [
            { url_token: "alice", name: "甲", follower_count: 120 },
            { url_token: "bob", name: "乙", follower_count: 80 }
          ],
          paging: { is_end: true, totals: 2 }
        })
      });
      return;
    }

    if (url.pathname === "/api/v4/members/alice/followees") {
      if (holdAlice) {
        holdAlice = false;
        aliceRequested.resolve();
        await releaseAlice.promise;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          data: [{ url_token: "carol", name: "共同目标", follower_count: 500 }],
          paging: { is_end: true, totals: 1 }
        })
      });
      return;
    }

    if (url.pathname === "/api/v4/members/bob/followees") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          data: [
            { url_token: "carol", name: "共同目标", follower_count: 500 },
            { url_token: "dave", name: "单向候选", follower_count: 50 }
          ],
          paging: { is_end: true, totals: 2 }
        })
      });
      return;
    }

    await route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ error: { message: "mock not found" } })
    });
  });

  const zhihuPage = await context.newPage();
  await zhihuPage.goto("https://www.zhihu.com/", { waitUntil: "domcontentloaded" });

  const panel = await context.newPage();
  // Shorten scheduler timers only for this E2E run; payload and state transitions stay real.
  await panel.addInitScript(() => {
    const nativeSetTimeout = window.setTimeout.bind(window);
    window.setTimeout = (callback, _delay, ...args) =>
      nativeSetTimeout(callback, 20, ...args);
  });
  const pageErrors = [];
  panel.on("pageerror", (error) => pageErrors.push(error.message));
  panel.on("console", (message) => {
    if (message.type() === "error") {
      pageErrors.push(`${message.text()} @ ${message.location().url || "unknown"}`);
    }
  });

  await panel.goto(`chrome-extension://${extensionId}/sidepanel/index.html`, {
    waitUntil: "domcontentloaded"
  });
  await panel.waitForSelector("#primaryBtn");
  await panel.click("#primaryBtn");

  await panel.waitForFunction(
    () => document.querySelector("#stateBadge")?.textContent === "待验证"
  );
  assert.equal(await panel.locator("#captchaBanner").isVisible(), true);
  assert.equal(
    requests.filter((item) => item.startsWith("/api/v4/members/root-user/followees")).length,
    1
  );

  await panel.click("#captchaContinueBtn");
  await aliceRequested.promise;
  await panel.waitForFunction(
    () => document.querySelector("#stateBadge")?.textContent === "遍历二级"
  );

  await panel.click("#pauseBtn");
  await panel.waitForFunction(
    () => document.querySelector("#stateBadge")?.textContent === "已暂停"
  );
  releaseAlice.resolve();

  await panel.waitForTimeout(120);
  assert.equal(await panel.locator("#stateBadge").textContent(), "已暂停");
  const pausedSnapshot = await panel.evaluate(async () => {
    const db = await import("../utils/db.js");
    return {
      tasks: await db.getTasks(),
      edges: await db.getEdges()
    };
  });
  assert.equal(
    pausedSnapshot.tasks.find((task) => task.url_token === "alice").offset,
    0
  );
  assert.equal(
    pausedSnapshot.tasks.find((task) => task.url_token === "alice").status,
    "in_progress"
  );
  assert.equal(
    pausedSnapshot.edges.filter((edge) => edge.from_token === "alice").length,
    0
  );

  await panel.click("#primaryBtn");
  await panel.waitForFunction(
    () => document.querySelector("#stateBadge")?.textContent === "已完成"
  );
  await panel.waitForSelector(".ranking-row");

  const result = await panel.evaluate(async () => {
    const db = await import("../utils/db.js");
    return {
      tasks: await db.getTasks(),
      edges: await db.getEdges(),
      summary: document.querySelector("#rankingSummary").textContent,
      firstRow: document.querySelector(".ranking-row")?.textContent || ""
    };
  });
  assert.equal(result.tasks.find((task) => task.url_token === "alice").status, "done");
  assert.equal(result.tasks.find((task) => task.url_token === "bob").status, "done");
  assert.equal(result.tasks.find((task) => task.url_token === "alice").offset, 1);
  assert.equal(result.tasks.find((task) => task.url_token === "bob").offset, 2);
  assert.equal(result.edges.filter((edge) => edge.from_token === "alice").length, 1);
  assert.equal(result.edges.filter((edge) => edge.from_token === "bob").length, 2);
  assert.match(result.summary, /筛选 1 · 全部 2/);
  assert.match(result.firstRow, /共同目标/);

  const rootFolloweeRequests = requests.filter((item) =>
    item.startsWith("/api/v4/members/root-user/followees")
  );
  const aliceFolloweeRequests = requests.filter((item) =>
    item.startsWith("/api/v4/members/alice/followees")
  );
  assert.equal(rootFolloweeRequests.length, 2);
  assert.equal(aliceFolloweeRequests.length, 2);
  assert.deepEqual(pageErrors, []);

  console.log("Scan E2E passed: captcha, pause, resume and aggregation verified.");
} finally {
  if (context) await context.close();
  await rm(profileDir, { recursive: true, force: true });
}
