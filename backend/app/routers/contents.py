from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..database import get_session
from ..models import Author, Comment, Content
from ..schemas import ContentBatchPatch, ContentPatch
from ..services.cleaner import clean_content
from ..services.query import apply_content_filters
from ..utils import normalize_zhihu_content_url, utc_now


router = APIRouter(prefix="/api/contents", tags=["contents"])


def _tags(value: str | None) -> list[str]:
    try:
        parsed = json.loads(value or "[]")
        return [str(item) for item in parsed] if isinstance(parsed, list) else []
    except Exception:
        return []


def serialize_content(content: Content) -> dict[str, Any]:
    return {
        "uid": content.uid,
        "author_token": content.author_token,
        "author_name": getattr(content, "_author_name", content.author_token),
        "type": content.type,
        "title": content.title,
        "plain_text_len": content.plain_text_len,
        "voteup_count": content.voteup_count,
        "comment_count": content.comment_count,
        "comments_synced": bool(content.comments_synced),
        "is_paywalled": bool(content.is_paywalled),
        "url": normalize_zhihu_content_url(content.url),
        "created_time": content.created_time,
        "updated_time": content.updated_time,
        "ai_status": content.ai_status,
        "ai_keep": None if content.ai_keep is None else bool(content.ai_keep),
        "ai_score": content.ai_score,
        "ai_category": content.ai_category,
        "ai_tags": _tags(content.ai_tags),
        "ai_summary": content.ai_summary,
        "ai_error": content.ai_error,
        "ai_processed_at": content.ai_processed_at,
        "is_trashed": bool(content.is_trashed),
        "ingested_at": content.ingested_at,
    }


@router.get("/stats")
async def get_content_stats(
    session: AsyncSession = Depends(get_session),
):
    total = (await session.execute(select(func.count(Content.uid)))).scalar_one() or 0
    active = (
        await session.execute(
            select(func.count(Content.uid)).where(Content.is_trashed == 0)
        )
    ).scalar_one() or 0
    paywalled = (
        await session.execute(
            select(func.count(Content.uid)).where(Content.is_trashed == 0, Content.is_paywalled == 1)
        )
    ).scalar_one() or 0
    comments_synced = (
        await session.execute(
            select(func.count(Content.uid)).where(Content.is_trashed == 0, Content.comments_synced == 1)
        )
    ).scalar_one() or 0
    kept_count = (
        await session.execute(
            select(func.count(Content.uid)).where(Content.is_trashed == 0, Content.ai_keep == 1)
        )
    ).scalar_one() or 0
    avg_score_raw = (
        await session.execute(
            select(func.avg(Content.ai_score)).where(
                Content.is_trashed == 0, Content.ai_score.is_not(None)
            )
        )
    ).scalar_one()
    type_rows = (
        await session.execute(
            select(Content.type, func.count(Content.uid))
            .where(Content.is_trashed == 0)
            .group_by(Content.type)
        )
    ).all()
    status_rows = (
        await session.execute(
            select(Content.ai_status, func.count(Content.uid))
            .where(Content.is_trashed == 0)
            .group_by(Content.ai_status)
        )
    ).all()
    return {
        "total": int(total),
        "active": int(active),
        "trashed": int(total - active),
        "paywalled": int(paywalled),
        "comments_synced": int(comments_synced),
        "kept_count": int(kept_count),
        "avg_score": round(float(avg_score_raw), 2) if avg_score_raw is not None else None,
        "by_type": {str(k): int(v) for k, v in type_rows},
        "by_ai_status": {str(k): int(v) for k, v in status_rows},
    }


@router.post("/batch")
async def batch_patch_contents(
    payload: ContentBatchPatch,
    session: AsyncSession = Depends(get_session),
):
    data = payload.model_dump(exclude_unset=True)
    data.pop("uids", None)
    if not data:
        raise HTTPException(status_code=400, detail="请至少指定一个要批量更新的字段")
    rows = (
        await session.execute(select(Content).where(Content.uid.in_(payload.uids)))
    ).scalars().all()
    now = utc_now()
    for content in rows:
        if "ai_category" in data:
            content.ai_category = data["ai_category"]
        if "ai_keep" in data and data["ai_keep"] is not None:
            content.ai_keep = 1 if bool(data["ai_keep"]) else 0
        if "is_trashed" in data and data["is_trashed"] is not None:
            content.is_trashed = 1 if bool(data["is_trashed"]) else 0
        content.updated_time = content.updated_time or now
    await session.commit()
    return {"ok": True, "updated": len(rows)}


@router.get("/authors")
async def list_content_authors(
    session: AsyncSession = Depends(get_session),
):
    count_rows = (
        await session.execute(
            select(Content.author_token, func.count(Content.uid))
            .where(Content.is_trashed == 0)
            .group_by(Content.author_token)
            .order_by(func.count(Content.uid).desc())
        )
    ).all()
    tokens = [token for token, _ in count_rows]
    authors = {
        row.url_token: row
        for row in (
            await session.execute(
                select(Author).where(Author.url_token.in_(tokens))
            )
        ).scalars().all()
    } if tokens else {}
    return {
        "items": [
            {
                "url_token": token,
                "name": authors.get(token).name if authors.get(token) else token,
                "headline": authors.get(token).headline if authors.get(token) else "",
                "is_l1_following": bool(
                    authors.get(token).is_l1_following
                    if authors.get(token)
                    else 0
                ),
                "content_count": int(count),
            }
            for token, count in count_rows
        ]
    }


