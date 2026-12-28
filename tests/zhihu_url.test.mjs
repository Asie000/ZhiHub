import assert from "node:assert/strict";
import test from "node:test";

import {
  buildZhihuContentUrl,
  buildZhihuRootCommentUrl,
  normalizeZhihuApiUrl
} from "../extension/utils/zhihu-url.js";


test("upgrades Zhihu pagination URLs from HTTP to HTTPS", () => {
  assert.equal(
    normalizeZhihuApiUrl(
      "http://www.zhihu.com/api/v4/members/GalAster/articles?offset=20&limit=20"
    ),
    "https://www.zhihu.com/api/v4/members/GalAster/articles?offset=20&limit=20"
  );
});


test("keeps HTTPS URLs and supports Zhihu subdomains", () => {
  assert.equal(
    normalizeZhihuApiUrl(
      "https://zhuanlan.zhihu.com/api/v4/example?target=a%26b"
    ),
    "https://zhuanlan.zhihu.com/api/v4/example?target=a%26b"
  );
  assert.equal(
    normalizeZhihuApiUrl("//www.zhihu.com/api/v4/me"),
    "https://www.zhihu.com/api/v4/me"
  );
});


test("rejects non-Zhihu request URLs", () => {
  assert.throws(
    () => normalizeZhihuApiUrl("https://example.com/api/v4/members"),
    /只允许请求知乎接口/
  );
});


test("builds plural Zhihu comment resource URLs", () => {
  assert.equal(
    buildZhihuRootCommentUrl("answer", "123"),
    "https://www.zhihu.com/api/v4/comment_v5/answers/123/root_comment?order_by=score&limit=20&offset=0"
  );
  assert.equal(
    buildZhihuRootCommentUrl("ARTICLE", "456"),
    "https://www.zhihu.com/api/v4/comment_v5/articles/456/root_comment?order_by=score&limit=20&offset=0"
  );
  assert.equal(
    buildZhihuRootCommentUrl("pin", "789"),
    "https://www.zhihu.com/api/v4/comment_v5/pins/789/root_comment?order_by=score&limit=20&offset=0"
  );
});


test("builds public Zhihu content page URLs instead of API URLs", () => {
  assert.equal(
    buildZhihuContentUrl("ANSWER", "123", "456"),
    "https://www.zhihu.com/question/456/answer/123"
  );
  assert.equal(
    buildZhihuContentUrl("answer", "123"),
    "https://www.zhihu.com/answer/123"
  );
  assert.equal(
    buildZhihuContentUrl("ARTICLE", "789"),
    "https://zhuanlan.zhihu.com/p/789"
  );
  assert.equal(
    buildZhihuContentUrl("PIN", "987"),
    "https://www.zhihu.com/pin/987"
  );
});
