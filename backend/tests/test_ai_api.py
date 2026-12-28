from __future__ import annotations

import os
import sqlite3
from types import SimpleNamespace

from fastapi.testclient import TestClient

from app.main import app
from app.routers import ai as ai_router
from app.security import get_or_create_token


class FakeModels:
    async def list(self):
        return SimpleNamespace(
            data=[
                SimpleNamespace(id="z-model"),
                SimpleNamespace(id="a-model"),
                SimpleNamespace(id="a-model"),
            ]
        )


class FakeCompletions:
    def __init__(self):
        self.calls = []

    async def create(self, **kwargs):
        self.calls.append(kwargs)
        return SimpleNamespace(
            choices=[
                SimpleNamespace(
                    message=SimpleNamespace(content="OK"),
                )
            ]
        )


class FakeOpenAI:
    instances: list["FakeOpenAI"] = []

    def __init__(self, **kwargs):
        self.kwargs = kwargs
        self.models = FakeModels()
        self.chat = SimpleNamespace(completions=FakeCompletions())
        self.closed = False
        FakeOpenAI.instances.append(self)

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        await self.close()
        return False

    async def close(self):
        self.closed = True


def test_models_endpoint_lists_deduped_models_and_uses_form_credentials(monkeypatch):
    FakeOpenAI.instances.clear()
    monkeypatch.setattr(ai_router, "AsyncOpenAI", FakeOpenAI)

    with TestClient(app, base_url="http://127.0.0.1:8765", headers={"X-ZhiVault-Token": get_or_create_token()}) as client:
        response = client.post(
            "/api/ai/models",
            json={
                "base_url": "https://example.test/v1/",
                "api_key": "sk-form-value",
            },
        )

    assert response.status_code == 200
    assert response.json() == {
        "models": ["a-model", "z-model"],
        "count": 2,
    }
    assert FakeOpenAI.instances[0].kwargs["base_url"] == "https://example.test/v1"
    assert FakeOpenAI.instances[0].kwargs["api_key"] == "sk-form-value"
    assert FakeOpenAI.instances[0].closed is True


def test_test_connection_uses_unsaved_form_values(monkeypatch):
    FakeOpenAI.instances.clear()
    monkeypatch.setattr(ai_router, "AsyncOpenAI", FakeOpenAI)

    with TestClient(app, base_url="http://127.0.0.1:8765", headers={"X-ZhiVault-Token": get_or_create_token()}) as client:
        response = client.post(
            "/api/ai/test-connection",
            json={
                "base_url": "https://example.test/v1",
                "api_key": "sk-unsaved",
                "model": "custom-model",
                "reasoning_effort": "medium",
            },
        )

    assert response.status_code == 200
    assert response.json() == {"ok": True, "message": "OK"}
    assert FakeOpenAI.instances[0].kwargs["api_key"] == "sk-unsaved"
    assert (
        FakeOpenAI.instances[0].chat.completions.calls[0]["reasoning_effort"]
        == "medium"
    )
    assert FakeOpenAI.instances[0].closed is True


def test_models_endpoint_explains_missing_model_list_support(monkeypatch):
    class MissingModels(FakeOpenAI):
        def __init__(self, **kwargs):
            super().__init__(**kwargs)
            self.models = self

        async def list(self):
            error = RuntimeError("not found")
            error.status_code = 404
            raise error

    monkeypatch.setattr(ai_router, "AsyncOpenAI", MissingModels)

    with TestClient(app, base_url="http://127.0.0.1:8765", headers={"X-ZhiVault-Token": get_or_create_token()}) as client:
        response = client.post(
            "/api/ai/models",
            json={"base_url": "https://example.test/v1", "api_key": "sk-test"},
        )

    assert response.status_code == 502
    assert "不支持该接口" in response.json()["detail"]


def test_recent_results_returns_latest_processed_content():
    uid = "answer_ai_recent_test"
    with TestClient(app, base_url="http://127.0.0.1:8765", headers={"X-ZhiVault-Token": get_or_create_token()}) as client:
        created = client.post(
            "/api/ingest/contents",
            json={
                "contents": [
                    {
                        "uid": uid,
                        "author_token": "recent_author",
                        "type": "ANSWER",
                        "title": "实时结果测试",
                        "raw_content": "<p>测试正文</p>",
                    }
                ]
            },
        )
        assert created.status_code == 200

        connection = sqlite3.connect(os.environ["ZHIVAULT_DB_PATH"])
        try:
            with connection:
                connection.execute(
                    """
                    update zh_content
                    set ai_status='DONE', ai_keep=1, ai_score=9,
                        ai_category='AI 与大模型', ai_tags='["测试"]',
                        ai_summary='实时摘要', ai_processed_at='2026-12-21T17:00:00+08:00'
                    where uid=?
                    """,
                    (uid,),
                )
        finally:
            connection.close()

        response = client.get("/api/ai/recent?page=1&page_size=5")
        filtered = client.get(
            "/api/ai/recent?page=1&page_size=5&ai_category=AI 与大模型"
        )
        excluded = client.get(
            "/api/ai/recent?page=1&page_size=5&ai_category=其他杂谈"
        )
        scored = client.get(
            "/api/ai/recent?page=1&page_size=5&min_score=9&max_score=9"
        )
        excluded_by_score = client.get(
            "/api/ai/recent?page=1&page_size=5&min_score=10"
        )
        searched = client.get(
            "/api/ai/recent?page=1&page_size=5&q=实时结果"
        )
        no_match = client.get(
            "/api/ai/recent?page=1&page_size=5&q=不存在关键词"
        )

    assert response.status_code == 200
    item = next(
        row for row in response.json()["items"] if row["uid"] == uid
    )
    assert item["ai_summary"] == "实时摘要"
    assert item["ai_category"] == "AI 与大模型"
    assert response.json()["page"] == 1
    assert response.json()["page_size"] == 5
    assert response.json()["total"] >= 1
    assert any(row["uid"] == uid for row in filtered.json()["items"])
    assert all(row["uid"] != uid for row in excluded.json()["items"])
    assert any(row["uid"] == uid for row in scored.json()["items"])
    assert all(
        row["uid"] != uid for row in excluded_by_score.json()["items"]
    )
    assert any(row["uid"] == uid for row in searched.json()["items"])
    assert no_match.json()["total"] == 0