@router.get("/categories")
async def list_content_categories(
    session: AsyncSession = Depends(get_session),
):
    rows = (
        await session.execute(
            select(Content.ai_category, func.count(Content.uid))
            .where(
                Content.is_trashed == 0,
                Content.ai_category.is_not(None),
                Content.ai_category != "",
            )
            .group_by(Content.ai_category)
            .order_by(func.count(Content.uid).desc())
        )
    ).all()
    return {
        "items": [
            {"name": str(name), "content_count": int(count)}
            for name, count in rows
        ]
    }


@router.get("")
async def list_contents(
    author_token: str = "",
    type: str = "",
    ai_category: str = "",
    ai_status: str = "",
    min_score: int = Query(0, ge=0, le=10),
    min_text_len: int = Query(0, ge=0),
    min_voteups: int = Query(0, ge=0),
    min_comments: int = Query(0, ge=0),
    ai_keep: bool | None = Query(None),
    hide_paywalled: bool = False,
    is_trashed: bool = False,
    q: str = "",
    sort: str = Query("score"),
    page: int = Query(1, ge=1),
    page_size: int = Query(30, ge=1, le=200),
    session: AsyncSession = Depends(get_session),
):
    statement = apply_content_filters(
        select(Content),
        author_token=author_token,
        content_type=type,
        ai_category=ai_category,
        ai_status=ai_status,
        min_score=min_score,
        min_text_len=min_text_len,
        min_voteups=min_voteups,
        min_comments=min_comments,
        ai_keep=ai_keep,
        hide_paywalled=hide_paywalled,
        is_trashed=is_trashed,
        q=q,
    )
    count_statement = apply_content_filters(
        select(func.count()).select_from(Content),
        author_token=author_token,
        content_type=type,
        ai_category=ai_category,
        ai_status=ai_status,
        min_score=min_score,
        min_text_len=min_text_len,
        min_voteups=min_voteups,
        min_comments=min_comments,
        ai_keep=ai_keep,
        hide_paywalled=hide_paywalled,
        is_trashed=is_trashed,
        q=q,
    )
    total = int((await session.execute(count_statement)).scalar_one())
    if sort == "latest":
        statement = statement.order_by(Content.ingested_at.desc())
    elif sort == "votes":
        statement = statement.order_by(Content.voteup_count.desc())
    elif sort == "comments":
        statement = statement.order_by(Content.comment_count.desc())
    elif sort == "created":
        statement = statement.order_by(Content.created_time.desc())
    else:
        statement = statement.order_by(
            func.coalesce(Content.ai_score, 0).desc(),
            Content.ingested_at.desc(),
        )
    rows = (
        await session.execute(statement.offset((page - 1) * page_size).limit(page_size))
    ).scalars().all()
    author_tokens = {row.author_token for row in rows}
    authors = {}
    if author_tokens:
        authors = {
            row.url_token: row
            for row in (
                await session.execute(select(Author).where(Author.url_token.in_(author_tokens)))
            ).scalars().all()
        }
    items = []
    for row in rows:
        row._author_name = authors.get(row.author_token).name if authors.get(row.author_token) else row.author_token
        items.append(serialize_content(row))
    return {"total": total, "page": page, "page_size": page_size, "items": items}


@router.get("/{uid}")
async def get_content(
    uid: str,
    request: Request,
    session: AsyncSession = Depends(get_session),
):
    content = await session.get(Content, uid)
    if not content:
        raise HTTPException(status_code=404, detail="内容不存在")
    author = await session.get(Author, content.author_token)
    content._author_name = author.name if author else content.author_token
    comments = (
        await session.execute(
            select(Comment)
            .where(Comment.content_uid == uid)
            .order_by(Comment.like_count.desc())
        )
    ).scalars().all()
    proxy_base = f"{str(request.base_url).rstrip('/')}/api/proxy/image"
    return {
        **serialize_content(content),
        "markdown": clean_content(content.raw_content, content.type, proxy_base),
        "comments": [
            {
                "comment_id": item.comment_id,
                "author_name": item.author_name,
                "content": item.content,
                "like_count": item.like_count,
                "created_time": item.created_time,
                "child_comments": json.loads(item.child_comments or "[]"),
            }
            for item in comments
        ],
    }


@router.patch("/{uid}")
async def patch_content(
    uid: str,
    payload: ContentPatch,
    session: AsyncSession = Depends(get_session),
):
    content = await session.get(Content, uid)
    if not content:
        raise HTTPException(status_code=404, detail="内容不存在")
    data = payload.model_dump(exclude_unset=True)
    if "ai_category" in data:
        content.ai_category = data["ai_category"]
    if "ai_keep" in data and data["ai_keep"] is not None:
        content.ai_keep = 1 if bool(data["ai_keep"]) else 0
    if "ai_score" in data:
        content.ai_score = data["ai_score"]
    if "is_trashed" in data and data["is_trashed"] is not None:
        content.is_trashed = 1 if bool(data["is_trashed"]) else 0
    content.updated_time = content.updated_time or utc_now()
    await session.commit()
    await session.refresh(content)
    return serialize_content(content)


@router.delete("/{uid}")
async def delete_content(
    uid: str,
    session: AsyncSession = Depends(get_session),
):
    content = await session.get(Content, uid)
    if not content:
        raise HTTPException(status_code=404, detail="内容不存在")
    await session.execute(delete(Comment).where(Comment.content_uid == uid))
    await session.delete(content)
    await session.commit()
    return {"ok": True, "uid": uid}
