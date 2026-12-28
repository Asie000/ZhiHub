from __future__ import annotations

import asyncio
import ipaddress
import socket
from urllib.parse import urljoin, urlparse

import httpx
from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import Response


router = APIRouter(prefix="/api/proxy", tags=["proxy"])

ALLOWED_HOST_SUFFIXES = ("zhimg.com",)
ALLOWED_IMAGE_TYPES = {
    "image/jpeg",
    "image/jpg",
    "image/png",
    "image/webp",
    "image/gif",
    "image/avif",
    "image/bmp",
    "image/x-icon",
    "image/vnd.microsoft.icon",
}
MAX_IMAGE_BYTES = 12 * 1024 * 1024
MAX_REDIRECTS = 3
REDIRECT_STATUS_CODES = {301, 302, 303, 307, 308}


def _allowed_image_host(hostname: str) -> bool:
    host = (hostname or "").lower().strip(".")
    return any(host == suffix or host.endswith(f".{suffix}") for suffix in ALLOWED_HOST_SUFFIXES)


def _validate_image_url(url: str) -> str:
    parsed = urlparse(url)
    if (
        parsed.scheme not in {"http", "https"}
        or parsed.username
        or parsed.password
        or not _allowed_image_host(parsed.hostname or "")
    ):
        raise HTTPException(status_code=400, detail="仅允许代理 zhimg.com 图床 HTTP/HTTPS 地址")
    return url


async def _ensure_public_dns(url: str) -> None:
    parsed = urlparse(url)
    host = parsed.hostname or ""
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    try:
        infos = await asyncio.to_thread(
            socket.getaddrinfo, host, port, type=socket.SOCK_STREAM
        )
    except OSError as error:
        raise HTTPException(status_code=502, detail="图片域名 DNS 解析失败") from error

    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_reserved
            or ip.is_multicast
            or ip.is_unspecified
        ):
            raise HTTPException(status_code=403, detail="禁止代理解析到内网或保留地址的图片 URL")


@router.get("/image")
async def proxy_image(url: str = Query(..., min_length=8)):
    current_url = _validate_image_url(url)
    headers = {
        "Referer": "https://www.zhihu.com/",
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 Chrome/131.0 Safari/537.36"
        ),
        "Accept": "image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.8",
    }

    try:
        async with httpx.AsyncClient(
            follow_redirects=False,
            timeout=httpx.Timeout(20.0),
        ) as client:
            response: httpx.Response | None = None
            for _ in range(MAX_REDIRECTS + 1):
                await _ensure_public_dns(current_url)
                async with client.stream("GET", current_url, headers=headers) as streamed:
                    if streamed.status_code in REDIRECT_STATUS_CODES:
                        location = streamed.headers.get("location", "")
                        if not location:
                            raise HTTPException(status_code=502, detail="图片重定向缺少 Location")
                        current_url = _validate_image_url(urljoin(current_url, location))
                        continue

                    streamed.raise_for_status()
                    content_type = (
                        streamed.headers.get("content-type", "").split(";")[0].strip().lower()
                    )
                    if content_type not in ALLOWED_IMAGE_TYPES:
                        raise HTTPException(status_code=415, detail=f"上游返回的不是允许的图片类型：{content_type or '未知'}")

                    content_length = streamed.headers.get("content-length")
                    if content_length and content_length.isdigit() and int(content_length) > MAX_IMAGE_BYTES:
                        raise HTTPException(status_code=413, detail="图片体积超过 12MB 限制")

                    chunks = bytearray()
                    async for chunk in streamed.aiter_bytes():
                        chunks.extend(chunk)
                        if len(chunks) > MAX_IMAGE_BYTES:
                            raise HTTPException(status_code=413, detail="图片体积超过 12MB 限制")
                    response = Response(
                        content=bytes(chunks),
                        media_type=content_type,
                        headers={"Cache-Control": "public, max-age=86400"},
                    )
                    break

            if response is None:
                raise HTTPException(status_code=502, detail="图片重定向次数过多")
            return response
    except HTTPException:
        raise
    except httpx.HTTPStatusError as error:
        raise HTTPException(
            status_code=502,
            detail=f"图床上游返回错误（{error.response.status_code}）",
        ) from error
    except httpx.HTTPError as error:
        raise HTTPException(status_code=502, detail=f"图片代理失败：{error}") from error
