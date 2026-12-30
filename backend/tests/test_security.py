from __future__ import annotations

import asyncio
from types import SimpleNamespace

import httpx
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.database import AsyncSessionLocal, init_db
from app.main import app
from app.models import SysConfig
from app.routers import ai as ai_router
from app.routers import proxy as proxy_router
from app.security import get_or_create_token
from app.services.ai_worker import (
    ai_worker,
    get_ai_config,
    save_ai_config,
)
from app.services.cleaner import html_to_markdown, pin_to_markdown
from app.services.secret_store import decrypt_secret, encrypt_secret, is_encrypted


def _client(**kwargs) -> TestClient:
    return TestClient(app, base_url="http://127.0.0.1:8765", **kwargs)


def test_api_requires_token_and_blocks_cross_site_and_bad_host():
    token = get_or_create_token()
    auth_headers = {"X-ZhiVault-Token": token}

    with _client() as client:
        assert client.get("/api/health").status_code == 200
        assert client.get("/api/contents").status_code == 401
        assert client.get("/api/contents", headers={"X-ZhiVault-Token": "wrong-token"}).status_code == 401
        assert client.get("/api/contents", headers=auth_headers).status_code == 200

        # Token 接口本身可从同源/扩展获取，但不允许跨站网页读取
        token_resp = client.get("/api/auth/token", headers={"Origin": "http://127.0.0.1:5174"})
        assert token_resp.status_code == 200 and token_resp.json()["token"] == token
        assert client.get("/api/auth/token", headers={"Origin": "https://evil.example"}).status_code == 403
        assert client.get(
            "/api/auth/token",
            headers={"Sec-Fetch-Site": "cross-site"},
        ).status_code == 403

        # 即使携带有效 Token，跨站 Origin / 跨站 Fetch 与伪造 Host 仍被拒绝
        assert client.get(
            "/api/contents", headers={**auth_headers, "Origin": "https://evil.example"}
        ).status_code == 403
        assert client.get(
            "/api/contents", headers={**auth_headers, "Sec-Fetch-Site": "cross-site"}
        ).status_code == 403
        assert client.get("/api/contents", headers={**auth_headers, "Host": "evil.example"}).status_code == 403

        preflight = client.options(
            "/api/ingest/follows",
            headers={
                "Origin": "https://evil.example",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "x-zhivault-token",
            },
        )
        assert preflight.headers.get("access-control-allow-origin") != "https://evil.example"
        assert preflight.headers.get("access-control-allow-credentials") != "true"


def test_image_proxy_url_validation_open_without_token():
    with _client() as client:
        bad = client.get("/api/proxy/image", params={"url": "http://127.0.0.1:8080/admin"})
        assert bad.status_code == 400
        userinfo = client.get("/api/proxy/image", params={"url": "https://zhimg.com@evil.example/a.jpg"})
        assert userinfo.status_code == 400


def test_image_proxy_rechecks_redirects_content_type_and_size(monkeypatch):
    async def skip_dns(url):
        return None

    monkeypatch.setattr(proxy_router, "_ensure_public_dns", skip_dns)

    def redirect_handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/start":
            return httpx.Response(302, headers={"Location": "http://169.254.169.254/latest"})
        if request.url.path == "/to-good":
            return httpx.Response(302, headers={"Location": "https://pic2.zhimg.com/ok.png"})
        if request.url.path == "/html":
            return httpx.Response(200, content=b"<html>bad</html>", headers={"Content-Type": "text/html"})
        if request.url.path == "/big":
            return httpx.Response(
                200,
                content=b"x" * 128,
                headers={"Content-Type": "image/png"},
            )
        return httpx.Response(
            200,
            content=b"\x89PNG\r\n",
            headers={"Content-Type": "image/png"},
        )

    real_async_client = httpx.AsyncClient
    monkeypatch.setattr(
        proxy_router.httpx,
        "AsyncClient",
        lambda **kwargs: real_async_client(transport=httpx.MockTransport(redirect_handler), **kwargs),
    )

    with _client() as client:
        bad_redirect = client.get(
            "/api/proxy/image", params={"url": "https://pic1.zhimg.com/start"}
        )
        assert bad_redirect.status_code == 400

        ok = client.get("/api/proxy/image", params={"url": "https://pic1.zhimg.com/to-good"})
        assert ok.status_code == 200
        assert ok.headers["content-type"].startswith("image/png")

        not_image = client.get("/api/proxy/image", params={"url": "https://pic1.zhimg.com/html"})
        assert not_image.status_code == 415

        monkeypatch.setattr(proxy_router, "MAX_IMAGE_BYTES", 64)
        too_big = client.get("/api/proxy/image", params={"url": "https://pic1.zhimg.com/big"})
        assert too_big.status_code == 413


def test_secret_store_roundtrip_and_db_encryption_and_migration():
    secret = "sk-zhivault-super-secret-key-123"
    encrypted = encrypt_secret(secret)
    assert encrypted != secret and is_encrypted(encrypted)
    assert decrypt_secret(encrypted) == secret
    assert decrypt_secret("legacy-plain") == "legacy-plain"

    asyncio.run(_check_db_encryption_and_migration(secret))


async def _check_db_encryption_and_migration(secret: str):
    await init_db()
    async with AsyncSessionLocal() as session:
        await save_ai_config(session, {"api_key": secret})
        stored = (
            await session.execute(select(SysConfig).where(SysConfig.config_key == "api_key"))
        ).scalar_one().config_value
        assert stored != secret and is_encrypted(stored)
        assert (await get_ai_config(session))["api_key"] == secret

        # 模拟历史明文落盘，读取时自动迁移为密文
        row = await session.get(SysConfig, "api_key")
        row.config_value = secret
        await session.commit()

    async with AsyncSessionLocal() as session:
        assert (await get_ai_config(session))["api_key"] == secret
        migrated = (
            await session.execute(select(SysConfig).where(SysConfig.config_key == "api_key"))
        ).scalar_one().config_value
        assert migrated != secret and is_encrypted(migrated)


