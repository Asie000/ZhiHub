from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..database import get_session
from ..models import Author, CrawlTask, Content
from ..schemas import TaskCheckpoint, TaskCreate, TaskOut
from ..utils import parse_author_token, utc_now


router = APIRouter(prefix="/api/tasks", tags=["tasks"])


@router.get("/next", response_model=TaskOut | None)
async def next_task(session: AsyncSession = Depends(get_session)):
    task = (
        await session.execute(
            select(CrawlTask)
            .where(CrawlTask.status == "RUNNING")
            .order_by(CrawlTask.updated_at.asc())
            .limit(1)
        )
    ).scalar_one_or_none()
    if not task:
        task = (
            await session.execute(
                select(CrawlTask)
                .where(CrawlTask.status == "PENDING")
                .order_by(CrawlTask.created_at.asc())
                .limit(1)
            )
        ).scalar_one_or_none()
    if not task:
        return None
    if task.status != "RUNNING":
        task.status = "RUNNING"
        task.updated_at = utc_now()
        await session.commit()
        await session.refresh(task)
    return task


@router.get("", response_model=list[TaskOut])
async def list_tasks(session: AsyncSession = Depends(get_session)):
    rows = (
        await session.execute(select(CrawlTask).order_by(CrawlTask.created_at.desc()))
    ).scalars().all()
    return list(rows)


@router.post("", response_model=TaskOut)
async def create_task(
    payload: TaskCreate,
    session: AsyncSession = Depends(get_session),
):
    token = parse_author_token(payload.target)
    if not token:
        raise HTTPException(status_code=422, detail="无法识别知乎主页链接或 url_token")

    existing = (
        await session.execute(
            select(CrawlTask)
            .where(
                CrawlTask.url_token == token,
                CrawlTask.mode == payload.mode,
                CrawlTask.status.in_(["PENDING", "RUNNING", "PAUSED"]),
            )
            .order_by(CrawlTask.created_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    if existing:
        return existing

    author = await session.get(Author, token)
    if not author:
        author = Author(url_token=token, name=token)
        session.add(author)
    task = CrawlTask(
        url_token=token,
        author_name=author.name or token,
        mode=payload.mode,
        status="PENDING",
        phase="ANSWERS",
    )
    session.add(task)
    await session.commit()
    await session.refresh(task)
    return task


@router.patch("/{task_id}/checkpoint", response_model=TaskOut)
async def checkpoint_task(
    task_id: int,
    payload: TaskCheckpoint,
    session: AsyncSession = Depends(get_session),
):
    task = await session.get(CrawlTask, task_id)
    if not task:
        raise HTTPException(status_code=404, detail="采集任务不存在")
    data = payload.model_dump(exclude_unset=True)
    for key, value in data.items():
        if value is not None:
            setattr(task, key, value)
    task.updated_at = utc_now()
    await session.commit()
    await session.refresh(task)
    return task


@router.get("/{task_id}/pending-comments")
async def pending_comments(
    task_id: int,
    session: AsyncSession = Depends(get_session),
):
    task = await session.get(CrawlTask, task_id)
    if not task:
        raise HTTPException(status_code=404, detail="采集任务不存在")
    rows = (
        await session.execute(
            select(Content)
            .where(
                Content.author_token == task.url_token,
                Content.comments_synced == 0,
                Content.comment_count > 0,
                Content.is_trashed == 0,
            )
            .order_by(Content.voteup_count.desc())
            .limit(50)
        )
    ).scalars().all()
    result = []
    for content in rows:
        source_id = content.uid.split("_", 1)[-1]
        result.append(
            {
                "uid": content.uid,
                "type": content.type.lower(),
                "source_id": source_id,
            }
        )
    return result
