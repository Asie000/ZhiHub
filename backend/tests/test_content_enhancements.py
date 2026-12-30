from __future__ import annotations

from fastapi.testclient import TestClient

from app.main import app
from app.security import get_or_create_token


def test_content_stats_batch_and_delete():
    headers = {"X-ZhiVault-Token": get_or_create_token()}
    with TestClient(app, base_url="http://127.0.0.1:8765", headers=headers) as client:
        before = client.get("/api/contents/stats").json()

        payload = {
            "contents": [
                {
                    "uid": "answer_enh_s1",
                    "author_token": "alice_enh",
                    "type": "ANSWER",
                    "title": "深度回答一",
                    "raw_content": "<p>非常有价值的内容测试一</p>",
                    "voteup_count": 120,
                    "comment_count": 10,
                    "url": "https://www.zhihu.com/question/101/answer/101",
                },
                {
                    "uid": "article_enh_s2",
                    "author_token": "alice_enh",
                    "type": "ARTICLE",
                    "title": "深度文章二",
                    "raw_content": "<p>非常有价值的内容测试二</p>",
                    "voteup_count": 80,
                    "comment_count": 5,
                    "url": "https://zhuanlan.zhihu.com/p/102",
                },
            ]
        }
        r = client.post("/api/ingest/contents", json=payload)
        assert r.status_code == 200

        s = client.get("/api/contents/stats").json()
        assert s["total"] == before["total"] + 2
        assert s["active"] == before["active"] + 2
        assert s["by_type"].get("ANSWER", 0) == before["by_type"].get("ANSWER", 0) + 1
        assert s["by_type"].get("ARTICLE", 0) == before["by_type"].get("ARTICLE", 0) + 1

        # Batch update keep & trash
        b = client.post(
            "/api/contents/batch",
            json={"uids": ["answer_enh_s1", "article_enh_s2"], "ai_keep": True},
        )
        assert b.status_code == 200
        assert b.json()["updated"] == 2

        b2 = client.post(
            "/api/contents/batch",
            json={"uids": ["article_enh_s2"], "is_trashed": True},
        )
        assert b2.status_code == 200
        s2 = client.get("/api/contents/stats").json()
        assert s2["active"] == before["active"] + 1
        assert s2["trashed"] == before["trashed"] + 1
        assert s2["kept_count"] == before["kept_count"] + 1

        # Hard delete both test entries so shared test DB stays clean
        d = client.delete("/api/contents/article_enh_s2")
        assert d.status_code == 200
        assert client.get("/api/contents/article_enh_s2").status_code == 404
        assert client.delete("/api/contents/article_enh_s2").status_code == 404
        assert client.delete("/api/contents/answer_enh_s1").status_code == 200
        s3 = client.get("/api/contents/stats").json()
        assert s3["total"] == before["total"]
