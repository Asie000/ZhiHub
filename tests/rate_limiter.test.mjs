import assert from "node:assert/strict";
import test from "node:test";

import { RATE_PRESETS, RateLimiter } from "../extension/utils/rate_limiter.js";


test("rate presets match the requested three profiles", () => {
  assert.deepEqual(RATE_PRESETS.balanced.content, [2000, 4000]);
  assert.deepEqual(RATE_PRESETS.balanced.comment, [2500, 5000]);
  assert.deepEqual(RATE_PRESETS.balanced.cooldown, [20000, 40000]);
  assert.deepEqual(RATE_PRESETS.conservative.comment, [6000, 12000]);
  assert.deepEqual(RATE_PRESETS.fast.cooldown, [15000, 25000]);
});


test("rate limiter applies cooldown, reading pause and adaptive backoff", async () => {
  const waits = [];
  const limiter = new RateLimiter({
    preset: "balanced",
    random: () => 0.5,
    sleep: async (ms) => waits.push(ms)
  });
  limiter.cooldownThreshold = 2;
  await limiter.wait("content");
  await limiter.wait("content");
  assert.equal(waits.length, 2);
  assert.ok(waits[0] >= 2000 && waits[0] <= 4000);
  assert.ok(waits[1] >= 20000 && waits[1] <= 40000);

  limiter.onRateLimit();
  assert.equal(limiter.backoffMultiplier, 1.5);
  limiter.onRateLimit();
  assert.equal(limiter.backoffMultiplier, 2);
  for (let index = 0; index < 30; index += 1) limiter.onSuccess();
  assert.equal(limiter.backoffMultiplier, 1.9);
});


test("reading pause occurs with the 12 percent branch", async () => {
  const waits = [];
  const limiter = new RateLimiter({
    random: () => 0.05,
    sleep: async (ms) => waits.push(ms)
  });
  limiter.cooldownThreshold = 99;
  const result = await limiter.wait("comment");
  assert.equal(result.type, "reading");
  assert.ok(waits[0] >= 6000 && waits[0] <= 12000);
});
