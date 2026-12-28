from __future__ import annotations

import json
from typing import Iterable, TypeVar

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from ..database import get_session
from ..models import Author, Comment, Content, FollowEdge
from ..schemas import CommentIngest, ContentIngest, FollowsIngest
from ..services.cleaner import looks_paywalled, plain_text_len
from ..utils import normalize_zhihu_content_url


router = APIRouter(prefix="/api/ingest", tags=["ingest"])

CHUNK_SIZE = 500
T = TypeVar("T")


def _chunks(items: list[T], size: int = CHUNK_SIZE) -> Iterable[list[T]]:
    for start in range(0, len(items), size):
        yield items[start : start + size]


@router.post("/follows")
async def ingest_follows(
    payload: FollowsIngest,
    session: AsyncSession = Depends(get_session),
) -> dict:
    # 先在内存按 token 去重合并，再一次批量查库，避免逐条 session.get（N+1）。
    ordered_tokens: list[str] = []
    merged_authors: dict[str, dict] = {}
    for item in payload.authors:
        token = item.url_token.strip()
        if not token:
            continue
        if token not in merged_authors:
            ordered_tokens.append(token)
            merged_authors[token] = {
                "name": item.name or "",
                "headline": item.headline or "",
                "avatar_url": item.avatar_url or "",
                "follower_count": int(item.follower_count or 0),
                "is_l1_following": 1 if item.is_l1_following else 0,
            }
        else:
            agg = merged_authors[token]
            if item.name:
                agg["name"] = item.name
            if item.headline:
                agg["headline"] = item.headline
            if item.avatar_url:
                agg["avatar_url"] = item.avatar_url
            agg["follower_count"] = max(agg["follower_count"], int(item.follower_count or 0))
            agg["is_l1_following"] = max(agg["is_l1_following"], 1 if item.is_l1_following else 0)

    existing_map: dict[str, Author] = {}
    for chunk in _chunks(ordered_tokens):
        rows = (
            await session.execute(select(Author).where(Author.url_token.in_(chunk)))
        ).scalars().all()
        for row in rows:
            existing_map[row.url_token] = row

    for token in ordered_tokens:
        data = merged_authors[token]
        existing = existing_map.get(token)
        if existing:
            if data["name"]:
                existing.name = data["name"]
            if data["headline"]:
                existing.headline = data["headline"]
            if data["avatar_url"]:
                existing.avatar_url = data["avatar_url"]
            existing.follower_count = max(existing.follower_count or 0, data["follower_count"])
            existing.is_l1_following = max(existing.is_l1_following or 0, data["is_l1_following"])
        else:
            session.add(
                Author(
                    url_token=token,
                    name=data["name"] or token,
                    headline=data["headline"],
                    avatar_url=data["avatar_url"],
                    follower_count=data["follower_count"],
                    is_l1_following=data["is_l1_following"],
                )
            )
    authors_written = len(ordered_tokens)

    unique_edges: list[tuple[str, str]] = []
    seen_edges: set[tuple[str, str]] = set()
    for edge in payload.edges:
        pair = (edge.from_token.strip(), edge.to_token.strip())
        if not pair[0] or not pair[1] or pair[0] == pair[1] or pair in seen_edges:
            continue
        seen_edges.add(pair)
        unique_edges.append(pair)

    edges_written = 0
    for chunk in _chunks(unique_edges):
        values = [{"from_token": source, "to_token": target} for source, target in chunk]
        statement = (
            sqlite_insert(FollowEdge)
            .values(values)
            .on_conflict_do_nothing(index_elements=["from_token", "to_token"])
        )
        result = await session.execute(statement)
        edges_written += int(result.rowcount or 0)

    await session.commit()
    return {
        "authors_written": authors_written,
        "edges_written": edges_written,
    }


