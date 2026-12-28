from __future__ import annotations

from sqlalchemy import and_, or_
from sqlalchemy.sql import Select

from ..models import Content


def apply_content_filters(
    statement: Select,
    *,
    author_token: str = "",
    content_type: str = "",
    ai_category: str = "",
    ai_status: str = "",
    min_score: int = 0,
    min_text_len: int = 0,
    min_voteups: int = 0,
    min_comments: int = 0,
    ai_keep: bool | None = None,
    hide_paywalled: bool = False,
    is_trashed: bool = False,
    q: str = "",
) -> Select:
    conditions = [Content.is_trashed == (1 if is_trashed else 0)]
    if author_token:
        conditions.append(Content.author_token == author_token)
    if content_type:
        conditions.append(Content.type == content_type.upper())
    if ai_category:
        conditions.append(Content.ai_category == ai_category)
    if ai_status:
        conditions.append(Content.ai_status == ai_status.upper())
    if min_score > 0:
        conditions.append(Content.ai_score >= min_score)
    if min_text_len > 0:
        conditions.append(Content.plain_text_len >= min_text_len)
    if min_voteups > 0:
        conditions.append(Content.voteup_count >= min_voteups)
    if min_comments > 0:
        conditions.append(Content.comment_count >= min_comments)
    if ai_keep is not None:
        conditions.append(Content.ai_keep == (1 if ai_keep else 0))
    if hide_paywalled:
        conditions.append(Content.is_paywalled == 0)
    if q.strip():
        keyword = f"%{q.strip()}%"
        conditions.append(or_(Content.title.ilike(keyword), Content.ai_summary.ilike(keyword)))
    return statement.where(and_(*conditions))
