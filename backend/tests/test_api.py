from __future__ import annotations

import io
import zipfile

from fastapi.testclient import TestClient

from app.main import app
from app.security import get_or_create_token


def test_full_ingest_radar_task_library_and_export_contract():
    with TestClient(app, base_url="http://127.0.0.1:8765", headers={"X-ZhiVault-Token": get_or_create_token()}) as client:
        health = client.get("/api/health")
        assert health.status_code == 200
        assert health.json()["status"] == "ok"

        follows = {
            "authors": [
                {"url_token": "l1", "name": "一级好友", "is_l1_following": True},
                {"url_token": "target", "name": "目标答主", "headline": "写技术文章", "follower_count": 500},
                {"url_token": "other", "name": "另一位答主"},
            ],
            "edges": [
                {"from_token": "l1", "to_token": "target"},
                {"from_token": "other", "to_token": "target"},
            ],
        }
        response = client.post("/api/ingest/follows", json=follows)
        assert response.status_code == 200
        assert response.json()["authors_written"] == 3

        sources = client.get("/api/radar/sources").json()["items"]
        assert {item["url_token"] for item in sources} == {"l1", "other"}
        source_ranking = client.get(
            "/api/radar/ranking?exclude_l1=true&source_token=l1"
        ).json()
        assert source_ranking["total"] == 1
        assert source_ranking["items"][0]["url_token"] == "target"
        assert source_ranking["items"][0]["co_follow_count"] == 1
        assert (
            client.get(
                "/api/radar/ranking?exclude_l1=true&min_followers=600"
            ).json()["total"]
            == 0
        )

        radar = client.get("/api/radar/ranking?exclude_l1=true&search=技术")
        assert radar.status_code == 200
        assert radar.json()["total"] == 1
        assert radar.json()["items"][0]["url_token"] == "target"
        assert radar.json()["items"][0]["co_follow_count"] == 2

        task_response = client.post(
            "/api/tasks",
            json={"target": "https://www.zhihu.com/people/target", "mode": "FULL"},
        )
        assert task_response.status_code == 200
        task = task_response.json()
        claimed = client.get("/api/tasks/next").json()
        assert claimed["id"] == task["id"]
        assert claimed["status"] == "RUNNING"

        content = {
            "uid": "answer_1001",
            "author_token": "target",
            "type": "ANSWER",
            "title": "测试回答",
            "raw_content": "<p>这是一段足够长的正文内容，用来测试清洗、入库和导出。</p>",
            "voteup_count": 30,
            "comment_count": 1,
            "url": "/question/1/answer/1001",
            "created_time": "2024-01-01T00:00:00Z",
        }
        first = client.post("/api/ingest/contents", json={"contents": [content]})
        assert first.json() == {"inserted_count": 1, "existing_uids": []}
        second = client.post("/api/ingest/contents", json={"contents": [content]})
        assert second.json()["inserted_count"] == 0
        assert second.json()["existing_uids"] == ["answer_1001"]

        pending = client.get(f"/api/tasks/{task['id']}/pending-comments").json()
        assert pending == [{"uid": "answer_1001", "type": "answer", "source_id": "1001"}]
        comments = client.post(
            "/api/ingest/comments",
            json={
                "comments": [
                    {
                        "comment_id": "answer_1001_c1",
                        "content_uid": "answer_1001",
                        "author_name": "评论者",
                        "content": "写得好",
                        "like_count": 9,
                    }
                ],
                "synced_uids": ["answer_1001"],
            },
        )
        assert comments.status_code == 200
        assert comments.json()["contents_marked"] == 1

        listing = client.get("/api/contents?author_token=target&q=测试回答").json()
        assert listing["total"] == 1
        item = listing["items"][0]
        assert item["comments_synced"] is True
        assert item["url"] == "https://www.zhihu.com/question/1/answer/1001"
        authors = client.get("/api/contents/authors").json()["items"]
        assert any(
            row["url_token"] == "target" and row["content_count"] >= 1
            for row in authors
        )
        assert (
            client.get("/api/contents?author_token=target&min_comments=1").json()[
                "total"
            ]
            == 1
        )
        detail = client.get("/api/contents/answer_1001").json()
        assert detail["url"] == "https://www.zhihu.com/question/1/answer/1001"
        assert "这是一段足够长的正文" in detail["markdown"]
        assert detail["comments"][0]["content"] == "写得好"

        patch = client.patch(
            "/api/contents/answer_1001",
            json={
                "ai_category": "软件开发与架构",
                "ai_keep": True,
                "ai_score": 8,
            },
        )
        assert patch.status_code == 200
        assert patch.json()["ai_score"] == 8
        categories = client.get("/api/contents/categories").json()["items"]
        assert any(
            row["name"] == "软件开发与架构" and row["content_count"] >= 1
            for row in categories
        )
        filtered = client.get(
            "/api/contents?author_token=target&type=ANSWER"
            "&ai_category=软件开发与架构&min_text_len=10"
        ).json()
        assert any(row["uid"] == "answer_1001" for row in filtered["items"])

        selected_export = client.post(
            "/api/export/zip",
            json={
                "author_token": "target",
                "type": "ANSWER",
                "ai_category": "软件开发与架构",
                "group_by": "type",
            },
        )
        selected_archive = zipfile.ZipFile(io.BytesIO(selected_export.content))
        assert any(
            name.endswith("answer_1001.md")
            for name in selected_archive.namelist()
        )

        config = client.get("/api/ai/config").json()
        assert config["reasoning_effort"] == "low"
        config["min_text_len"] = 0
        config["api_key"] = ""
        saved = client.put("/api/ai/config", json=config)
        assert saved.status_code == 200
        assert "api_key" not in saved.json() or saved.json().get("api_key") in {"", None}

        estimate = client.get("/api/ai/estimate").json()
        assert "estimated_input_tokens" in estimate

        unfiltered_export = client.post("/api/export/zip", json={})
        assert unfiltered_export.status_code == 200
        unfiltered_archive = zipfile.ZipFile(io.BytesIO(unfiltered_export.content))
        assert any(
            name.endswith("answer_1001.md") for name in unfiltered_archive.namelist()
        )

        exported = client.post(
            "/api/export/zip",
            json={"ai_keep": True, "group_by": "category"},
        )
        assert exported.status_code == 200
        archive = zipfile.ZipFile(io.BytesIO(exported.content))
        assert "00_AI精选总览.md" in archive.namelist()
        note_name = next(name for name in archive.namelist() if name.endswith("answer_1001.md"))
        note = archive.read(note_name).decode("utf-8")
        assert "[在知乎查看原文](https://www.zhihu.com/question/1/answer/1001)" in note
