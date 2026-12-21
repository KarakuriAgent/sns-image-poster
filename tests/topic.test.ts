import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { env } from "../src/config/env.js";
import { presetSchema } from "../src/config/preset-schema.js";
import { TopicFetchError } from "../src/errors/index.js";
import { TwitterApiIoProvider } from "../src/providers/topic/twitter-api-io.js";
import { TwitterApiIoAnalyticsProvider } from "../src/providers/analytics/twitter-api-io.js";

vi.mock("../src/config/env.js", () => ({
  env: {
    X_TOPIC_SOURCE_ACCOUNT: "today_norma",
    TOPIC_SEARCH_KEYWORD: "今日は",
    TOPIC_PATTERN: "^今日は(.+の日)です！",
    TZ: "Asia/Tokyo",
  },
}));
vi.mock("../src/lib/logger.js", () => ({ logger: { info: vi.fn() } }));

const request = vi.fn<typeof fetch>();
const tweet = { id: "42", text: "今日は猫の日です！", author: { userName: "today_norma" } };

beforeEach(() => {
  Object.assign(env, { TOPIC_PROVIDER: "blipbird", BLIPBIRD_API_KEY: "new-key", TWITTER_API_IO_KEY: "old-key" });
  vi.stubGlobal("fetch", request.mockReset());
  vi.useFakeTimers().setSystemTime(new Date("2026-02-21T18:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("プリセットで選択した検索先にだけ、東京の当日分を1回問い合わせる", async () => {
  expect(presetSchema.parse({ topicProvider: "blipbird" }).topicProvider).toBe("blipbird");
  request.mockResolvedValue(Response.json({ tweets: [tweet], has_next_page: true, next_cursor: "more" }));
  await expect(new TwitterApiIoProvider().getTopic()).resolves.toMatchObject({
    topicText: "猫の日", tweetUrl: "https://x.com/today_norma/status/42",
  });
  expect(request).toHaveBeenCalledTimes(1);
  const [input, options] = request.mock.calls[0]!;
  const url = new URL(String(input));
  expect(url.origin + url.pathname).toBe("https://api.blipbird.com/twitter/tweet/advanced_search");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    query: "from:today_norma 今日は since:2026-02-21_15:00:00_UTC", queryType: "Latest",
  });
  expect(options?.redirect).toBe("error");
  expect(new Headers(options?.headers).get("x-api-key")).toBe("new-key");
  expect(JSON.stringify(request.mock.calls)).not.toContain("old-key");
});

it("キーだけでは検索先を切り替えない", async () => {
  env.TOPIC_PROVIDER = "twitter-api-io";
  request.mockResolvedValue(Response.json({ tweets: [tweet] }));
  await new TwitterApiIoProvider().getTopic();
  const [input, options] = request.mock.calls[0]!;
  expect(new URL(String(input)).host).toBe("api.twitterapi.io");
  expect(new Headers(options?.headers).get("x-api-key")).toBe("old-key");
  expect(JSON.stringify(request.mock.calls)).not.toContain("new-key");
});

it("検索・分析で別サービスのキーを流用しない", () => {
  env.TWITTER_API_IO_KEY = "";
  expect(() => new TwitterApiIoAnalyticsProvider()).toThrow("TWITTER_API_IO_KEY");
  env.TWITTER_API_IO_KEY = "old-key";
  env.BLIPBIRD_API_KEY = "  ";
  expect(() => new TwitterApiIoProvider()).toThrow("BLIPBIRD_API_KEY");
  expect(request).not.toHaveBeenCalled();
});

it.each([
  Response.json({ tweets: [], has_next_page: true, next_cursor: "more" }),
  Response.json({ tweets: [null] }),
  new Response("invalid JSON"),
  new Response("new-key", { status: 402 }),
  new TypeError("new-key"),
])("失敗時は秘密情報を含めず自動再試行しない (%#)", async (result) => {
  if (result instanceof Error) request.mockRejectedValue(result);
  else request.mockResolvedValue(result);
  const error = await new TwitterApiIoProvider().getTopic().catch((e: unknown) => e);
  expect(error).toBeInstanceOf(TopicFetchError);
  expect(JSON.stringify(error)).not.toContain("new-key");
  expect(request).toHaveBeenCalledTimes(1);
});
