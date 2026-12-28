from __future__ import annotations

import json
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles

from .database import init_db
from .routers import ai, contents, export, ingest, proxy, radar, tasks
from .security import LocalApiSecurityMiddleware, get_or_create_token
from .services.ai_worker import ai_worker


VERSION = "1.0.0"
FRONTEND_DIST = (Path(__file__).resolve().parents[2] / "frontend" / "dist").resolve()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await init_db()
    try:
        yield
    finally:
        await ai_worker.pause(grace_seconds=5.0)


app = FastAPI(
    title="ZhiVault API",
    version=VERSION,
    description="知乎个人知识库与 AI 提纯系统本地后端",
    lifespan=lifespan,
)

# 先注册安全中间件、再注册 CORS，使 CORS 位于最外层处理预检请求。
app.add_middleware(LocalApiSecurityMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://127.0.0.1:8765",
        "http://localhost:8765",
        "http://127.0.0.1:5173",
        "http://localhost:5173",
    ],
    allow_origin_regex=r"^http://(127\.0\.0\.1|localhost|\[::1\]):\d+$",
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "X-ZhiVault-Token", "Authorization"],
)


@app.get("/api/health", tags=["system"])
async def health() -> dict[str, str]:
    return {"status": "ok", "version": VERSION}


@app.get("/api/auth/token", tags=["system"])
async def local_auth_token() -> dict[str, str]:
    return {"token": get_or_create_token()}


app.include_router(ingest.router)
app.include_router(tasks.router)
app.include_router(radar.router)
app.include_router(contents.router)
app.include_router(ai.router)
app.include_router(export.router)
app.include_router(proxy.router)


def _render_index_html() -> HTMLResponse:
    index_file = FRONTEND_DIST / "index.html"
    html = index_file.read_text(encoding="utf-8")
    bootstrap = f"<script>window.__ZHIVAULT_TOKEN__={json.dumps(get_or_create_token())};</script>"
    if "<head>" in html:
        html = html.replace("<head>", f"<head>{bootstrap}", 1)
    else:
        html = f"{bootstrap}{html}"
    return HTMLResponse(content=html)


if FRONTEND_DIST.exists():
    app.mount("/assets", StaticFiles(directory=FRONTEND_DIST / "assets"), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    async def serve_frontend(full_path: str):
        candidate = (FRONTEND_DIST / full_path).resolve()
        if (
            full_path
            and candidate.is_file()
            and candidate.is_relative_to(FRONTEND_DIST)
            and candidate != FRONTEND_DIST
        ):
            return FileResponse(candidate)
        return _render_index_html()
