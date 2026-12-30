export type PageResult<T> = {
  total: number;
  page: number;
  page_size: number;
  items: T[];
};

export type RadarAuthor = {
  url_token: string;
  name: string;
  headline: string;
  avatar_url: string;
  follower_count: number;
  is_l1_following: boolean;
  co_follow_count: number;
  followed_by: { url_token: string; name: string }[];
};

export type RadarSource = {
  url_token: string;
  name: string;
  headline: string;
  is_l1_following: boolean;
  following_count: number;
};

export type ContentAuthor = {
  url_token: string;
  name: string;
  headline: string;
  is_l1_following: boolean;
  content_count: number;
};

export type ContentStats = {
  total: number;
  active: number;
  trashed: number;
  paywalled: number;
  comments_synced: number;
  kept_count: number;
  avg_score: number | null;
  by_type: Record<string, number>;
  by_ai_status: Record<string, number>;
};

export type ContentCategory = {
  name: string;
  content_count: number;
};

export type CrawlTask = {
  id: number;
  url_token: string;
  author_name: string;
  mode: "FULL" | "INCREMENTAL";
  status: "PENDING" | "RUNNING" | "PAUSED" | "DONE" | "FAILED";
  phase: "ANSWERS" | "ARTICLES" | "PINS" | "COMMENTS" | "DONE";
  next_url: string;
  fetched_count: number;
  error_msg: string;
  created_at: string;
  updated_at: string;
};

export type ContentItem = {
  uid: string;
  author_token: string;
  author_name: string;
  type: "ANSWER" | "ARTICLE" | "PIN";
  title: string;
  plain_text_len: number;
  voteup_count: number;
  comment_count: number;
  comments_synced: boolean;
  is_paywalled: boolean;
  url: string;
  created_time: string;
  updated_time: string;
  ai_status: "PENDING" | "SKIPPED" | "DONE" | "FAILED";
  ai_keep: boolean | null;
  ai_score: number | null;
  ai_category: string | null;
  ai_tags: string[];
  ai_summary: string | null;
  ai_error: string | null;
  ai_processed_at: string | null;
  is_trashed: boolean;
  ingested_at: string;
};

export type ContentDetail = ContentItem & {
  markdown: string;
  comments: {
    comment_id: string;
    author_name: string;
    content: string;
    like_count: number;
    created_time: string;
    child_comments: unknown[];
  }[];
};

export type AIConfig = {
  base_url: string;
  api_key: string;
  has_api_key: boolean;
  model: string;
  categories: string[];
  filter_prompt: string;
  min_text_len: number;
  min_voteups: number;
  concurrency: number;
  reasoning_effort: "off" | "low" | "medium" | "high";
};

export type AIModelsResult = {
  models: string[];
  count: number;
};

export type AIStatus = {
  running: boolean;
  pending: number;
  done: number;
  skipped: number;
  failed: number;
};

export type AIRecentItem = {
  uid: string;
  title: string;
  type: "ANSWER" | "ARTICLE" | "PIN";
  author_token: string;
  author_name: string;
  ai_status: "DONE" | "SKIPPED" | "FAILED";
  ai_keep: boolean | null;
  ai_score: number | null;
  ai_category: string | null;
  ai_tags: string[];
  ai_summary: string | null;
  ai_error: string | null;
  ai_processed_at: string | null;
  ingested_at: string;
};

export type TokenEstimate = {
  eligible_count: number;
  truncated_chars: number;
  estimated_input_tokens: number;
  estimated_seconds: number;
};

export type DryRunItem = {
  uid: string;
  title: string;
  ok: boolean;
  result?: {
    keep: boolean;
    category: string;
    tags: string[];
    quality_score: number;
    is_ad_or_fluff: boolean;
    summary: string;
  };
  error?: string;
};

export type ContentFilters = {
  author_token?: string;
  type?: string;
  ai_category?: string;
  ai_status?: string;
  min_score?: number;
  min_text_len?: number;
  min_voteups?: number;
  min_comments?: number;
  ai_keep?: boolean | null;
  hide_paywalled?: boolean;
  is_trashed?: boolean;
  q?: string;
};

export type ExportFilters = ContentFilters & {
  group_by?: "category" | "type";
};
