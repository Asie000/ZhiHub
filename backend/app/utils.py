from __future__ import annotations

import re
from datetime import datetime, timezone
from urllib.parse import unquote, urlparse


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def parse_author_token(value: str) -> str:
    raw = (value or "").strip()
    if not raw:
        return ""
    if raw.startswith("@"):
        return raw[1:].strip()
    if "zhihu.com" not in raw:
        return raw.strip("/")

    candidate = raw if re.match(r"^https?://", raw, re.I) else f"https://{raw}"
    parsed = urlparse(candidate)
    match = re.search(r"/(?:people|org)/([^/?#]+)", parsed.path, re.I)
    return unquote(match.group(1)) if match else ""


def normalize_zhihu_content_url(value: str) -> str:
    raw = (value or "").strip()
    if not raw:
        return ""
    if raw.startswith("//"):
        raw = f"https:{raw}"
    elif raw.startswith("/"):
        raw = f"https://www.zhihu.com{raw}"
    parsed = urlparse(raw)
    if not parsed.hostname or not (
        parsed.hostname == "zhihu.com" or parsed.hostname.endswith(".zhihu.com")
    ):
        return raw

    path = parsed.path.rstrip("/")
    answer_match = re.search(r"/api/v4/answers/([^/]+)$", path, re.I)
    if answer_match:
        return f"https://www.zhihu.com/answer/{answer_match.group(1)}"
    article_match = re.search(r"/api/v4/articles/([^/]+)$", path, re.I)
    if article_match:
        return f"https://zhuanlan.zhihu.com/p/{article_match.group(1)}"
    pin_match = re.search(r"/api/v4/pins/([^/]+)$", path, re.I)
    if pin_match:
        return f"https://www.zhihu.com/pin/{pin_match.group(1)}"
    legacy_pin_match = re.search(r"/pins/([^/]+)$", path, re.I)
    if legacy_pin_match:
        parsed = parsed._replace(
            scheme="https",
            netloc="www.zhihu.com",
            path=f"/pin/{legacy_pin_match.group(1)}",
            query="",
            fragment="",
        )
        return parsed.geturl()

    return parsed._replace(scheme="https").geturl()


def clamp(value: int, low: int, high: int) -> int:
    return max(low, min(high, int(value)))
