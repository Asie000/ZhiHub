from __future__ import annotations

import io
import json
import re
import zipfile
from collections import defaultdict
from datetime import datetime
from typing import Any, BinaryIO

from .cleaner import clean_content
from ..utils import normalize_zhihu_content_url


TYPE_LABELS = {
    "ANSWER": "回答",
    "ARTICLE": "文章",
    "PIN": "想法",
}


def _value(obj: Any, key: str, default: Any = None) -> Any:
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def _yaml_value(value: Any) -> str:
    if value is None:
        return '""'
    if isinstance(value, (bool, int, float)):
        return str(value).lower() if isinstance(value, bool) else str(value)
    return json.dumps(str(value), ensure_ascii=False)


def _parse_tags(raw: Any) -> list[str]:
    if isinstance(raw, list):
        return [str(item) for item in raw if str(item).strip()]
    try:
        parsed = json.loads(raw or "[]")
        return [str(item) for item in parsed] if isinstance(parsed, list) else []
    except (json.JSONDecodeError, TypeError):
        return []


def safe_filename(title: str, uid: str, created_time: str = "") -> str:
    title = re.sub(r'[\\/:*?"<>|\r\n]+', "_", str(title or "未命名")).strip(" ._")
    title = re.sub(r"\s+", "_", title)
    title = re.sub(r"_+", "_", title)
    title = title[:40] or "未命名"
    date_text = ""
    raw_time = str(created_time or "")
    if raw_time:
        match = re.match(r"(\d{4})[-/](\d{1,2})[-/](\d{1,2})", raw_time)
        if match:
            date_text = f"{match.group(1)}-{int(match.group(2)):02d}-{int(match.group(3)):02d}"
    if not date_text:
        date_text = datetime.now().strftime("%Y-%m-%d")
    clean_uid = re.sub(r"[^a-zA-Z0-9_-]", "_", uid)
    return f"{date_text}_{title}_{clean_uid}.md"


def _frontmatter(content: Any) -> str:
    tags = _parse_tags(_value(content, "ai_tags", "[]"))
    category = _value(content, "ai_category") or "未分类"
    score = _value(content, "ai_score")
    source_url = normalize_zhihu_content_url(_value(content, "url", ""))
    lines = [
        "---",
        f"title: {_yaml_value(_value(content, 'title', '未命名'))}",
        f"type: {_yaml_value(_value(content, 'type', 'ANSWER'))}",
        f"author: {_yaml_value(_value(content, 'author_name', _value(content, 'author_token', '')))}",
        f"category: {_yaml_value(category)}",
        f"ai_score: {_yaml_value(score)}",
        f"tags: {json.dumps(tags, ensure_ascii=False)}",
        f"url: {_yaml_value(source_url)}",
        f"created: {_yaml_value(_value(content, 'created_time', ''))}",
        f"voteups: {int(_value(content, 'voteup_count', 0) or 0)}",
        "---",
        "",
    ]
    return "\n".join(lines)


def render_note(content: Any, comments: list[Any] | None = None) -> str:
    title = _value(content, "title", "未命名") or "未命名"
    summary = _value(content, "ai_summary")
    source_url = normalize_zhihu_content_url(_value(content, "url", ""))
    body = clean_content(
        _value(content, "raw_content", ""),
        _value(content, "type", "ANSWER"),
    )
    parts = [_frontmatter(content), f"# {title}", ""]
    if source_url:
        parts.extend([f"> **原文链接**：[在知乎查看原文]({source_url})", ""])
    if summary:
        parts.extend([f"> **AI 摘要**：{summary}", ""])
    parts.extend([body.strip(), ""])
    if comments:
        parts.extend(["## 热门评论", ""])
        for comment in comments:
            author = _value(comment, "author_name", "匿名用户") or "匿名用户"
            text = _value(comment, "content", "").strip()
            likes = int(_value(comment, "like_count", 0) or 0)
            if text:
                parts.append(f"- **{author}**（{likes} 赞）：{text}")
        parts.append("")
    return "\n".join(parts).rstrip() + "\n"


def _group_key(content: Any, group_by: str) -> str:
    if group_by == "type":
        content_type = str(_value(content, "type", "ANSWER"))
        return TYPE_LABELS.get(content_type, content_type)
    return str(_value(content, "ai_category") or "未分类")


