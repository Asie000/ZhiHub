// 保留历史 IndexedDB 库名以免用户本地扫描缓存数据丢失；新产品名统一为 ZhiVault。
const DB_NAME = "zhihub-scanner";
const DB_VERSION = 2;
const STORES = ["users", "tasks", "edges", "meta", "archive_jobs", "contents"];

let dbPromise = null;

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result), { once: true });
    request.addEventListener("error", () => reject(request.error || new Error("IndexedDB 请求失败")), {
      once: true
    });
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.addEventListener("complete", () => resolve(), { once: true });
    transaction.addEventListener("abort", () => reject(transaction.error || new Error("IndexedDB 事务中止")), {
      once: true
    });
    transaction.addEventListener("error", () => reject(transaction.error || new Error("IndexedDB 事务失败")), {
      once: true
    });
  });
}

export function openDatabase() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.addEventListener("upgradeneeded", () => {
        const db = request.result;

        if (!db.objectStoreNames.contains("users")) {
          db.createObjectStore("users", { keyPath: "url_token" });
        }

        if (!db.objectStoreNames.contains("tasks")) {
          const tasks = db.createObjectStore("tasks", { keyPath: "url_token" });
          tasks.createIndex("status", "status", { unique: false });
          tasks.createIndex("order", "order", { unique: false });
        }

        if (!db.objectStoreNames.contains("edges")) {
          const edges = db.createObjectStore("edges", { keyPath: ["from_token", "to_token"] });
          edges.createIndex("from_token", "from_token", { unique: false });
          edges.createIndex("to_token", "to_token", { unique: false });
        }

        if (!db.objectStoreNames.contains("meta")) {
          db.createObjectStore("meta", { keyPath: "key" });
        }

        if (!db.objectStoreNames.contains("archive_jobs")) {
          db.createObjectStore("archive_jobs", { keyPath: "url_token" });
        }

        if (!db.objectStoreNames.contains("contents")) {
          const contents = db.createObjectStore("contents", { keyPath: "uid" });
          contents.createIndex("url_token", "url_token", { unique: false });
          contents.createIndex("type", "type", { unique: false });
          contents.createIndex("ai_status", "ai_status", { unique: false });
        }
      });

      request.addEventListener("success", () => {
        const db = request.result;
        db.addEventListener("versionchange", () => db.close());
        resolve(db);
      });

      request.addEventListener("error", () => {
        dbPromise = null;
        reject(request.error || new Error("无法打开 IndexedDB"));
      });

      request.addEventListener("blocked", () => {
        console.warn("[知网扫描] IndexedDB 升级被其他扩展页面阻塞");
      });
    });
  }

  return dbPromise;
}

export async function getMeta(key, fallback = null) {
  const db = await openDatabase();
  const store = db.transaction("meta", "readonly").objectStore("meta");
  const record = await requestToPromise(store.get(key));
  return record ? record.value : fallback;
}

export async function setMeta(key, value) {
  const db = await openDatabase();
  const transaction = db.transaction("meta", "readwrite");
  transaction.objectStore("meta").put({ key, value });
  await transactionDone(transaction);
  return value;
}

export async function deleteMeta(key) {
  const db = await openDatabase();
  const transaction = db.transaction("meta", "readwrite");
  transaction.objectStore("meta").delete(key);
  await transactionDone(transaction);
}

export async function putRootUser(rootUser) {
  const db = await openDatabase();
  const transaction = db.transaction("users", "readwrite");
  transaction.objectStore("users").put(rootUser);
  await transactionDone(transaction);
  return rootUser;
}

export async function saveL1Page({ rootToken, items, startOrder }) {
  const db = await openDatabase();
  const transaction = db.transaction(["users", "tasks", "edges"], "readwrite");
  const userStore = transaction.objectStore("users");
  const taskStore = transaction.objectStore("tasks");
  const edgeStore = transaction.objectStore("edges");

  let nextOrder = startOrder;
  let newTasks = 0;
  let newEdges = 0;

  for (const item of items) {
    if (!item?.url_token) continue;

    userStore.put(item);

    const task = await requestToPromise(taskStore.get(item.url_token));
    if (!task) {
      taskStore.put({
        url_token: item.url_token,
        name: item.name,
        status: "pending",
        offset: 0,
        total_expected: 0,
        order: nextOrder,
        error: null,
        updatedAt: Date.now()
      });
      nextOrder += 1;
      newTasks += 1;
    }

    if (rootToken && item.url_token !== rootToken) {
      const edgeKey = [rootToken, item.url_token];
      const existingEdge = await requestToPromise(edgeStore.get(edgeKey));
      if (!existingEdge) newEdges += 1;
      edgeStore.put({
        from_token: rootToken,
        to_token: item.url_token,
        discovered_at: Date.now()
      });
    }
  }

  await transactionDone(transaction);
  return { nextOrder, newTasks, newEdges };
}

