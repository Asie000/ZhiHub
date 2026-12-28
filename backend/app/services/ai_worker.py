from __future__ import annotations

import asyncio
import ipaddress
import json
import re
from typing import Any
from urllib.parse import urlparse

from openai import APIError, APIStatusError, AsyncOpenAI
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ..database import AsyncSessionLocal
from ..models import Comment, Content, SysConfig
from ..utils import clamp, utc_now
from .cleaner import plain_text_from_raw
from .secret_store import decrypt_secret, encrypt_secret, is_encrypted


DEFAULT_AI_CATEGORIES = [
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
LEGACY_DEFAULT_AI_CATEGORIES = [
    "产品与商业",
    "技术工程",
    "社会观察",
    "人文历史",
    "生活方式",
]
REASONING_EFFORTS = {"off", "low", "medium", "high"}
CATEGORY_HINTS = {
    "软件开发与架构": "编程语言、前后端、数据库、系统设计、源码与工程实践",
    "AI 与大模型": "LLM 原理、Agent、AIGC、提示词工程、AI 工具与工作流",
    "数码与硬件": "装机配置、显卡芯片、电子设备评测、效率软件与硬件折腾",
    "商业与行业分析": "公司战略、商业模式、产品拆解、产业链与宏观经济",
    "投资与理财": "股票基金、财报分析、资产配置与金融市场",
    "职场与个人成长": "求职面试、职业规划、学习方法论、时间管理与复盘",
    "社会与公共议题": "社会现象、教育医疗、政策解读与热点事件深度评论",
    "认知与心理": "思维模型、心理学、沟通、人际与亲密关系",
    "历史与地缘": "中外历史、国际关系、军事与地缘政治分析",
    "科普与自然科学": "物理、生物、医学健康与硬核理工科知识科普",
    "文学与思想": "哲学思辨、书评、艺术赏析与深度随笔",
    "游戏与泛娱乐": "游戏机制评测、动漫、网文小说与影视剧解析",
    "生活与消费指南": "选购避坑、居家经验、旅行攻略、饮食与健康生活",
    "法律与维权": "法律科普、合同、劳动法与实务避坑指南",
    "其他杂谈": "无法归入其他类别的内容，避免强行误分",
}


DEFAULT_AI_CONFIG: dict[str, Any] = {
    "base_url": "https://api.openai.com/v1",
    "api_key": "",
    "model": "gpt-4o-mini",
    "categories": list(DEFAULT_AI_CATEGORIES),
    "filter_prompt": "优先保留有独立观点、事实密度高或方法可复用的内容。",
    "min_text_len": 50,
    "min_voteups": 0,
    "concurrency": 3,
    "reasoning_effort": "low",
}

JSON_FIELDS = {"categories"}
INT_FIELDS = {"min_text_len", "min_voteups", "concurrency"}


def validate_base_url(value: str) -> str:
    raw = str(value or "").strip().rstrip("/")
    parsed = urlparse(raw)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError("Base URL 必须是合法的 http/https 地址，且不能包含用户名或密码")
    host = parsed.hostname.lower()
    if host == "metadata.google.internal":
        raise ValueError("Base URL 不允许指向内部元数据域名")
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        ip = None
    if ip is not None and (ip.is_link_local or ip.is_multicast or ip.is_unspecified or ip.is_reserved):
        raise ValueError("Base URL 不允许指向链路本地、组播或保留地址（如云元数据 169.254.0.0/16）")
    return raw


async def get_ai_config(session: AsyncSession) -> dict[str, Any]:
    rows = (await session.execute(select(SysConfig))).scalars().all()
    stored = {row.config_key: row.config_value for row in rows}
    config = dict(DEFAULT_AI_CONFIG)
    for key, default in DEFAULT_AI_CONFIG.items():
        if key not in stored:
            continue
        raw = stored[key]
        if key in JSON_FIELDS:
            try:
                parsed = json.loads(raw)
            except (json.JSONDecodeError, TypeError):
                config[key] = default
                continue
            config[key] = parsed if isinstance(parsed, list) else default
            if key == "categories" and parsed == LEGACY_DEFAULT_AI_CATEGORIES:
                config[key] = list(DEFAULT_AI_CATEGORIES)
        elif key in INT_FIELDS:
            try:
                config[key] = int(raw)
            except (ValueError, TypeError):
                config[key] = default
        elif key == "api_key":
            try:
                config[key] = decrypt_secret(raw)
            except ValueError:
                config[key] = ""
        else:
            config[key] = raw
    config["concurrency"] = clamp(config.get("concurrency", 3), 1, 5)
    effort = str(config.get("reasoning_effort") or "low").strip().lower()
    config["reasoning_effort"] = (
        effort if effort in REASONING_EFFORTS else "low"
    )

    stored_key = stored.get("api_key") or ""
    if stored_key and not is_encrypted(stored_key):
        # 兼容旧版明文 Key：读取时透明迁移为加密存储
        encrypted_key = encrypt_secret(config.get("api_key") or "")
        async with AsyncSessionLocal() as migration_session:
            await migration_session.execute(
                update(SysConfig)
                .where(SysConfig.config_key == "api_key")
                .values(config_value=encrypted_key)
            )
            await migration_session.commit()

    return config


async def save_ai_config(session: AsyncSession, values: dict[str, Any]) -> dict[str, Any]:
    keys = [key for key in values if key in DEFAULT_AI_CONFIG]
    existing_rows = (
        (await session.execute(select(SysConfig).where(SysConfig.config_key.in_(keys)))).scalars().all()
        if keys
        else []
    )
    existing_map = {row.config_key: row for row in existing_rows}
    for key in keys:
        value = values[key]
        if key in JSON_FIELDS:
            raw = json.dumps(value, ensure_ascii=False)
        elif key == "api_key":
            raw = encrypt_secret(str(value or ""))
        else:
            raw = str(value)
        row = existing_map.get(key)
        if row:
            row.config_value = raw
        else:
            session.add(SysConfig(config_key=key, config_value=raw))
    await session.commit()
    return await get_ai_config(session)


def feed_content(content: Content, comments: list[Comment]) -> str:
    plain = plain_text_from_raw(content.raw_content, content.type)
    front = plain[:1000]
    back = plain[-500:] if len(plain) > 1500 else ""
    pieces = [f"标题：{content.title or '未命名'}", "", f"正文：{front}"]
    if back:
        pieces.extend(["", f"结尾：{back}"])
    if comments:
        pieces.extend(["", "高赞评论："])
        for comment in sorted(comments, key=lambda item: item.like_count, reverse=True)[:3]:
            pieces.append(f"- {comment.content[:80]}")
    return "\n".join(pieces)


async def create_chat_completion(
    client: AsyncOpenAI,
    config: dict[str, Any],
    **kwargs: Any,
):
    effort = str(config.get("reasoning_effort") or "low").strip().lower()
    if effort in {"low", "medium", "high"}:
        kwargs["reasoning_effort"] = effort
    try:
        return await client.chat.completions.create(**kwargs)
    except APIStatusError as error:
        if "reasoning_effort" not in kwargs:
            raise
        status = getattr(error, "status_code", None)
        message = str(error).lower()
        unsupported = (
            status in {400, 422}
            and (
                "reasoning_effort" in message
                or "reasoning effort" in message
                or "unrecognized" in message
                or "unsupported" in message
            )
        )
        if not unsupported:
            raise
        kwargs.pop("reasoning_effort", None)
        return await client.chat.completions.create(**kwargs)


def safe_parse_json(text: str) -> dict[str, Any]:
    raw = (text or "").strip()
    raw = re.sub(r"^```(?:json)?\s*", "", raw, flags=re.I)
    raw = re.sub(r"\s*```$", "", raw)
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass

    decoder = json.JSONDecoder()
    for match in re.finditer(r"\{", raw):
        try:
            parsed, _ = decoder.raw_decode(raw[match.start() :])
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            continue
    raise ValueError("模型返回内容不是有效 JSON")


def normalize_ai_result(raw: dict[str, Any], categories: list[str]) -> dict[str, Any]:
    category = str(raw.get("category") or "").strip()
    if category not in categories:
        if "其他杂谈" in categories:
            category = "其他杂谈"
        else:
            category = categories[0] if categories else "未分类"
    tags_raw = raw.get("tags", [])
    tags = (
        [str(tag).strip() for tag in tags_raw if str(tag).strip()][:8]
        if isinstance(tags_raw, list)
        else []
    )
    score_raw = raw.get("quality_score", raw.get("score", 1))
    try:
        score = clamp(int(score_raw), 1, 10)
    except (ValueError, TypeError):
        score = 1
    return {
        "keep": bool(raw.get("keep", False)),
        "category": category or "未分类",
        "tags": tags,
        "quality_score": score,
        "is_ad_or_fluff": bool(raw.get("is_ad_or_fluff", False)),
        "summary": str(raw.get("summary") or "").strip()[:300],
    }


async def classify_content(
    content: Content,
    comments: list[Comment],
    config: dict[str, Any],
) -> dict[str, Any]:
    api_key = str(config.get("api_key") or "").strip() or "local-model"
    categories = list(config.get("categories") or DEFAULT_AI_CONFIG["categories"])
    prompt = (
        "你是个人知识库的内容筛选助手。请只输出一个 JSON 对象，不要输出解释或 Markdown。\n"
        f"预设分类：{json.dumps(categories, ensure_ascii=False)}\n"
        f"筛选偏好：{config.get('filter_prompt', '')}\n"
        "category 必须严格从预设分类中选择一个。\n"
        f"{category_guidance(categories)}"
        "JSON 字段：keep(bool), category(string), tags(string[]), quality_score(1-10 整数), "
        "is_ad_or_fluff(bool), summary(一句话中文摘要)。\n\n"
        f"{feed_content(content, comments)}"
    )
    messages = [
        {"role": "system", "content": "你只返回严格 JSON。"},
        {"role": "user", "content": prompt},
    ]
    delays = [2, 4, 8]
    last_error: Exception | None = None
    async with AsyncOpenAI(
        api_key=api_key,
        base_url=str(config.get("base_url") or DEFAULT_AI_CONFIG["base_url"]).rstrip("/"),
        timeout=90,
    ) as client:
        for attempt in range(4):
            try:
                kwargs: dict[str, Any] = {
                    "model": config.get("model") or DEFAULT_AI_CONFIG["model"],
                    "messages": messages,
                    "temperature": 0.2,
                }
                if attempt == 0:
                    kwargs["response_format"] = {"type": "json_object"}
                response = await create_chat_completion(client, config, **kwargs)
                text = response.choices[0].message.content or ""
                return normalize_ai_result(safe_parse_json(text), categories)
            except (APIError, ValueError) as error:
                last_error = error
                status = getattr(error, "status_code", None)
                if status not in {429, 500, 502, 503, 504}:
                    if attempt == 0 and isinstance(error, APIStatusError) and "response_format" in str(error).lower():
                        continue
                    raise
                if attempt >= len(delays):
                    break
                await asyncio.sleep(delays[attempt])
    raise last_error or RuntimeError("AI 分类失败")


def category_guidance(categories: list[str]) -> str:
    lines = [
        f"- {name}：{CATEGORY_HINTS[name]}"
        for name in categories
        if name in CATEGORY_HINTS
    ]
    return "分类边界：\n" + "\n".join(lines) + "\n" if lines else ""


async def apply_prefilter(session: AsyncSession, config: dict[str, Any]) -> int:
    result = await session.execute(
        update(Content)
        .where(
            Content.ai_status == "PENDING",
            Content.is_trashed == 0,
            (
                (Content.plain_text_len < int(config.get("min_text_len", 50)))
                | (Content.voteup_count < int(config.get("min_voteups", 0)))
            ),
        )
        .values(
            ai_status="SKIPPED",
            ai_error="未通过本地预过滤",
            ai_processed_at=utc_now(),
        )
    )
    await session.commit()
    return int(result.rowcount or 0)


async def ai_status_counts(session: AsyncSession) -> dict[str, Any]:
    rows = (
        await session.execute(
            select(Content.ai_status, func.count(Content.uid)).group_by(Content.ai_status)
        )
    ).all()
    counts = {"pending": 0, "done": 0, "skipped": 0, "failed": 0}
    for status, count in rows:
        key = str(status or "").lower()
        if key in counts:
            counts[key] = int(count)
    return counts


async def estimate_tokens(session: AsyncSession, config: dict[str, Any]) -> dict[str, Any]:
    rows = (
        await session.execute(
            select(Content)
            .where(
                Content.ai_status == "PENDING",
                Content.is_trashed == 0,
                Content.plain_text_len >= int(config.get("min_text_len", 50)),
                Content.voteup_count >= int(config.get("min_voteups", 0)),
            )
            .limit(2000)
        )
    ).scalars().all()
    chars = sum(len(feed_content(item, [])) for item in rows)
    tokens = max(1, chars // 4) if rows else 0
    concurrency = int(config.get("concurrency", 3) or 3)
    estimated_seconds = int((len(rows) / max(1, concurrency)) * 4) if rows else 0
    return {
        "eligible_count": len(rows),
        "truncated_chars": chars,
        "estimated_input_tokens": tokens,
        "estimated_seconds": estimated_seconds,
    }


class AIWorker:
    def __init__(
        self,
        session_factory: async_sessionmaker[AsyncSession] = AsyncSessionLocal,
        classifier=classify_content,
    ) -> None:
        self.session_factory = session_factory
        self.classifier = classifier
        self._task: asyncio.Task | None = None
        self.running = False

    @property
    def active(self) -> bool:
        return self.running or (self._task is not None and not self._task.done())

    async def start(self) -> None:
        if self.active:
            self.running = True
            return
        self.running = True
        self._task = asyncio.create_task(self._run(), name="zhivault-ai-worker")

    async def pause(self, grace_seconds: float = 0.0) -> None:
        self.running = False
        task = self._task
        if task and not task.done():
            if grace_seconds > 0:
                try:
                    await asyncio.wait_for(asyncio.shield(task), timeout=grace_seconds)
                except (asyncio.TimeoutError, asyncio.CancelledError):
                    pass
                except Exception:
                    pass
            if not task.done():
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass
        self._task = None

    async def _process(self, uid: str, config: dict[str, Any]) -> None:
        async with self.session_factory() as session:
            content = await session.get(Content, uid)
            if not content or content.ai_status != "PENDING":
                return
            comments = (
                await session.execute(
                    select(Comment)
                    .where(Comment.content_uid == uid)
                    .order_by(Comment.like_count.desc())
                    .limit(3)
                )
            ).scalars().all()
            try:
                result = await self.classifier(content, list(comments), config)
                content.ai_status = "DONE"
                content.ai_keep = 1 if result.get("keep") else 0
                content.ai_score = int(result.get("quality_score", 1))
                content.ai_category = str(result.get("category") or "未分类")
                content.ai_tags = json.dumps(result.get("tags", []), ensure_ascii=False)
                content.ai_summary = str(result.get("summary") or "")
                content.ai_error = None
                content.ai_processed_at = utc_now()
            except Exception as error:
                content.ai_status = "FAILED"
                content.ai_error = str(error)[:1000]
                content.ai_processed_at = utc_now()
            await session.commit()

    async def _run(self) -> None:
        try:
            while self.running:
                async with self.session_factory() as session:
                    config = await get_ai_config(session)
                    await apply_prefilter(session, config)
                    uids = (
                        await session.execute(
                            select(Content.uid)
                            .where(
                                Content.ai_status == "PENDING",
                                Content.is_trashed == 0,
                            )
                            .order_by(Content.ingested_at.asc())
                            .limit(int(config.get("concurrency", 3)))
                        )
                    ).scalars().all()
                if not uids:
                    break
                await asyncio.gather(
                    *(self._process(uid, config) for uid in uids),
                    return_exceptions=True,
                )
        finally:
            self.running = False


ai_worker = AIWorker()