def test_changing_ai_base_url_never_sends_saved_api_key(monkeypatch):
    class RecordingModels:
        async def list(self):
            return SimpleNamespace(data=[])

    class RecordingClient:
        instances = []

        def __init__(self, **kwargs):
            self.kwargs = kwargs
            self.models = RecordingModels()
            RecordingClient.instances.append(self)

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

    monkeypatch.setattr(ai_router, "AsyncOpenAI", RecordingClient)
    headers = {"X-ZhiVault-Token": get_or_create_token()}

    with _client(headers=headers) as client:
        config = client.get("/api/ai/config").json()
        config["api_key"] = "sk-saved-secret"
        client.put("/api/ai/config", json=config).raise_for_status()

        # 改 base_url 且不填新 Key：不能带旧 Key 发往新地址
        resp = client.post("/api/ai/models", json={"base_url": "https://evil.example/v1"})
        assert resp.status_code == 200
        assert RecordingClient.instances[-1].kwargs["api_key"] == "local-model"

        # 同 base_url 拉模型列表：正常复用旧 Key
        same_base = client.get("/api/ai/config").json()["base_url"]
        resp_same = client.post("/api/ai/models", json={"base_url": same_base})
        assert resp_same.status_code == 200
        assert RecordingClient.instances[-1].kwargs["api_key"] == "sk-saved-secret"

        # 改 base_url 同时显式提供新 Key：使用新 Key
        resp_new = client.post(
            "/api/ai/models",
            json={"base_url": "https://api.other.example/v1", "api_key": "sk-new"},
        )
        assert resp_new.status_code == 200
        assert RecordingClient.instances[-1].kwargs["api_key"] == "sk-new"

        # 元数据地址与非法协议被拒绝
        assert client.post(
            "/api/ai/models", json={"base_url": "http://169.254.169.254/v1", "api_key": "x"}
        ).status_code == 422
        assert client.post(
            "/api/ai/models", json={"base_url": "file:///etc/passwd", "api_key": "x"}
        ).status_code == 422


def test_cleaner_strips_javascript_and_dangerous_schemes():
    html = """
    <p><a href="javascript:alert(1)">点击1</a></p>
    <p><a href="https://link.zhihu.com/?target=javascript%3Aalert(2)">点击2</a></p>
    <p><a href="https://link.zhihu.com/?target=data%3Atext%2Fhtml%2Cbad">点击3</a></p>
    <p><a href="https://link.zhihu.com/?target=https%3A%2F%2Fexample.com%2Fa%2520b">正常</a></p>
    """
    markdown = html_to_markdown(html)
    assert "javascript:" not in markdown.lower()
    assert "data:" not in markdown.lower()
    assert "https://example.com/a%20b" in markdown  # 不重复二次 unquote
    assert "点击1" in markdown

    pin_md = pin_to_markdown({"content": [{"type": "link", "url": "javascript:alert(1)", "title": "坏链接"}]})
    assert "javascript:" not in pin_md.lower()
    assert "坏链接" in pin_md


def test_ai_reset_rejected_while_worker_running():
    headers = {"X-ZhiVault-Token": get_or_create_token()}
    ai_worker.running = True
    try:
        with _client(headers=headers) as client:
            resp = client.post("/api/ai/reset", params={"scope": "all"})
            assert resp.status_code == 409
    finally:
        ai_worker.running = False


def test_ingest_handles_duplicate_items_in_single_batch():
    headers = {"X-ZhiVault-Token": get_or_create_token()}
    with _client(headers=headers) as client:
        follows = {
            "authors": [
                {"url_token": "batch_dup_a", "name": "旧名", "follower_count": 10},
                {"url_token": "batch_dup_a", "name": "新名", "follower_count": 20},
                {"url_token": "batch_dup_b", "name": "B"},
            ],
            "edges": [
                {"from_token": "batch_dup_a", "to_token": "batch_dup_b"},
                {"from_token": "batch_dup_a", "to_token": "batch_dup_b"},
            ],
        }
        resp = client.post("/api/ingest/follows", json=follows)
        assert resp.status_code == 200
        assert resp.json()["authors_written"] == 2
        assert resp.json()["edges_written"] == 1

        contents = {
            "contents": [
                {"uid": "batch_dup_uid", "author_token": "batch_dup_a", "type": "ANSWER", "raw_content": "<p>一</p>"},
                {"uid": "batch_dup_uid", "author_token": "batch_dup_a", "type": "ANSWER", "raw_content": "<p>最终正文</p>"},
            ]
        }
        c_resp = client.post("/api/ingest/contents", json=contents)
        assert c_resp.status_code == 200
        assert c_resp.json()["inserted_count"] == 1

        comments = {
            "comments": [
                {"comment_id": "batch_c1", "content_uid": "batch_dup_uid", "content": "第一条"},
                {"comment_id": "batch_c1", "content_uid": "batch_dup_uid", "content": "最终评论"},
            ]
        }
        cm_resp = client.post("/api/ingest/comments", json=comments)
        assert cm_resp.status_code == 200
        detail = client.get("/api/contents/batch_dup_uid").json()
        assert "最终正文" in detail["markdown"]
        assert len(detail["comments"]) == 1
        assert detail["comments"][0]["content"] == "最终评论"
