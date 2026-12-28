from __future__ import annotations

import asyncio
import json

import pytest
from sqlalchemy import select

from app.database import AsyncSessionLocal, init_db
from app.models import Content
from app.services.ai_worker import (
    AIWorker,
    DEFAULT_AI_CATEGORIES,
    create_chat_completion,
    normalize_ai_result,
    safe_parse_json,
    save_ai_config,
)


def test_safe_parse_json_handles_fence_and_extra_text():
    assert safe_parse_json('```json\n{"keep": true}\n```') == {"keep": True}
    assert safe_parse_json('结果如下：{"keep": false, "category": "技术工程"} 完毕')[
        "keep"
    ] is False


def test_default_categories_include_fallback_and_reasoning_default():
    from app.services.ai_worker import DEFAULT_AI_CONFIG

    assert len(DEFAULT_AI_CATEGORIES) == 15
    assert DEFAULT_AI_CATEGORIES[-1] == "其他杂谈"
    assert DEFAULT_AI_CONFIG["reasoning_effort"] == "low"


def test_normalize_ai_result_enforces_categories_and_score():
    result = normalize_ai_result(
        {
            "keep": 1,
            "category": "不存在的分类",
            "tags": ["A", "", "B"],
            "quality_score": 99,
            "summary": "摘要",
        },
        ["技术工程", "社会观察"],
    )
    assert result["category"] == "技术工程"
    assert result["quality_score"] == 10
    assert result["tags"] == ["A", "B"]
    assert result["keep"] is True


@pytest.mark.asyncio
async def test_reasoning_effort_defaults_to_low_and_falls_back_when_unsupported():
    import httpx
    from openai import BadRequestError

    calls = []

    class UnsupportedCompletions:
        async def create(self, **kwargs):
            calls.append(kwargs)
            if "reasoning_effort" in kwargs:
                request = httpx.Request("POST", "https://api.example.test/v1/chat/completions")
                response = httpx.Response(400, request=request)
                raise BadRequestError(
                    "unsupported parameter: reasoning_effort",
                    response=response,
                    body={"error": {"message": "unsupported parameter: reasoning_effort"}},
                )
            return "ok"

    client = type(
        "Client",
        (),
        {"chat": type("Chat", (), {"completions": UnsupportedCompletions()})()},
    )()

    result = await create_chat_completion(
        client,
        {"reasoning_effort": "low"},
        model="test-model",
        messages=[],
    )

    assert result == "ok"
    assert calls[0]["reasoning_effort"] == "low"
    assert "reasoning_effort" not in calls[1]


@pytest.mark.asyncio
async def test_reasoning_effort_off_does_not_send_parameter():
    calls = []

    class Completions:
        async def create(self, **kwargs):
            calls.append(kwargs)
            return "ok"

    client = type(
        "Client",
        (),
        {"chat": type("Chat", (), {"completions": Completions()})()},
    )()

    await create_chat_completion(
        client,
        {"reasoning_effort": "off"},
        model="test-model",
        messages=[],
    )

    assert "reasoning_effort" not in calls[0]


@pytest.mark.asyncio
async def test_ai_worker_processes_pending_content_with_stub_classifier():
    await init_db()
    async with AsyncSessionLocal() as session:
        await save_ai_config(
            session,
            {
                "base_url": "http://127.0.0.1:11434/v1",
                "api_key": "local",
                "model": "stub",
                "categories": ["技术工程"],
                "filter_prompt": "",
                "min_text_len": 0,
                "min_voteups": 0,
                "concurrency": 2,
            },
        )
        uid = "article_worker_test"
        existing = await session.get(Content, uid)
        if not existing:
            session.add(
                Content(
                    uid=uid,
                    author_token="target",
                    type="ARTICLE",
                    title="Worker 测试",
                    raw_content="<p>足够长的测试正文内容</p>",
                    plain_text_len=20,
                    voteup_count=10,
                    comment_count=0,
                    url="https://zhuanlan.zhihu.com/p/1",
                    ai_status="PENDING",
                )
            )
            await session.commit()

    calls = []

    async def classifier(content, comments, config):
        calls.append(content.uid)
        return {
            "keep": True,
            "category": "技术工程",
            "tags": ["测试"],
            "quality_score": 9,
            "summary": "测试摘要",
        }

    worker = AIWorker(session_factory=AsyncSessionLocal, classifier=classifier)
    await worker.start()
    for _ in range(50):
        async with AsyncSessionLocal() as session:
            row = await session.get(Content, uid)
            if row and row.ai_status == "DONE":
                break
        await asyncio.sleep(0.05)
    async with AsyncSessionLocal() as session:
        row = await session.get(Content, uid)
        assert row.ai_status == "DONE"
        assert row.ai_score == 9
        assert json.loads(row.ai_tags) == ["测试"]
        assert row.ai_processed_at is not None
    assert calls
