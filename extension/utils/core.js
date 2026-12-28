const PROFILE_ORIGIN = "https://www.zhihu.com";

export function parseRootToken(input) {
  const raw = String(input || "").trim();
  if (!raw) return "";

  let candidate = raw;
  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      if (!/(^|\.)zhihu\.com$/i.test(parsed.hostname)) return "";
      const match = parsed.pathname.match(/\/(?:people|org)\/([^/?#]+)/i);
      if (!match) return "";
      candidate = match[1];
    } catch {
      return "";
    }
  } else if (/^(?:www\.)?zhihu\.com\//i.test(raw)) {
    try {
      const parsed = new URL(`https://${raw}`);
      const match = parsed.pathname.match(/\/(?:people|org)\/([^/?#]+)/i);
      if (!match) return "";
      candidate = match[1];
    } catch {
      return "";
    }
  } else {
    candidate = raw.replace(/^@/, "");
  }

  try {
    candidate = decodeURIComponent(candidate);
  } catch {
    return "";
  }

  candidate = candidate.trim();
  if (!candidate || candidate.length > 120 || /[/?#\s]/.test(candidate)) return "";
  return candidate;
}

export function profileUrl(token) {
  return `${PROFILE_ORIGIN}/people/${encodeURIComponent(token)}`;
}

export function aggregateCoFollows({ edges, users, tasks, rootToken }) {
  const userMap = new Map(users.map((user) => [user.url_token, user]));
  const l1Set = new Set(tasks.map((task) => task.url_token));
  if (rootToken) l1Set.add(rootToken);

  const grouped = new Map();

  for (const edge of edges) {
    if (!edge?.from_token || !edge?.to_token) continue;
    if (edge.from_token === rootToken) continue;
    if (edge.from_token === edge.to_token) continue;

    let row = grouped.get(edge.to_token);
    if (!row) {
      row = {
        url_token: edge.to_token,
        coFollowCount: 0,
        followedByTokens: []
      };
      grouped.set(edge.to_token, row);
    }
    row.coFollowCount += 1;
    row.followedByTokens.push(edge.from_token);
  }

  const rows = [];
  for (const row of grouped.values()) {
    const user = userMap.get(row.url_token) || {};
    const followedBy = row.followedByTokens.map(
      (token) => userMap.get(token)?.name || token
    );

    rows.push({
      ...row,
      name: user.name || row.url_token,
      headline: user.headline || "",
      follower_count: Number(user.follower_count) || 0,
      followedBy,
      isFollowed: l1Set.has(row.url_token)
    });
  }

  rows.sort((a, b) => {
    if (b.coFollowCount !== a.coFollowCount) return b.coFollowCount - a.coFollowCount;
    if (b.follower_count !== a.follower_count) return b.follower_count - a.follower_count;
    return a.name.localeCompare(b.name, "zh-CN");
  });

  return rows;
}

export function filterRanking(rows, filters = {}) {
  const query = String(filters.query || "").trim().toLocaleLowerCase("zh-CN");
  const minCoFollow = Math.max(1, Number(filters.minCoFollow) || 1);
  const excludeFollowed = filters.excludeFollowed !== false;

  return rows.filter((row) => {
    if (excludeFollowed && row.isFollowed) return false;
    if (row.coFollowCount < minCoFollow) return false;
    if (!query) return true;

    return (
      row.name.toLocaleLowerCase("zh-CN").includes(query) ||
      row.url_token.toLocaleLowerCase("zh-CN").includes(query) ||
      String(row.headline || "").toLocaleLowerCase("zh-CN").includes(query)
    );
  });
}

function csvCell(value) {
  const text = value == null ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function rankingToCsv(rows) {
  const header = [
    "排名",
    "昵称",
    "url_token",
    "共同关注数",
    "关注者数",
    "简介",
    "主页",
    "共同关注者"
  ];

  const lines = rows.map((row, index) =>
    [
      index + 1,
      row.name,
      row.url_token,
      row.coFollowCount,
      row.follower_count,
      row.headline,
      profileUrl(row.url_token),
      row.followedBy.join("；")
    ]
      .map(csvCell)
      .join(",")
  );

  return `\uFEFF${[header.join(","), ...lines].join("\r\n")}`;
}

export function buildJsonExport({ rows, rootToken, rootName, filters }) {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      source: "知网扫描",
      root: rootToken ? { url_token: rootToken, name: rootName || rootToken } : null,
      filters,
      total: rows.length,
      results: rows.map((row, index) => ({
        rank: index + 1,
        name: row.name,
        url_token: row.url_token,
        profile_url: profileUrl(row.url_token),
        co_follow_count: row.coFollowCount,
        follower_count: row.follower_count,
        headline: row.headline,
        is_followed: row.isFollowed,
        followed_by: row.followedBy
      }))
    },
    null,
    2
  );
}

export function calculateProgress(scanner, counts) {
  if (scanner.state === "DONE") return 100;
  if (scanner.state === "IDLE") return 0;

  const stage1 = scanner.stage1 || {};
  const expected = Math.max(Number(stage1.totalExpected) || 0, Number(counts.total) || 0, 1);
  const fetched = Math.min(Number(stage1.fetched) || 0, expected);
  const stage1Ratio = stage1.isEnd ? 1 : fetched / expected;
  const stage2Ratio = counts.total > 0 ? counts.completed / counts.total : 0;
  return Math.max(0, Math.min(100, Math.round(stage1Ratio * 15 + stage2Ratio * 85)));
}

export function formatNumber(value) {
  return new Intl.NumberFormat("zh-CN").format(Number(value) || 0);
}

export function formatCompactNumber(value) {
  const number = Number(value) || 0;
  if (number >= 10000) return `${(number / 10000).toFixed(number >= 100000 ? 0 : 1)} 万`;
  return formatNumber(number);
}

export function formatClock(timestamp) {
  if (!timestamp) return "";
  return new Date(timestamp).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  });
}

export function formatDateTime(timestamp) {
  if (!timestamp) return "";
  return new Date(timestamp).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  });
}

export function formatDuration(ms) {
  const seconds = Math.max(0, Math.ceil(Number(ms) / 1000));
  const minutes = Math.floor(seconds / 60);
  const remain = seconds % 60;
  return minutes > 0 ? `${minutes}分${String(remain).padStart(2, "0")}秒` : `${remain}秒`;
}

export function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

export function initialFor(name, fallback = "?") {
  const text = String(name || fallback).trim();
  return Array.from(text)[0]?.toUpperCase() || "?";
}

export function avatarTone(token) {
  const text = String(token || "");
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) >>> 0;
  }
  return hash % 6;
}

export function dateStamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours()
  )}${pad(date.getMinutes())}`;
}
