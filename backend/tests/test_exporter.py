from __future__ import annotations

import io
import zipfile
from types import SimpleNamespace

from app.services.exporter import build_export_zip, render_note, safe_filename
from app.utils import normalize_zhihu_content_url


def make_content(**overrides):
    values = {
        "uid": "answer_123",
        "author_token": "alice",
        "author_name": "Alice",
        "type": "ANSWER",
        "title": "如何/学习: Python?",
        "raw_content": "<p>正文内容</p><img data-original='https://pic1.zhimg.com/a.jpg'>",
        "plain_text_len": 100,
        "voteup_count": 88,
        "comment_count": 3,
        "comments_synced": 1,
        "is_paywalled": 0,
        "url": "https://www.zhihu.com/question/1/answer/123",
        "created_time": "2024-05-02T08:00:00Z",
        "updated_time": "",
        "ai_status": "DONE",
        "ai_keep": 1,
        "ai_score": 9,
        "ai_category": "技术工程",
        "ai_tags": '["Python", "学习"]',
        "ai_summary": "一篇关于 Python 的摘要",
        "ai_error": None,
        "is_trashed": 0,
        "ingested_at": "2024-05-03T08:00:00Z",
    }
    values.update(overrides)
    return SimpleNamespace(**values)


def test_safe_filename_strips_illegal_chars_and_date():
    name = safe_filename("如何/学习: Python?", "answer_123", "2024-05-02T08:00:00Z")
    assert name == "2024-05-02_如何_学习_Python_answer_123.md"


def test_render_note_has_frontmatter_summary_and_comments():
    content = make_content()
    comment = SimpleNamespace(author_name="Bob", content="很有启发", like_count=12)
    markdown = render_note(content, [comment])
    assert markdown.startswith("---\n")
    assert 'category: "技术工程"' in markdown
    assert "> **AI 摘要**：一篇关于 Python 的摘要" in markdown
    assert "## 热门评论" in markdown
    assert "**Bob**（12 赞）：很有启发" in markdown
    assert "https://pic1.zhimg.com/a.jpg" in markdown
    assert "> **原文链接**：[在知乎查看原文](https://www.zhihu.com/question/1/answer/123)" in markdown


def test_render_note_absolutizes_legacy_http_original_link():
    content = make_content(url="http://zhuanlan.zhihu.com/p/42")
    markdown = render_note(content)
    assert 'url: "https://zhuanlan.zhihu.com/p/42"' in markdown
    assert "[在知乎查看原文](https://zhuanlan.zhihu.com/p/42)" in markdown


def test_normalizes_zhihu_api_urls_to_public_pages():
    assert (
        normalize_zhihu_content_url(
            "http://www.zhihu.com/api/v4/answers/123?include=question"
        )
        == "https://www.zhihu.com/answer/123"
    )
    assert (
        normalize_zhihu_content_url(
            "https://api.zhihu.com/api/v4/articles/456?include=title"
        )
        == "https://zhuanlan.zhihu.com/p/456"
    )
    assert (
        normalize_zhihu_content_url("/pins/789")
        == "https://www.zhihu.com/pin/789"
    )


def test_export_zip_groups_by_category_and_builds_moc():
    content = make_content()
    payload = build_export_zip([content], {content.uid: []}, group_by="category")
    archive = zipfile.ZipFile(io.BytesIO(payload))
    names = archive.namelist()
    assert "00_AI精选总览.md" in names
    assert any(name.startswith("技术工程/") for name in names)
    moc = archive.read("00_AI精选总览.md").decode("utf-8")
    assert "## 技术工程" in moc
    assert "answer_123.md" in moc
    assert "一篇关于 Python 的摘要" in moc
    assert "[知乎原文](https://www.zhihu.com/question/1/answer/123)" in moc
