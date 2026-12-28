export function normalizeZhihuApiUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) {
    throw new Error("缺少知乎接口 URL");
  }

  const candidate = raw.startsWith("//") ? `https:${raw}` : raw;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error("知乎接口 URL 格式无效");
  }

  if (
    !["http:", "https:"].includes(parsed.protocol) ||
    !/(^|\.)zhihu\.com$/i.test(parsed.hostname)
  ) {
    throw new Error("只允许请求知乎接口");
  }

  // Zhihu pagination responses often return http:// links; HTTPS pages block them.
  parsed.protocol = "https:";
  return parsed.href;
}


const COMMENT_RESOURCES = {
  answer: "answers",
  answers: "answers",
  article: "articles",
  articles: "articles",
  pin: "pins",
  pins: "pins"
};


export function buildZhihuRootCommentUrl(type, sourceId) {
  const resource = COMMENT_RESOURCES[String(type || "").trim().toLowerCase()];
  const id = encodeURIComponent(String(sourceId || "").trim());
  if (!resource || !id) {
    throw new Error("无法生成知乎热评接口地址");
  }
  return (
    `https://www.zhihu.com/api/v4/comment_v5/${resource}/${id}` +
    "/root_comment?order_by=score&limit=20&offset=0"
  );
}


export function buildZhihuContentUrl(type, sourceId, questionId = "") {
  const id = encodeURIComponent(String(sourceId || "").trim());
  if (!id) return "";
  const normalizedType = String(type || "").trim().toUpperCase();
  if (normalizedType === "ANSWER") {
    const qid = encodeURIComponent(String(questionId || "").trim());
    return qid
      ? `https://www.zhihu.com/question/${qid}/answer/${id}`
      : `https://www.zhihu.com/answer/${id}`;
  }
  if (normalizedType === "ARTICLE") {
    return `https://zhuanlan.zhihu.com/p/${id}`;
  }
  if (normalizedType === "PIN") {
    return `https://www.zhihu.com/pin/${id}`;
  }
  return "";
}