def _moc(entries: list[tuple[Any, str]], group_by: str) -> str:
    groups: dict[str, list[tuple[Any, str]]] = defaultdict(list)
    for content, path in entries:
        groups[_group_key(content, group_by)].append((content, path))

    lines = ["# AI 精选总览", "", f"共导出 {len(entries)} 篇内容。", ""]
    for group_name in sorted(groups):
        lines.extend(
            [
                f"## {group_name}",
                "",
                "| 内容 | 原文 | 评分 | 赞同 | AI 摘要 |",
                "| --- | --- | ---: | ---: | --- |",
            ]
        )
        for content, path in sorted(
            groups[group_name],
            key=lambda pair: (
                -int(_value(pair[0], "ai_score", 0) or 0),
                str(_value(pair[0], "title", "")),
            ),
        ):
            title = str(_value(content, "title", "未命名")).replace("|", "\\|")
            summary = str(_value(content, "ai_summary", "") or "").replace("|", "\\|")
            score = _value(content, "ai_score", "-")
            votes = int(_value(content, "voteup_count", 0) or 0)
            source_url = normalize_zhihu_content_url(_value(content, "url", "")).replace(
                ")", "%29"
            ).replace("|", "%7C")
            source_link = f"[知乎原文]({source_url})" if source_url else "—"
            lines.append(
                f"| [{title}]({path}) | {source_link} | {score} | {votes} | {summary} |"
            )
        lines.append("")
    return "\n".join(lines).rstrip() + "\n"


class ExportZipWriter:
    """增量写入 ZIP 的构建器：目录索引只保留轻量字段，原始正文随批次释放。"""

    def __init__(self, fileobj: BinaryIO, group_by: str = "category") -> None:
        self._fileobj = fileobj
        self._group_by = group_by
        self._archive = zipfile.ZipFile(fileobj, "w", zipfile.ZIP_DEFLATED)
        self._entries: list[tuple[dict[str, Any], str]] = []
        self._closed = False

    def add_batch(
        self,
        contents: list[Any],
        comments_by_uid: dict[str, list[Any]],
    ) -> None:
        for content in contents:
            uid = str(_value(content, "uid"))
            filename = safe_filename(
                str(_value(content, "title", "")),
                uid,
                str(_value(content, "created_time", "")),
            )
            group = _group_key(content, self._group_by)
            safe_group = re.sub(r'[\\/:*?"<>|]+', "_", group)
            path = f"{safe_group}/{filename}" if safe_group else filename
            markdown = render_note(content, comments_by_uid.get(uid, []))
            self._archive.writestr(path, markdown.encode("utf-8"))
            self._entries.append(
                (
                    {
                        "uid": uid,
                        "title": _value(content, "title", "未命名"),
                        "type": _value(content, "type", "ANSWER"),
                        "ai_score": _value(content, "ai_score"),
                        "ai_summary": _value(content, "ai_summary", ""),
                        "ai_category": _value(content, "ai_category"),
                        "voteup_count": _value(content, "voteup_count", 0),
                        "url": _value(content, "url", ""),
                    },
                    path,
                )
            )

    def close(self) -> None:
        if self._closed:
            return
        self._archive.writestr(
            "00_AI精选总览.md",
            _moc(self._entries, self._group_by).encode("utf-8"),
        )
        self._archive.close()
        self._closed = True

    def abort(self) -> None:
        self._closed = True
        try:
            self._archive.close()
        except (OSError, ValueError):
            pass


def build_export_zip(
    contents: list[Any],
    comments_by_uid: dict[str, list[Any]],
    *,
    group_by: str = "category",
    preserve_structure: bool = False,
) -> bytes:
    buffer = io.BytesIO()
    entries: list[tuple[Any, str]] = []
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for content in contents:
            uid = str(_value(content, "uid"))
            filename = safe_filename(
                str(_value(content, "title", "")),
                uid,
                str(_value(content, "created_time", "")),
            )
            group = _group_key(content, group_by)
            archive_group = filename.split("_", 1)[0] if preserve_structure else group
            safe_group = re.sub(r'[\\/:*?"<>|]+', "_", archive_group)
            path = f"{safe_group}/{filename}" if safe_group else filename
            markdown = render_note(content, comments_by_uid.get(uid, []))
            archive.writestr(path, markdown.encode("utf-8"))
            entries.append((content, path))

        archive.writestr(
            "00_AI精选总览.md",
            _moc(entries, group_by).encode("utf-8"),
        )
    return buffer.getvalue()