export async function saveFolloweesPage({ fromToken, items, offset, isEnd, totalExpected }) {
  const db = await openDatabase();
  const transaction = db.transaction(["users", "tasks", "edges"], "readwrite");
  const userStore = transaction.objectStore("users");
  const taskStore = transaction.objectStore("tasks");
  const edgeStore = transaction.objectStore("edges");

  let newEdges = 0;
  let newUsers = 0;

  for (const item of items) {
    if (!item?.url_token) continue;

    const existingUser = await requestToPromise(userStore.get(item.url_token));
    if (!existingUser) newUsers += 1;
    userStore.put(item);

    if (fromToken && item.url_token !== fromToken) {
      const edgeKey = [fromToken, item.url_token];
      const existingEdge = await requestToPromise(edgeStore.get(edgeKey));
      if (!existingEdge) newEdges += 1;
      edgeStore.put({
        from_token: fromToken,
        to_token: item.url_token,
        discovered_at: Date.now()
      });
    }
  }

  const task = await requestToPromise(taskStore.get(fromToken));
  if (!task) {
    throw new Error(`找不到一级任务：${fromToken}`);
  }

  const nextOffset = offset + items.length;
  const finished = Boolean(isEnd || items.length === 0);
  const updatedTask = {
    ...task,
    offset: finished ? Math.max(nextOffset, Number(totalExpected) || nextOffset) : nextOffset,
    total_expected: Number(totalExpected) || task.total_expected || nextOffset,
    status: finished ? "done" : "in_progress",
    error: null,
    updatedAt: Date.now()
  };
  taskStore.put(updatedTask);

  await transactionDone(transaction);
  return { newEdges, newUsers, task: updatedTask };
}

export async function updateTask(urlToken, patch) {
  const db = await openDatabase();
  const transaction = db.transaction("tasks", "readwrite");
  const store = transaction.objectStore("tasks");
  const task = await requestToPromise(store.get(urlToken));
  if (!task) {
    transaction.abort();
    throw new Error(`找不到一级任务：${urlToken}`);
  }

  const updated = { ...task, ...patch, updatedAt: Date.now() };
  store.put(updated);
  await transactionDone(transaction);
  return updated;
}

export async function chooseNextTask() {
  const db = await openDatabase();
  const store = db.transaction("tasks", "readonly").objectStore("tasks");
  const tasks = await requestToPromise(store.getAll());
  const candidates = tasks
    .filter((task) => task.status === "pending" || task.status === "in_progress")
    .sort((a, b) => {
      if (a.status !== b.status) return a.status === "in_progress" ? -1 : 1;
      return (a.order || 0) - (b.order || 0);
    });
  return candidates[0] || null;
}

export async function getTasks() {
  const db = await openDatabase();
  const store = db.transaction("tasks", "readonly").objectStore("tasks");
  return requestToPromise(store.getAll());
}

export async function getTaskCounts() {
  const tasks = await getTasks();
  return tasks.reduce(
    (counts, task) => {
      counts.total += 1;
      if (Object.hasOwn(counts, task.status)) counts[task.status] += 1;
      if (task.status === "done" || task.status === "skipped") counts.completed += 1;
      return counts;
    },
    { total: 0, pending: 0, in_progress: 0, done: 0, skipped: 0, completed: 0 }
  );
}

export async function getUsers() {
  const db = await openDatabase();
  const store = db.transaction("users", "readonly").objectStore("users");
  return requestToPromise(store.getAll());
}

export async function getEdges() {
  const db = await openDatabase();
  const store = db.transaction("edges", "readonly").objectStore("edges");
  return requestToPromise(store.getAll());
}

export async function getEdgeCount() {
  const db = await openDatabase();
  const store = db.transaction("edges", "readonly").objectStore("edges");
  return requestToPromise(store.count());
}

export async function getArchiveJob(urlToken) {
  const db = await openDatabase();
  const store = db.transaction("archive_jobs", "readonly").objectStore("archive_jobs");
  return requestToPromise(store.get(urlToken));
}

