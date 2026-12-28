from __future__ import annotations

from sqlalchemy import Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from .database import Base
from .utils import utc_now


class Author(Base):
    __tablename__ = "zh_author"

    url_token: Mapped[str] = mapped_column(String(160), primary_key=True)
    name: Mapped[str] = mapped_column(String(240), default="")
    headline: Mapped[str] = mapped_column(Text, default="")
    avatar_url: Mapped[str] = mapped_column(Text, default="")
    follower_count: Mapped[int] = mapped_column(Integer, default=0)
    is_l1_following: Mapped[int] = mapped_column(Integer, default=0)
    updated_at: Mapped[str] = mapped_column(String(48), default=utc_now, onupdate=utc_now)


class FollowEdge(Base):
    __tablename__ = "zh_follow_edge"
    __table_args__ = (
        UniqueConstraint("from_token", "to_token", name="uq_follow_edge"),
        Index("idx_follow_to", "to_token"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    from_token: Mapped[str] = mapped_column(String(160), nullable=False)
    to_token: Mapped[str] = mapped_column(String(160), nullable=False)
    created_at: Mapped[str] = mapped_column(String(48), default=utc_now)


class CrawlTask(Base):
    __tablename__ = "zh_crawl_task"
    __table_args__ = (
        Index("idx_task_status", "status"),
        Index("idx_task_author", "url_token"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    url_token: Mapped[str] = mapped_column(String(160), nullable=False)
    author_name: Mapped[str] = mapped_column(String(240), default="")
    mode: Mapped[str] = mapped_column(String(24), default="FULL")
    status: Mapped[str] = mapped_column(String(24), default="PENDING")
    phase: Mapped[str] = mapped_column(String(24), default="ANSWERS")
    next_url: Mapped[str] = mapped_column(Text, default="")
    fetched_count: Mapped[int] = mapped_column(Integer, default=0)
    error_msg: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[str] = mapped_column(String(48), default=utc_now)
    updated_at: Mapped[str] = mapped_column(String(48), default=utc_now, onupdate=utc_now)


class Content(Base):
    __tablename__ = "zh_content"
    __table_args__ = (
        Index("idx_content_author", "author_token", "type"),
        Index("idx_content_ai", "ai_status", "ai_keep", "ai_score", "ai_category"),
        Index("idx_content_comments", "author_token", "comments_synced", "comment_count"),
    )

    uid: Mapped[str] = mapped_column(String(180), primary_key=True)
    author_token: Mapped[str] = mapped_column(String(160), nullable=False)
    type: Mapped[str] = mapped_column(String(24), nullable=False)
    title: Mapped[str] = mapped_column(Text, default="")
    raw_content: Mapped[str] = mapped_column(Text, nullable=False, default="")
    plain_text_len: Mapped[int] = mapped_column(Integer, default=0)
    voteup_count: Mapped[int] = mapped_column(Integer, default=0)
    comment_count: Mapped[int] = mapped_column(Integer, default=0)
    comments_synced: Mapped[int] = mapped_column(Integer, default=0)
    is_paywalled: Mapped[int] = mapped_column(Integer, default=0)
    url: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_time: Mapped[str] = mapped_column(String(64), default="")
    updated_time: Mapped[str] = mapped_column(String(64), default="")
    ai_status: Mapped[str] = mapped_column(String(24), default="PENDING")
    ai_keep: Mapped[int | None] = mapped_column(Integer, nullable=True)
    ai_score: Mapped[int | None] = mapped_column(Integer, nullable=True)
    ai_category: Mapped[str | None] = mapped_column(String(160), nullable=True)
    ai_tags: Mapped[str] = mapped_column(Text, default="[]")
    ai_summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    ai_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    ai_processed_at: Mapped[str | None] = mapped_column(String(48), nullable=True)
    is_trashed: Mapped[int] = mapped_column(Integer, default=0)
    ingested_at: Mapped[str] = mapped_column(String(48), default=utc_now)


class Comment(Base):
    __tablename__ = "zh_comment"
    __table_args__ = (Index("idx_comment_uid", "content_uid"),)

    comment_id: Mapped[str] = mapped_column(String(180), primary_key=True)
    content_uid: Mapped[str] = mapped_column(String(180), nullable=False)
    author_name: Mapped[str] = mapped_column(String(240), default="")
    content: Mapped[str] = mapped_column(Text, nullable=False, default="")
    like_count: Mapped[int] = mapped_column(Integer, default=0)
    child_comments: Mapped[str] = mapped_column(Text, default="[]")
    created_time: Mapped[str] = mapped_column(String(64), default="")


class SysConfig(Base):
    __tablename__ = "sys_config"

    config_key: Mapped[str] = mapped_column(String(160), primary_key=True)
    config_value: Mapped[str] = mapped_column(Text, nullable=False, default="")
    updated_at: Mapped[str] = mapped_column(String(48), default=utc_now, onupdate=utc_now)