@router.post("/contents")
async def ingest_contents(
    payload: ContentIngest,
    session: AsyncSession = Depends(get_session),
) -> dict:
    if not payload.contents:
        return {"inserted_count": 0, "existing_uids": []}

    # 同批次同 uid 去重（后出现的覆盖先出现的字段），保持首次出现顺序。
    deduped: dict[str, object] = {}
    for item in payload.contents:
        deduped[item.uid] = item
    unique_items = list(deduped.values())

    uids = list(deduped.keys())
    existing_map = {}
    for chunk in _chunks(uids):
        rows = (
            await session.execute(select(Content).where(Content.uid.in_(chunk)))
        ).scalars().all()
        for row in rows:
            existing_map[row.uid] = row
    existing_uids = [uid for uid in uids if uid in existing_map]

    author_tokens = sorted({item.author_token.strip() for item in unique_items if item.author_token.strip()})
    authors_by_token: dict[str, Author] = {}
    for chunk in _chunks(author_tokens):
        rows = (
            await session.execute(select(Author).where(Author.url_token.in_(chunk)))
        ).scalars().all()
        for row in rows:
            authors_by_token[row.url_token] = row
    for token in author_tokens:
        if token not in authors_by_token:
            author = Author(url_token=token, name=token)
            session.add(author)
            authors_by_token[token] = author

    inserted = 0
    for item in unique_items:
        author_token = item.author_token.strip()
        existing = existing_map.get(item.uid)
        values = {
            "author_token": author_token,
            "type": item.type,
            "title": item.title,
            "raw_content": item.raw_content,
            "plain_text_len": plain_text_len(item.raw_content, item.type),
            "voteup_count": int(item.voteup_count or 0),
            "comment_count": int(item.comment_count or 0),
            "is_paywalled": 1 if looks_paywalled(item.raw_content) else 0,
            "url": normalize_zhihu_content_url(item.url),
            "created_time": item.created_time,
            "updated_time": item.updated_time,
        }
        if existing:
            for field, value in values.items():
                setattr(existing, field, value)
            continue

        inserted += 1
        session.add(Content(uid=item.uid, **values))

    await session.commit()
    return {"inserted_count": inserted, "existing_uids": existing_uids}


@router.post("/comments")
async def ingest_comments(
    payload: CommentIngest,
    session: AsyncSession = Depends(get_session),
) -> dict:
    if not payload.comments and not payload.synced_uids:
        return {"comments_written": 0, "contents_marked": 0}

    deduped_comments: dict[str, object] = {}
    for item in payload.comments:
        deduped_comments[item.comment_id] = item
    unique_comments = list(deduped_comments.values())

    comment_ids = list(deduped_comments.keys())
    existing_comments: dict[str, Comment] = {}
    for chunk in _chunks(comment_ids):
        rows = (
            await session.execute(select(Comment).where(Comment.comment_id.in_(chunk)))
        ).scalars().all()
        for row in rows:
            existing_comments[row.comment_id] = row

    content_uids: set[str] = {uid for uid in payload.synced_uids if uid}
    for item in unique_comments:
        content_uids.add(item.content_uid)
        child_comments = (
            item.child_comments
            if isinstance(item.child_comments, str)
            else json.dumps(item.child_comments, ensure_ascii=False)
        )
        existing = existing_comments.get(item.comment_id)
        if existing:
            existing.content_uid = item.content_uid
            existing.author_name = item.author_name
            existing.content = item.content
            existing.like_count = int(item.like_count or 0)
            existing.child_comments = child_comments
            existing.created_time = item.created_time
        else:
            comment = Comment(
                comment_id=item.comment_id,
                content_uid=item.content_uid,
                author_name=item.author_name,
                content=item.content,
                like_count=int(item.like_count or 0),
                child_comments=child_comments,
                created_time=item.created_time,
            )
            session.add(comment)
            existing_comments[item.comment_id] = comment

    marked_count = 0
    uid_list = list(content_uids)
    for chunk in _chunks(uid_list):
        contents = (
            await session.execute(select(Content).where(Content.uid.in_(chunk)))
        ).scalars().all()
        for content in contents:
            content.comments_synced = 1
        marked_count += len(contents)

    await session.commit()
    return {"comments_written": len(payload.comments), "contents_marked": marked_count}