export async function getArchiveJobs() {
  const db = await openDatabase();
  const store = db.transaction("archive_jobs", "readonly").objectStore("archive_jobs");
  const jobs = await requestToPromise(store.getAll());
  return jobs.sort((a, b) => Number(b.updated_at || 0) - Number(a.updated_at || 0));
}

export async function putArchiveJob(job) {
  const db = await openDatabase();
  const transaction = db.transaction("archive_jobs", "readwrite");
  transaction.objectStore("archive_jobs").put(job);
  await transactionDone(transaction);
  return job;
}

export async function updateArchiveJob(urlToken, patch) {
  const db = await openDatabase();
  const transaction = db.transaction("archive_jobs", "readwrite");
  const store = transaction.objectStore("archive_jobs");
  const existing = await requestToPromise(store.get(urlToken));
  if (!existing) {
    transaction.abort();
    throw new Error(`找不到归档任务：${urlToken}`);
  }
  const updated = { ...existing, ...patch, updated_at: Date.now() };
  store.put(updated);
  await transactionDone(transaction);
  return updated;
}

export async function saveArchiveContents(items) {
  const db = await openDatabase();
  const transaction = db.transaction("contents", "readwrite");
  const store = transaction.objectStore("contents");
  let newCount = 0;
  let updatedCount = 0;

  for (const item of items) {
    if (!item?.uid) continue;
    const existing = await requestToPromise(store.get(item.uid));
    if (existing) {
      updatedCount += 1;
      store.put({
        ...item,
        ai_status: existing.ai_status || item.ai_status || "pending",
        ai_result: existing.ai_result ?? item.ai_result ?? null,
        ai_error: existing.ai_error ?? item.ai_error ?? null,
        comments: existing.comments?.length ? existing.comments : item.comments || [],
        comments_done: Boolean(existing.comments_done || item.comments_done),
        created_at: existing.created_at || item.created_at || Date.now()
      });
    } else {
      newCount += 1;
      store.put({
        ...item,
        ai_status: item.ai_status || "pending",
        ai_result: item.ai_result ?? null,
        ai_error: item.ai_error ?? null,
        comments: item.comments || [],
        comments_done: Boolean(item.comments_done),
        created_at: item.created_at || Date.now()
      });
    }
  }

  await transactionDone(transaction);
  return { newCount, updatedCount };
}

export async function getContentsByAuthor(urlToken) {
  const db = await openDatabase();
  const store = db.transaction("contents", "readonly").objectStore("contents");
  return requestToPromise(store.index("url_token").getAll(urlToken));
}

export async function getAllContents() {
  const db = await openDatabase();
  const store = db.transaction("contents", "readonly").objectStore("contents");
  return requestToPromise(store.getAll());
}

export async function getContentByUid(uid) {
  const db = await openDatabase();
  const store = db.transaction("contents", "readonly").objectStore("contents");
  return requestToPromise(store.get(uid));
}

export async function updateContent(uid, patch) {
  const db = await openDatabase();
  const transaction = db.transaction("contents", "readwrite");
  const store = transaction.objectStore("contents");
  const existing = await requestToPromise(store.get(uid));
  if (!existing) {
    transaction.abort();
    throw new Error(`找不到内容：${uid}`);
  }
  const updated = { ...existing, ...patch, updated_at: Date.now() };
  store.put(updated);
  await transactionDone(transaction);
  return updated;
}

export async function updateContentsAi(updates) {
  const db = await openDatabase();
  const transaction = db.transaction("contents", "readwrite");
  const store = transaction.objectStore("contents");
  const updatedItems = [];

  for (const update of updates) {
    if (!update?.uid) continue;
    const existing = await requestToPromise(store.get(update.uid));
    if (!existing) continue;
    const updated = {
      ...existing,
      ai_status: update.ai_status ?? existing.ai_status,
      ai_result: update.ai_result ?? existing.ai_result ?? null,
      ai_error: update.ai_error ?? existing.ai_error ?? null,
      updated_at: Date.now()
    };
    store.put(updated);
    updatedItems.push(updated);
  }

  await transactionDone(transaction);
  return updatedItems;
}

export async function clearDatabase() {
  const db = await openDatabase();
  const transaction = db.transaction(STORES, "readwrite");
  for (const storeName of STORES) {
    transaction.objectStore(storeName).clear();
  }
  await transactionDone(transaction);
}
