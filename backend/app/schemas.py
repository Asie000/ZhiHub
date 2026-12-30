from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


class AuthorIn(BaseModel):
    url_token: str
    name: str = ""
    headline: str = ""
    avatar_url: str = ""
    follower_count: int = 0
    is_l1_following: bool | int = False


class EdgeIn(BaseModel):
    from_token: str
    to_token: str


class FollowsIngest(BaseModel):
    authors: list[AuthorIn] = Field(default_factory=list)
    edges: list[EdgeIn] = Field(default_factory=list)


class TaskCreate(BaseModel):
    target: str
    mode: Literal["FULL", "INCREMENTAL"] = "FULL"


class TaskCheckpoint(BaseModel):
    status: Literal["PENDING", "RUNNING", "PAUSED", "DONE", "FAILED"] | None = None
    phase: Literal["ANSWERS", "ARTICLES", "PINS", "COMMENTS", "DONE"] | None = None
    next_url: str | None = None
    fetched_count: int | None = None
    error_msg: str | None = None


class TaskOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    url_token: str
    author_name: str
    mode: str
    status: str
    phase: str
    next_url: str
    fetched_count: int
    error_msg: str
    created_at: str
    updated_at: str


class ContentIn(BaseModel):
    uid: str
    author_token: str
    type: Literal["ANSWER", "ARTICLE", "PIN"]
    title: str = ""
    raw_content: str = ""
    voteup_count: int = 0
    comment_count: int = 0
    url: str = ""
    created_time: str = ""
    updated_time: str = ""


class ContentIngest(BaseModel):
    contents: list[ContentIn] = Field(default_factory=list)


class CommentIn(BaseModel):
    comment_id: str
    content_uid: str
    author_name: str = ""
    content: str = ""
    like_count: int = 0
    child_comments: list[Any] | str = Field(default_factory=list)
    created_time: str = ""


class CommentIngest(BaseModel):
    comments: list[CommentIn] = Field(default_factory=list)
    synced_uids: list[str] = Field(default_factory=list)


class ContentPatch(BaseModel):
    ai_category: str | None = None
    ai_keep: bool | int | None = None
    ai_score: int | None = Field(default=None, ge=1, le=10)
    is_trashed: bool | int | None = None


class ContentBatchPatch(BaseModel):
    uids: list[str] = Field(min_length=1, max_length=200)
    ai_category: str | None = None
    ai_keep: bool | int | None = None
    is_trashed: bool | int | None = None


class AIConfig(BaseModel):
    base_url: str = "https://api.openai.com/v1"
    api_key: str = ""
    model: str = "gpt-4o-mini"
    categories: list[str] = Field(
        default_factory=lambda: [
            "软件开发与架构",
            "AI 与大模型",
            "数码与硬件",
            "商业与行业分析",
            "投资与理财",
            "职场与个人成长",
            "社会与公共议题",
            "认知与心理",
            "历史与地缘",
            "科普与自然科学",
            "文学与思想",
            "游戏与泛娱乐",
            "生活与消费指南",
            "法律与维权",
            "其他杂谈",
        ]
    )
    filter_prompt: str = "优先保留有独立观点、事实密度高或方法可复用的内容。"
    min_text_len: int = Field(default=50, ge=0, le=100000)
    min_voteups: int = Field(default=0, ge=0)
    concurrency: int = Field(default=3, ge=1, le=5)
    reasoning_effort: Literal["off", "low", "medium", "high"] = "low"


class AIConfigUpdate(BaseModel):
    base_url: str
    api_key: str = ""
    model: str
    categories: list[str]
    filter_prompt: str = ""
    min_text_len: int = Field(default=50, ge=0)
    min_voteups: int = Field(default=0, ge=0)
    concurrency: int = Field(default=3, ge=1, le=5)
    reasoning_effort: Literal["off", "low", "medium", "high"] = "low"


class AIConnectionInput(BaseModel):
    base_url: str | None = None
    api_key: str | None = None
    model: str | None = None
    reasoning_effort: Literal["off", "low", "medium", "high"] | None = None


class ExportFilters(BaseModel):
    author_token: str = ""
    type: str = ""
    ai_category: str = ""
    ai_status: str = ""
    min_score: int = Field(default=0, ge=0, le=10)
    min_text_len: int = Field(default=0, ge=0)
    min_voteups: int = Field(default=0, ge=0)
    min_comments: int = Field(default=0, ge=0)
    ai_keep: bool | None = None
    hide_paywalled: bool = False
    is_trashed: bool = False
    q: str = ""
    group_by: Literal["category", "type"] = "category"
