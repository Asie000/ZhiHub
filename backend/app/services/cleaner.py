from __future__ import annotations

import json
import re
from urllib.parse import parse_qs, quote, urlparse

from bs4 import BeautifulSoup
from markdownify import markdownify


def _absolutize_url(value: str) -> str:
    url = (value or "").strip()
    if url.startswith("//"):
        return f"https:{url}"
    if url.startswith("/"):
        return f"https://www.zhihu.com{url}"
    return url


def _safe_link_url(value: str, allow_anchor: bool = False) -> str:
    url = _absolutize_url(value)
    if not url:
        return ""
    if allow_anchor and url.startswith("#"):
        return url
    # 去掉控制字符，防止 javascript\t: 之类的绕过
    probe = re.sub(r"[\x00-\x20]+", "", url).lower()
    scheme = probe.split(":", 1)[0] if ":" in probe else ""
    if scheme not in {"http", "https"}:
        return ""
    return url


def _decode_zhihu_link(href: str) -> str:
    raw = _absolutize_url(href)
    if not raw:
        return ""
    try:
        parsed = urlparse(raw)
        if parsed.hostname == "link.zhihu.com" and parsed.scheme in {"http", "https"}:
            # parse_qs 已完成一次 percent 解码，不要重复 unquote
            target = parse_qs(parsed.query).get("target", [""])[0]
            return _safe_link_url(target, allow_anchor=True) if target else _safe_link_url(raw)
    except ValueError:
        return ""
    return _safe_link_url(raw, allow_anchor=True)


def _rewrite_image(src: str, proxy_base: str | None) -> str:
    if not proxy_base:
        return src
    return f"{proxy_base.rstrip('/')}?url={quote(src, safe='')}"


def html_to_markdown(raw_html: str, proxy_base: str | None = None) -> str:
    soup = BeautifulSoup(raw_html or "", "html.parser")
    for noscript in soup.find_all("noscript"):
        noscript.decompose()
    for tag in soup.find_all(["script", "style"]):
        tag.decompose()

    for image in list(soup.find_all("img")):
        formula = image.get("data-formula")
        if formula:
            classes = " ".join(image.get("class") or []).lower()
            display = (
                image.get("data-formula-type") in {"block", "display"}
                or "eeimg-block" in classes
                or image.get("data-display") == "block"
            )
            replacement = (
                f"\n$$\n{formula}\n$$\n" if display else f"${formula}$"
            )
            image.replace_with(replacement)
            continue

        candidates = [
            image.get("data-original"),
            image.get("data-actualsrc"),
            image.get("src"),
        ]
        source = next(
            (
                _absolutize_url(value)
                for value in candidates
                if value
                and not str(value).strip().lower().startswith("data:image/")
            ),
            "",
        )
        if not source:
            image.decompose()
            continue
        image["src"] = _rewrite_image(source, proxy_base)
        for attribute in ("data-original", "data-actualsrc", "loading", "srcset"):
            image.attrs.pop(attribute, None)

    for anchor in soup.find_all("a"):
        href = anchor.get("href")
        if href:
            decoded = _decode_zhihu_link(str(href))
            if decoded:
                anchor["href"] = decoded
            else:
                anchor.attrs.pop("href", None)

    cleaned = markdownify(
        str(soup),
        heading_style="ATX",
        bullets="-",
        strong_em_symbol="*",
        strip=["script", "style", "noscript"],
    )
    lines = [line.rstrip() for line in cleaned.replace("\xa0", " ").splitlines()]
    compact: list[str] = []
    blank = False
    for line in lines:
        if not line:
            if compact and not blank:
                compact.append("")
            blank = True
            continue
        compact.append(line)
        blank = False
    return "\n".join(compact).strip()


def _load_pin_blocks(raw_content: str | list | dict) -> list[dict] | dict:
    if isinstance(raw_content, (list, dict)):
        return raw_content
    try:
        parsed = json.loads(raw_content or "[]")
        return parsed if isinstance(parsed, (list, dict)) else []
    except Exception:
        return []


def pin_to_markdown(
    raw_content: str | list | dict,
    depth: int = 0,
    proxy_base: str | None = None,
) -> str:
    parsed = _load_pin_blocks(raw_content)
    if isinstance(parsed, dict):
        blocks = parsed.get("content") or parsed.get("blocks") or []
        if not isinstance(blocks, list):
            blocks = []
        origin_pin = parsed.get("origin_pin")
    else:
        blocks = parsed
        origin_pin = None

    parts: list[str] = []
    for block in blocks:
        if not isinstance(block, dict):
            continue
        block_type = str(block.get("type", "")).lower()
        if block_type in {"text", "rich_text"}:
            text = str(block.get("text") or block.get("content") or "").strip()
            if text:
                parts.append(text)
        elif block_type in {"image", "img"}:
            source = _absolutize_url(
                str(block.get("url") or block.get("src") or block.get("original_url") or "")
            )
            if source:
                source = _rewrite_image(source, proxy_base)
                caption = str(block.get("caption") or block.get("title") or "").strip()
                parts.append(f"![{caption}]({source})")
        elif block_type in {"link", "link_card"}:
            url = _safe_link_url(str(block.get("url") or block.get("href") or ""))
            title = str(block.get("title") or block.get("text") or url).strip()
            if url:
                parts.append(f"[{title}]({url.replace(')', '%29')})")
            else:
                fallback = str(block.get("title") or block.get("text") or "").strip()
                if fallback:
                    parts.append(fallback)
        elif block_type in {"quote", "blockquote"}:
            text = str(block.get("text") or block.get("content") or "").strip()
            if text:
                parts.append("\n".join(f"> {line}" for line in text.splitlines()))
        else:
            text = str(block.get("text") or block.get("content") or "").strip()
            if text:
                parts.append(text)

    if origin_pin and depth < 4:
        nested = pin_to_markdown(origin_pin, depth + 1, proxy_base).strip()
        if nested:
            quoted = "\n".join(f"> {line}" if line else ">" for line in nested.splitlines())
            parts.append(f"> **转发自**\n>\n{quoted}")

    return "\n\n".join(part for part in parts if part).strip()


def clean_content(raw_content: str, content_type: str, proxy_base: str | None = None) -> str:
    if str(content_type).upper() == "PIN":
        return pin_to_markdown(raw_content, proxy_base=proxy_base)
    return html_to_markdown(raw_content, proxy_base=proxy_base)


def plain_text_from_raw(raw_content: str, content_type: str) -> str:
    if str(content_type).upper() == "PIN":
        return pin_to_markdown(raw_content)
    soup = BeautifulSoup(raw_content or "", "html.parser")
    for tag in soup.find_all(["noscript", "script", "style"]):
        tag.decompose()
    return " ".join(soup.get_text(" ", strip=True).split())


def plain_text_len(raw_content: str, content_type: str) -> int:
    return len(plain_text_from_raw(raw_content, content_type))


def looks_paywalled(raw_content: str) -> bool:
    text = str(raw_content or "")
    return "盐选" in text and ("继续阅读" in text or "付费" in text or "会员" in text)
