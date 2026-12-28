export const RATE_PRESETS = Object.freeze({
  balanced: {
    label: "均衡档",
    content: [2000, 4000],
    comment: [2500, 5000],
    cooldownEvery: [30, 40],
    cooldown: [20000, 40000]
  },
  conservative: {
    label: "保守挂机档",
    content: [4000, 8000],
    comment: [6000, 12000],
    cooldownEvery: [25, 25],
    cooldown: [45000, 90000]
  },
  fast: {
    label: "试探快速档",
    content: [1200, 2500],
    comment: [1800, 3200],
    cooldownEvery: [40, 40],
    cooldown: [15000, 25000]
  }
});

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function between([min, max], random) {
  return min + (max - min) * random();
}

export class RateLimiter {
  constructor({
    preset = "balanced",
    sleep = defaultSleep,
    random = Math.random,
    onWait = null
  } = {}) {
    this.preset = RATE_PRESETS[preset] ? preset : "balanced";
    this.config = RATE_PRESETS[this.preset];
    this.sleep = sleep;
    this.random = random;
    this.onWait = onWait;
    this.requestCount = 0;
    this.backoffMultiplier = 1;
    this.consecutiveSuccesses = 0;
    this.cooldownThreshold = Math.round(
      between(this.config.cooldownEvery, this.random)
    );
  }

  setPreset(preset) {
    this.preset = RATE_PRESETS[preset] ? preset : "balanced";
    this.config = RATE_PRESETS[this.preset];
    this.requestCount = 0;
    this.cooldownThreshold = Math.round(
      between(this.config.cooldownEvery, this.random)
    );
    this.backoffMultiplier = 1;
    this.consecutiveSuccesses = 0;
  }

  async wait(kind = "content") {
    this.requestCount += 1;
    if (this.requestCount >= this.cooldownThreshold) {
      const delay = Math.round(between(this.config.cooldown, this.random));
      this.requestCount = 0;
      this.cooldownThreshold = Math.round(
        between(this.config.cooldownEvery, this.random)
      );
      this.onWait?.({ type: "cooldown", delay });
      await this.sleep(delay);
      return { type: "cooldown", delay };
    }

    if (this.random() < 0.12) {
      const delay = Math.round(6000 + this.random() * 6000);
      this.onWait?.({ type: "reading", delay });
      await this.sleep(delay);
      return { type: "reading", delay };
    }

    const range = kind === "comment" ? this.config.comment : this.config.content;
    const delay = Math.round(
      between(range, this.random) * this.backoffMultiplier
    );
    this.onWait?.({ type: "short", delay });
    await this.sleep(delay);
    return { type: "short", delay };
  }

  onRateLimit() {
    this.backoffMultiplier = Math.min(
      2.5,
      this.backoffMultiplier < 1.5 ? 1.5 : this.backoffMultiplier + 0.5
    );
    this.consecutiveSuccesses = 0;
    return this.backoffMultiplier;
  }

  onSuccess() {
    this.consecutiveSuccesses += 1;
    if (this.consecutiveSuccesses >= 30) {
      this.consecutiveSuccesses = 0;
      this.backoffMultiplier = Math.max(
        1,
        Math.round((this.backoffMultiplier - 0.1) * 10) / 10
      );
    }
    return this.backoffMultiplier;
  }
}
