from __future__ import annotations

import json

from fastapi import APIRouter, Body, Depends, HTTPException, Query
from openai import AsyncOpenAI
from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ..database import get_session
from ..models import Author, Comment, Content
from ..schemas import AIConfigUpdate, AIConnectionInput
from ..services.ai_worker import (
    ai_status_counts,
    ai_worker,
    apply_prefilter,
    classify_content,
    create_chat_completion,
    estimate_tokens,
    get_ai_config,
    save_ai_config,
    validate_base_url,
)


router = APIRouter(prefix="/api/ai", tags=["ai"])


def _public_config(config: dict) -> dict:
    public = {key: value for key, value in config.items() if key != "api_key"}
    return {
        **public,
        "api_key": "",
        "has_api_key": bool(config.get("api_key")),
    }


def _merged_connection_config(
    current: dict,
    payload: AIConnectionInput | None,
) -> dict:
    merged = dict(current)
    if payload:
        for key in ("base_url", "model", "reasoning_effort"):
            value = getattr(payload, key)
            if isinstance(value, str) and value.strip():
                merged[key] = value.strip()

    try:
        new_base_url = validate_base_url(
            str(merged.get("base_url") or "https://api.openai.com/v1")
        )
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error

    current_base_url = str(current.get("base_url") or "https://api.openai.com/v1").strip().rstrip("/")
    explicit_base_url = bool(payload and payload.base_url and payload.base_url.strip())
    base_url_changed = explicit_base_url and new_base_url != current_base_url
    new_api_key = (payload.api_key or "").strip() if payload else ""

    merged["base_url"] = new_base_url
    if new_api_key:
        merged["api_key"] = new_api_key
    elif base_url_changed:
        # Base URL 变更但未提供新 Key 时，绝不把数据库里旧 Key 发往新主机
        merged["api_key"] = ""
    elif not str(current.get("api_key") or "").strip():
        merged["api_key"] = ""

    if not str(merged.get("api_key") or "").strip():
        merged["api_key"] = "local-model"
    return merged


def _connection_error(prefix: str, error: Exception) -> HTTPException:
    status = getattr(error, "status_code", None)
    if status in {401, 403}:
        detail = "API Key 无效，或该 Key 没有访问此模型的权限"
    elif status == 404:
        detail = "供应商不支持该接口；请检查 Base URL 是否以 /v1 结尾，或手动填写模型名"
    elif status == 429:
        detail = "请求过于频繁或额度不足，请稍后再试"
    else:
        message = str(error).strip()
        detail = message[:600] if message else "上游服务没有返回错误详情"
    return HTTPException(status_code=502, detail=f"{prefix}：{detail}")


@router.get("/config")
async def read_config(session: AsyncSession = Depends(get_session)):
    return _public_config(await get_ai_config(session))


@router.put("/config")
async def write_config(
    payload: AIConfigUpdate,
    session: AsyncSession = Depends(get_session),
):
    current = await get_ai_config(session)
    values = payload.model_dump()
    try:
        values["base_url"] = validate_base_url(values["base_url"])
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    if not values.get("api_key") and current.get("api_key"):
        values["api_key"] = current["api_key"]
    saved = await save_ai_config(session, values)
    return _public_config(saved)


@router.post("/models")
async def list_models(
    payload: AIConnectionInput | None = Body(default=None),
    session: AsyncSession = Depends(get_session),
):
    config = _merged_connection_config(await get_ai_config(session), payload)
    try:
        async with AsyncOpenAI(
            api_key=str(config["api_key"]),
            base_url=str(config["base_url"]),
            timeout=20,
        ) as client:
            response = await client.models.list()
    except Exception as error:
        raise _connection_error("读取模型列表失败", error) from error

    model_ids = sorted(
        {
            str(item.id).strip()
            for item in response.data
            if getattr(item, "id", None) and str(item.id).strip()
        },
        key=str.casefold,
    )
    return {"models": model_ids, "count": len(model_ids)}


@router.post("/test-connection")
async def test_connection(
    payload: AIConnectionInput | None = Body(default=None),
    session: AsyncSession = Depends(get_session),
):
    config = _merged_connection_config(await get_ai_config(session), payload)
    if not config.get("model"):
        raise HTTPException(status_code=422, detail="请先填写模型名称")
    try:
        async with AsyncOpenAI(
            api_key=str(config["api_key"]),
            base_url=str(config["base_url"]),
            timeout=30,
        ) as client:
            response = await create_chat_completion(
                client,
                config,
                model=config["model"],
                messages=[{"role": "user", "content": "只回复 OK"}],
                temperature=0,
                max_tokens=8,
            )
        text = (response.choices[0].message.content or "").strip()
        return {"ok": True, "message": text or "连接成功"}
    except Exception as error:
        raise _connection_error("模型连接失败", error) from error


@router.get("/estimate")
async def estimate(session: AsyncSession = Depends(get_session)):
    config = await get_ai_config(session)
    return await estimate_tokens(session, config)


