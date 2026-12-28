from __future__ import annotations

from collections import defaultdict
from typing import Literal

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..database import get_session
from ..models import Author, FollowEdge


router = APIRouter(prefix="/api/radar", tags=["radar"])


@router.get("/sources")
async def radar_sources(
    session: AsyncSession = Depends(get_session),
):
    counts = (
        await session.execute(
            select(FollowEdge.from_token, func.count(FollowEdge.to_token))
            .where(FollowEdge.from_token != FollowEdge.to_token)
            .group_by(FollowEdge.from_token)
            .order_by(func.count(FollowEdge.to_token).desc())
        )
    ).all()
    tokens = [token for token, _ in counts]
    authors = {
        row.url_token: row
        for row in (
            await session.execute(select(Author).where(Author.url_token.in_(tokens)))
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
                "following_count": int(count),
            }
            for token, count in counts
        ]
    }


@router.get("/ranking")
async def radar_ranking(
    exclude_l1: bool = Query(True),
    search: str = Query(""),
    source_token: str = Query(""),
    min_co_follow: int = Query(0, ge=0),
    min_followers: int = Query(0, ge=0),
    sort: Literal["co_follow", "followers", "name"] = Query("co_follow"),
    page: int = Query(1, ge=1),
    page_size: int = Query(30, ge=1, le=200),
    session: AsyncSession = Depends(get_session),
):
    authors = {
        row.url_token: row
        for row in (await session.execute(select(Author))).scalars().all()
    }
    edge_statement = select(FollowEdge)
    if source_token.strip():
        edge_statement = edge_statement.where(
            FollowEdge.from_token == source_token.strip()
        )
    edges = (await session.execute(edge_statement)).scalars().all()
    grouped: dict[str, list[str]] = defaultdict(list)
    for edge in edges:
        if edge.from_token != edge.to_token:
            grouped[edge.to_token].append(edge.from_token)

    keyword = search.strip().lower()
    rows = []
    for token, followers in grouped.items():
        author = authors.get(token)
        if not author:
            continue
        if exclude_l1 and author.is_l1_following:
            continue
        unique_sources = sorted(set(followers))
        if len(unique_sources) < min_co_follow:
            continue
        if int(author.follower_count or 0) < min_followers:
            continue
        if keyword and keyword not in (
            f"{author.name} {author.headline} {author.url_token}".lower()
        ):
            continue
        followed_by = [
            {
                "url_token": source,
                "name": authors.get(source).name if authors.get(source) else source,
            }
            for source in unique_sources
        ]
        rows.append(
            {
                "url_token": author.url_token,
                "name": author.name or author.url_token,
                "headline": author.headline,
                "avatar_url": author.avatar_url,
                "follower_count": int(author.follower_count or 0),
                "is_l1_following": bool(author.is_l1_following),
                "co_follow_count": len(followed_by),
                "followed_by": followed_by,
            }
        )
    if sort == "followers":
        rows.sort(key=lambda item: (-item["follower_count"], item["name"].casefold()))
    elif sort == "name":
        rows.sort(key=lambda item: item["name"].casefold())
    else:
        rows.sort(
            key=lambda item: (
                -int(item["co_follow_count"]),
                -int(item["follower_count"]),
                item["name"],
            )
        )
    total = len(rows)
    start = (page - 1) * page_size
    return {
        "total": total,
        "page": page,
        "page_size": page_size,
        "items": rows[start : start + page_size],
    }
