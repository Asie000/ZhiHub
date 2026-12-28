from __future__ import annotations

import json
import os
import secrets
from pathlib import Path
from urllib.parse import urlparse

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .database import DB_PATH


TOKEN_HEADER = "x-zhivault-token"
TOKEN_FILE_NAME = "auth_token"
LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}
# <img> 标签无法携带自定义请求头，且代理本身仅允许 zhimg 公开图床，故豁免 Token 校验。
TOKEN_EXEMPT_PATHS = {"/api/health", "/api/auth/token", "/api/proxy/image"}

_token_cache: tuple[Path, str] | None = None


def token_file_path() -> Path:
    return DB_PATH.parent / TOKEN_FILE_NAME


def get_or_create_token() -> str:
    global _token_cache

    env_token = os.getenv("ZHIVAULT_API_TOKEN", "").strip()
    if env_token:
        return env_token

    path = token_file_path()
    if _token_cache and _token_cache[0] == path and path.exists():
        current = path.read_text(encoding="utf-8").strip()
        if current and current == _token_cache[1]:
            return current

    token = ""
    if path.exists():
        token = path.read_text(encoding="utf-8").strip()
    if len(token) < 32:
        token = secrets.token_urlsafe(32)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = path.with_suffix(".tmp")
        tmp_path.write_text(token, encoding="utf-8")
        os.replace(tmp_path, path)
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass

    _token_cache = (path, token)
    return token


def _allowed_hosts() -> set[str]:
    hosts = set(LOOPBACK_HOSTS)
    extra = os.getenv("ZHIVAULT_ALLOWED_HOSTS", "")
    hosts.update(item.strip().lower() for item in extra.split(",") if item.strip())
    if os.getenv("ZHIVAULT_TESTING") == "1":
        hosts.add("testserver")
    return hosts


def _is_allowed_origin(origin: str) -> bool:
    value = origin.strip()
    if not value or value == "null":
        return False
    if value.startswith("chrome-extension://"):
        pinned_id = os.getenv("ZHIVAULT_EXTENSION_ID", "").strip()
        origin_host = value[len("chrome-extension://") :].split("/")[0].split("@")[0]
        if not origin_host or not origin_host.isalnum():
            return False
        return not pinned_id or origin_host == pinned_id
    parsed = urlparse(value)
    if parsed.scheme not in {"http", "https"} or parsed.username or parsed.password:
        return False
    return (parsed.hostname or "").lower() in LOOPBACK_HOSTS


def _extract_bearer_token(headers: dict[bytes, bytes]) -> str:
    direct = headers.get(TOKEN_HEADER.encode(), b"").decode("latin-1").strip()
    if direct:
        return direct
    authorization = headers.get(b"authorization", b"").decode("latin-1").strip()
    if authorization.lower().startswith("bearer "):
        return authorization[7:].strip()
    return ""


class LocalApiSecurityMiddleware:
    """纯 ASGI 中间件：防 DNS Rebinding、跨站请求与无令牌调用，不缓冲流式响应体。"""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = scope.get("path", "")
        if not (path == "/api" or path.startswith("/api/")):
            await self.app(scope, receive, send)
            return

        headers = {key.lower(): value for key, value in scope.get("headers", [])}
        method = scope.get("method", "GET").upper()

        async def reject(status: int, detail: str) -> None:
            body = json.dumps({"detail": detail}, ensure_ascii=False).encode("utf-8")
            await send(
                {
                    "type": "http.response.start",
                    "status": status,
                    "headers": [
                        (b"content-type", b"application/json; charset=utf-8"),
                        (b"content-length", str(len(body)).encode()),
                        (b"x-content-type-options", b"nosniff"),
                    ],
                }
            )
            await send({"type": "http.response.body", "body": body})

        host_header = headers.get(b"host", b"").decode("latin-1")
        hostname = (urlparse(f"//{host_header}").hostname or "").lower().rstrip(".")
        if hostname not in _allowed_hosts():
            await reject(403, "非法的 Host 请求头")
            return

        if headers.get(b"sec-fetch-site", b"").decode("latin-1").lower() == "cross-site":
            await reject(403, "禁止跨站访问本地接口")
            return

        origin = headers.get(b"origin", b"").decode("latin-1")
        if origin and not _is_allowed_origin(origin):
            await reject(403, "请求来源 Origin 不被允许")
            return

        if method != "OPTIONS" and path not in TOKEN_EXEMPT_PATHS:
            provided = _extract_bearer_token(headers)
            expected = get_or_create_token()
            if not provided or not secrets.compare_digest(provided.encode(), expected.encode()):
                await reject(401, "缺少或无效的本地访问令牌（X-ZhiVault-Token）")
                return

        async def send_with_nosniff(message: Message) -> None:
            if message["type"] == "http.response.start":
                raw_headers = list(message.get("headers", []))
                if not any(key.lower() == b"x-content-type-options" for key, _ in raw_headers):
                    raw_headers.append((b"x-content-type-options", b"nosniff"))
                message = {**message, "headers": raw_headers}
            await send(message)

        await self.app(scope, receive, send_with_nosniff)
