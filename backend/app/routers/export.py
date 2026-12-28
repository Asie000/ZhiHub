from __future__ import annotations

import asyncio
import tempfile
from typing import BinaryIO, Iterator

from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..database import get_session
from ..models import Comment, Content
from ..schemas import ExportFilters
from ..services.exporter import ExportZipWriter
from ..services.query import apply_content_filters


router = APIRouter(prefix="/api/export", tags=["export"])

BATCH_SIZE = 200
STREAM_CHUNK_BYTES = 64 * 1024
CONTENT_FIELDS = (
    "uid",
    "author_token",
    "type",
    "title",
    "raw_content",
    "url",
    "created_time",
    "voteup_count",
    "ai_score",
    "ai_category",
    "ai_tags",
    "ai_summary",
)


def _iter_file_chunks(fileobj: BinaryIO, size: int = STREAM_CHUNK_BYTES) -> Iterator[bytes]:
    try:
        fileobj.seek(0)
        while True:
            chunk = fileobj.read(size)
            if not chunk:
                break
            yield chunk
    finally:
        fileobj.close()


@router.post("/zip")
async def export_zip(
    filters: ExportFilters,
    session: AsyncSession = Depends(get_session),
):
    filter_kwargs = dict(
        author_token=filters.author_token,
        content_type=filters.type,
        ai_category=filters.ai_category,
        ai_status=filters.ai_status,
        min_score=filters.min_score,
        min_text_len=filters.min_text_len,
        min_voteups=filters.min_voteups,
        min_comments=filters.min_comments,
        ai_keep=filters.ai_keep,
        hide_paywalled=filters.hide_paywalled,
        is_trashed=filters.is_trashed,
        q=filters.q,
    )

    # ZIP 写入临时磁盘文件（不占常驻内存），CPU 密集的清洗与压缩放到线程池执行。
    spool = tempfile.TemporaryFile()
    writer = ExportZipWriter(spool, group_by=filters.group_by)
    last_uid = ""
    try:
        while True:
            statement = (
                apply_content_filters(
                    select(Content).where(Content.uid > last_uid),
                    **filter_kwargs,
                )
                .order_by(Content.uid.asc())
                .limit(BATCH_SIZE)
            )
            rows = (await session.execute(statement)).scalars().all()
            if not rows:
                break

            batch = [{field: getattr(row, field) for field in CONTENT_FIELDS} for row in rows]
            last_uid = batch[-1]["uid"]
            uids = [item["uid"] for item in batch]
            comments = (
                await session.execute(
                    select(Comment)
                    .where(Comment.content_uid.in_(uids))
                    .order_by(Comment.like_count.desc())
                )
            ).scalars().all()
            comments_by_uid: dict[str, list[dict]] = {}
            for comment in comments:
                comments_by_uid.setdefault(comment.content_uid, []).append(
                    {
                        "author_name": comment.author_name,
                        "content": comment.content,
                        "like_count": comment.like_count,
                    }
                )

            await asyncio.to_thread(writer.add_batch, batch, comments_by_uid)

        await asyncio.to_thread(writer.close)
    except Exception:
        writer.abort()
        spool.close()
        raise

    return StreamingResponse(
        _iter_file_chunks(spool),
        media_type="application/zip",
        headers={"Content-Disposition": 'attachment; filename="zhivault-export.zip"'},
    )