@router.post("/dry-run")
async def dry_run(session: AsyncSession = Depends(get_session)):
    config = await get_ai_config(session)
    contents = (
        await session.execute(
            select(Content)
            .where(Content.ai_status == "PENDING", Content.is_trashed == 0)
            .order_by(func.random())
            .limit(5)
        )
    ).scalars().all()
    if not contents:
        raise HTTPException(status_code=404, detail="没有可试跑的待处理内容")

    results = []
    for content in contents:
        comments = (
            await session.execute(
                select(Comment)
                .where(Comment.content_uid == content.uid)
                .order_by(Comment.like_count.desc())
                .limit(3)
            )
        ).scalars().all()
        try:
            result = await classify_content(content, list(comments), config)
            results.append(
                {
                    "uid": content.uid,
                    "title": content.title,
                    "ok": True,
                    "result": result,
                }
            )
        except Exception as error:
            results.append(
                {
                    "uid": content.uid,
                    "title": content.title,
                    "ok": False,
                    "error": str(error),
                }
            )
    return {"items": results}


@router.post("/start")
async def start_ai(session: AsyncSession = Depends(get_session)):
    config = await get_ai_config(session)
    await apply_prefilter(session, config)
    await ai_worker.start()
    return {"running": ai_worker.running, **await ai_status_counts(session)}


@router.post("/pause")
async def pause_ai(session: AsyncSession = Depends(get_session)):
    await ai_worker.pause()
    return {"running": ai_worker.running, **await ai_status_counts(session)}


@router.post("/reset")
async def reset_ai(
    scope: str = "failed",
    session: AsyncSession = Depends(get_session),
):
    if scope not in {"failed", "all"}:
        raise HTTPException(status_code=422, detail="scope 只能是 failed 或 all")
    if ai_worker.active:
        raise HTTPException(status_code=409, detail="AI Worker 正在运行，请先暂停任务再重置")
    condition = Content.ai_status == "FAILED" if scope == "failed" else Content.uid.is_not(None)
    await session.execute(
        update(Content)
        .where(condition)
        .values(
            ai_status="PENDING",
            ai_keep=None,
            ai_score=None,
            ai_category=None,
            ai_tags="[]",
            ai_summary=None,
            ai_error=None,
            ai_processed_at=None,
        )
    )
    await session.commit()
    return await ai_status_counts(session)


@router.get("/status")
async def status(session: AsyncSession = Depends(get_session)):
    return {"running": ai_worker.running, **await ai_status_counts(session)}


@router.get("/recent")
async def recent_results(
    page: int = Query(1, ge=1),
    page_size: int = Query(8, ge=1, le=50),
    ai_category: str = Query(""),
    q: str = Query(""),
    min_score: int = Query(0, ge=0, le=10),
    max_score: int = Query(10, ge=0, le=10),
    session: AsyncSession = Depends(get_session),
):
    conditions = [
        Content.ai_status.in_(["DONE", "SKIPPED", "FAILED"])
    ]
    if ai_category.strip():
        conditions.append(
            Content.ai_category == ai_category.strip()
        )
    if min_score > 0:
        conditions.append(Content.ai_score >= min_score)
    if max_score < 10:
        conditions.append(Content.ai_score <= max_score)
    if q.strip():
        keyword = f"%{q.strip()}%"
        conditions.append(
            or_(
                Content.title.ilike(keyword),
                Content.ai_summary.ilike(keyword),
                Content.uid.ilike(keyword),
                Content.author_token.ilike(keyword),
            )
        )

    total = int(
        (
            await session.execute(
                select(func.count(Content.uid)).where(*conditions)
            )
        ).scalar_one()
    )
    statement = (
        select(Content)
        .where(*conditions)
        .order_by(
            func.coalesce(Content.ai_processed_at, Content.ingested_at).desc(),
            Content.ingested_at.desc(),
        )
        .offset((page - 1) * page_size)
        .limit(page_size)
    )
    rows = (await session.execute(statement)).scalars().all()
    author_tokens = {row.author_token for row in rows}
    authors = {
        row.url_token: row
        for row in (
            await session.execute(
                select(Author).where(Author.url_token.in_(author_tokens))
            )
        ).scalars().all()
    } if author_tokens else {}
    items = []
    for row in rows:
        try:
            tags = json.loads(row.ai_tags or "[]")
        except Exception:
            tags = []
        if not isinstance(tags, list):
            tags = []
        author = authors.get(row.author_token)
        items.append(
            {
                "uid": row.uid,
                "title": row.title,
                "type": row.type,
                "author_token": row.author_token,
                "author_name": author.name if author else row.author_token,
                "ai_status": row.ai_status,
                "ai_keep": (
                    None if row.ai_keep is None else bool(row.ai_keep)
                ),
                "ai_score": row.ai_score,
                "ai_category": row.ai_category,
                "ai_tags": [str(tag) for tag in tags],
                "ai_summary": row.ai_summary,
                "ai_error": row.ai_error,
                "ai_processed_at": row.ai_processed_at,
                "ingested_at": row.ingested_at,
            }
        )
    return {
        "total": total,
        "page": page,
        "page_size": page_size,
        "items": items,
    }
