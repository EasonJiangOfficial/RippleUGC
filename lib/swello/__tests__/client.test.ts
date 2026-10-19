import { describe, expect, it, vi } from "vitest";
import { inspect } from "node:util";
import { SwelloClient, validateSwelloScheduleInput } from "../client";
import { SwelloError, swelloRetryAfter } from "../errors";
import { validateSwelloConfig } from "../config";

const account = {
  id: 287,
  username: "sample",
  platform: "tiktok",
  schedulable: true,
  unschedulable_reason: null,
  facebook_linked: false,
};
const post = {
  object: "post",
  id: "tiktok_7033",
  platform: "tiktok",
  account: "sample",
  account_id: 287,
  content_id: 9442,
  url: null,
  posted_at: null,
  status: "scheduled",
  stats: { views: null, likes: 0, comments: null, shares: 8 },
  facebook: { unconfirmed: true },
};
const page = (over = {}) => ({
  data: {
    object: "list",
    total: 1,
    has_more: false,
    next_cursor: null,
    metrics_as_of: "2026-09-07T09:00:00Z",
    posts: [post],
    ...over,
  },
});
const scheduleInput = {
  accounts: [287],
  video_url: "https://media.example.test/video.mp4",
  caption: "private caption",
  scheduled_for: "2026-09-08T08:00:00-07:00",
  client_reference: "ripple-post-1",
};
const scheduled = () => ({
  data: {
    object: "schedule",
    content_id: 9442,
    video: { url: scheduleInput.video_url, bytes: 100, source_url: null },
    posts: [
      {
        id: "tiktok_7033",
        platform: "tiktok",
        account: "sample",
        account_id: 287,
        status: "queued",
        scheduled_for: "2026-09-08T15:17:00Z",
        requested_for: scheduleInput.scheduled_for,
        jitter_minutes: 17,
        post_date: "2026-09-08",
      },
    ],
    warnings: [],
  },
});
const json = (body: unknown, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
function setup(response: Response = json(page()), now?: () => number) {
  const fetcher = vi.fn().mockResolvedValue(response);
  const client = new SwelloClient(
    { apiKey: "sw_live_test", timeoutMs: 20, maxPages: 3 },
    { fetch: fetcher as typeof fetch, now },
  );
  return { fetcher, client };
}

describe("Swello reads", () => {
  it("uses only the pinned origin, bearer auth, no redirect and encoded queries", async () => {
    const { client, fetcher } = setup();
    await client.posts({
      platform: ["tiktok", "instagram"],
      cursor: "a/b?x=1&other=2",
      client_reference: "a + b",
      limit: 500,
    });
    const [url, options] = fetcher.mock.calls[0];
    const parsed = new URL(url);
    expect(parsed.origin).toBe("https://api.swello.ai");
    expect(parsed.searchParams.get("cursor")).toBe("a/b?x=1&other=2");
    expect(parsed.searchParams.get("client_reference")).toBe("a + b");
    expect(parsed.searchParams.get("other")).toBeNull();
    expect(options).toMatchObject({
      method: "GET",
      redirect: "error",
      cache: "no-store",
      headers: { Authorization: "Bearer sw_live_test" },
    });
  });
  it("preserves unknown fields and keeps null metrics distinct from zero", async () => {
    const { client } = setup();
    const result = await client.posts();
    expect(result.data.posts[0].stats).toEqual({
      views: null,
      likes: 0,
      comments: null,
      shares: 8,
    });
    expect(result.data.posts[0].facebook).toEqual({ unconfirmed: true });
  });
  it("validates creators and rejects an account assigned to two creators", async () => {
    const { client } = setup(
      json({
        data: {
          creators: [
            { id: 14, name: "A", status: "active", accounts: [account] },
            { id: 15, name: "B", status: "active", accounts: [account] },
          ],
          unassigned_accounts: [],
        },
      }),
    );
    await expect(client.creators()).rejects.toMatchObject({
      kind: "INVALID_RESPONSE",
      outcome: "READ_FAILED",
    });
  });
  it("requires schedulability evidence without converting false to true", async () => {
    const { client } = setup(
      json({
        data: {
          creators: [
            {
              id: 14,
              name: "A",
              status: "active",
              accounts: [
                {
                  ...account,
                  schedulable: false,
                  unschedulable_reason: "connecting",
                },
              ],
            },
          ],
          unassigned_accounts: [],
        },
      }),
    );
    expect(
      (await client.creators()).data.creators[0].accounts[0].schedulable,
    ).toBe(false);
  });
  it("fails closed on undocumented post states and invalid metrics", async () => {
    for (const changed of [
      { ...post, status: "unexpected" },
      { ...post, stats: { views: "1", likes: 0, comments: 0 } },
    ]) {
      await expect(
        setup(json(page({ posts: [changed] }))).client.posts(),
      ).rejects.toMatchObject({
        outcome: "READ_FAILED",
        kind: "INVALID_RESPONSE",
      });
    }
  });
  it.each(["assigned", "in progress"])("accepts documented scheduled-group state %s without treating it as posted", async status => {
    const { client } = setup(json(page({ posts: [{ ...post, status }] })));
    const result = await client.posts({ status: "all" });
    expect(result.data.posts[0].status).toBe(status);
    expect(result.data.posts[0].url).toBeNull();
    expect(result.data.posts[0].posted_at).toBeNull();
  });
  it("accepts provider scheduled-date metadata without inventing a publication timestamp", async () => {
    const { client } = setup(json(page({ posts: [
      {
        ...post,
        status: "assigned",
        posted_at: "2026-09-13",
        posted_at_source: "scheduled",
      },
      {
        ...post,
        id: "tiktok_leap_day",
        status: "assigned",
        posted_at: "2028-02-29",
        posted_at_source: "scheduled",
      },
    ] })));
    const result = await client.posts({ status: "all" });
    expect(result.data.posts[0]).toMatchObject({
      status: "assigned",
      posted_at: null,
      posted_at_source: "scheduled",
    });
    expect(result.data.posts[1]).toMatchObject({
      status: "assigned",
      posted_at: null,
      posted_at_source: "scheduled",
    });
  });
  it("discards even an ISO timestamp when its provider provenance is scheduled", async () => {
    const { client } = setup(json(page({ posts: [{
      ...post,
      status: "posted",
      posted_at: "2026-09-13T17:32:00Z",
      posted_at_source: "scheduled",
    }] })));
    const result = await client.posts({ status: "all" });
    expect(result.data.posts[0]).toMatchObject({
      status: "posted",
      posted_at: null,
      posted_at_source: "scheduled",
    });
  });
  it.each([
    ["2026-02-30", "scheduled"],
    ["2026-9-13", "scheduled"],
    ["2025-02-29", "scheduled"],
    ["2026-09-13T17:32:00", "scheduled"],
    ["2026-09-13junk", "scheduled"],
    ["2026-09-13", undefined],
    ["2026-09-13", "actual"],
  ])("rejects ambiguous or invalid date-only posted_at %s with source %s", async (posted_at, posted_at_source) => {
    await expect(setup(json(page({ posts: [{
      ...post,
      status: "posted",
      posted_at,
      ...(posted_at_source === undefined ? {} : { posted_at_source }),
    }] }))).client.posts({ status: "all" })).rejects.toMatchObject({
      outcome: "READ_FAILED",
      kind: "INVALID_RESPONSE",
    });
  });
  it("preserves a strict actual publication timestamp and keeps updated_at strict", async () => {
    const published = await setup(json(page({ posts: [{
      ...post,
      status: "posted",
      posted_at: "2026-09-13T17:32:00Z",
      posted_at_source: "actual",
    }] }))).client.posts({ status: "all" });
    expect(published.data.posts[0].posted_at).toBe("2026-09-13T17:32:00Z");

    await expect(setup(json(page({ posts: [{
      ...post,
      updated_at: "2026-09-13",
    }] }))).client.posts({ status: "all" })).rejects.toMatchObject({
      outcome: "READ_FAILED",
      kind: "INVALID_RESPONSE",
    });
  });
  it("returns capabilities as unknown without guessing fields", async () => {
    const { client } = setup(json({ new_contract: ["opaque"] }));
    expect(await client.capabilities()).toEqual({ new_contract: ["opaque"] });
  });
  it("rejects invalid limits and dates before sending", async () => {
    const { client, fetcher } = setup();
    await expect(client.posts({ limit: 501 })).rejects.toMatchObject({
      kind: "INVALID_INPUT",
    });
    await expect(client.posts({ since: "2026-02-30" })).rejects.toMatchObject({
      kind: "INVALID_INPUT",
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("complete pagination", () => {
  it("walks each cursor without silently limiting history", async () => {
    const { client, fetcher } = setup();
    fetcher
      .mockResolvedValueOnce(
        json(page({ has_more: true, next_cursor: "opaque/2" })),
      )
      .mockResolvedValueOnce(
        json(page({ posts: [{ ...post, id: "tiktok_2" }] })),
      );
    expect((await client.allPosts()).map((item) => item.id)).toEqual([
      "tiktok_7033",
      "tiktok_2",
    ]);
    expect(new URL(fetcher.mock.calls[1][0]).searchParams.get("cursor")).toBe(
      "opaque/2",
    );
  });
  it("throws on a repeated cursor instead of returning a partial history", async () => {
    const { client, fetcher } = setup();
    fetcher.mockImplementation(async () =>
      json(page({ has_more: true, next_cursor: "same" })),
    );
    await expect(client.allPosts()).rejects.toMatchObject({
      kind: "PAGINATION",
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("throws at the page budget and on a missing continuation", async () => {
    const { client, fetcher } = setup();
    let n = 0;
    fetcher.mockImplementation(async () =>
      json(page({ has_more: true, next_cursor: String(++n) })),
    );
    await expect(client.allPosts()).rejects.toMatchObject({
      kind: "PAGINATION",
    });
    expect(fetcher).toHaveBeenCalledTimes(3);
    await expect(
      setup(json(page({ has_more: true }))).client.posts(),
    ).rejects.toMatchObject({ kind: "PAGINATION" });
  });
  it("refuses a stable post ID that changes account across pages", async () => {
    const { client, fetcher } = setup();
    fetcher
      .mockResolvedValueOnce(json(page({ has_more: true, next_cursor: "2" })))
      .mockResolvedValueOnce(
        json(page({ posts: [{ ...post, account_id: 999 }] })),
      );
    await expect(client.allPosts()).rejects.toMatchObject({
      kind: "INVALID_RESPONSE",
    });
  });
});

describe("mutation certainty and no blind retries", () => {
  it.each(["", "   ", "\n\t"])(
    "rejects blank caption %j before HTTP",
    async (caption) => {
      const { client, fetcher } = setup(json(scheduled()));
      await expect(
        client.schedule({ ...scheduleInput, caption }, "key"),
      ).rejects.toMatchObject({ kind: "INVALID_INPUT", outcome: "REFUSED" });
      expect(fetcher).not.toHaveBeenCalled();
    },
  );
  it("sends the persisted idempotency key and client reference once", async () => {
    const { client, fetcher } = setup(json(scheduled()));
    expect(
      (await client.schedule(scheduleInput, "persisted-key")).data.content_id,
    ).toBe(9442);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][1].headers["Idempotency-Key"]).toBe(
      "persisted-key",
    );
    expect(JSON.parse(fetcher.mock.calls[0][1].body).client_reference).toBe(
      "ripple-post-1",
    );
  });
  it("requires both identifiers and unique bounded target IDs", async () => {
    const { client, fetcher } = setup();
    await expect(client.schedule(scheduleInput, "")).rejects.toMatchObject({
      outcome: "REFUSED",
    });
    await expect(
      client.schedule({ ...scheduleInput, client_reference: "   " }, "key"),
    ).rejects.toMatchObject({ outcome: "REFUSED" });
    await expect(
      client.schedule({ ...scheduleInput, accounts: [287, 287] }, "key"),
    ).rejects.toMatchObject({ outcome: "REFUSED" });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("treats a wrong-account or partial schedule result as unknown, not success", async () => {
    for (const ids of [[999], []]) {
      const result = scheduled();
      result.data.posts = ids.map((id) => ({
        ...result.data.posts[0],
        account_id: id,
      }));
      const { client, fetcher } = setup(json(result));
      await expect(client.schedule(scheduleInput, "key")).rejects.toMatchObject(
        { outcome: "UNKNOWN_COMMIT" },
      );
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
  });
  it("preserves unknown 409 warning envelopes without logging content", async () => {
    const envelope = {
      error: { code: "needs_confirmation", message: "private caption" },
      warnings: [{ code: "collision", message: "sensitive" }],
    };
    const { client, fetcher } = setup(json(envelope, 409));
    const error = await client
      .schedule(scheduleInput, "key")
      .catch((error) => error);
    expect(error).toMatchObject({ outcome: "UNKNOWN_COMMIT", status: 409 });
    expect(error.response).toEqual(envelope);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(inspect(error)).not.toContain("private caption");
    expect(JSON.stringify(error)).not.toContain("sensitive");
    expect(String(error)).not.toContain("sw_live_test");
  });
  it.each([400, 401, 403, 404, 408, 409, 423, 429])(
    "does not infer remote absence from HTTP %s",
    async (status) => {
      const { client, fetcher } = setup(
        json({ error: { code: "refused" } }, status),
      );
      await expect(client.schedule(scheduleInput, "key")).rejects.toMatchObject(
        { outcome: "UNKNOWN_COMMIT", status },
      );
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it.each([400, 409, 429])(
    "keeps PATCH and DELETE HTTP %s uncertain",
    async (status) => {
      for (const method of ["patch", "cancel"] as const) {
        const { client, fetcher } = setup(
          json({ error: { code: "refused" } }, status),
        );
        const request =
          method === "patch"
            ? client.patch(9442, { caption: "updated" })
            : client.cancel(9442);
        await expect(request).rejects.toMatchObject({
          outcome: "UNKNOWN_COMMIT",
          status,
        });
        expect(fetcher).toHaveBeenCalledTimes(1);
      }
    },
  );
  it("keeps read errors separate from uncertain writes", async () => {
    const { client, fetcher } = setup(
      json({ error: { code: "unauthorized" } }, 401),
    );
    await expect(client.posts()).rejects.toMatchObject({
      outcome: "READ_FAILED",
      status: 401,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("honors Retry-After without automatically retrying", async () => {
    let now = 0;
    const { client, fetcher } = setup(
      json({ error: { code: "rate_limited" } }, 429, { "Retry-After": "60" }),
      () => now,
    );
    await expect(client.schedule(scheduleInput, "key")).rejects.toMatchObject({
      retryAfterMs: 60000,
    });
    await expect(client.schedule(scheduleInput, "key")).rejects.toMatchObject({
      kind: "BACKOFF",
      retryAfterMs: 60000,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    now = 60001;
    fetcher.mockResolvedValueOnce(json(page()));
    await client.posts();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it.each([500, 503])(
    "keeps HTTP %s mutation commit unknown",
    async (status) => {
      const { client, fetcher } = setup(
        json({ error: { code: "unavailable" } }, status, {
          "Retry-After": "30",
        }),
      );
      await expect(client.schedule(scheduleInput, "key")).rejects.toMatchObject(
        { outcome: "UNKNOWN_COMMIT", retryAfterMs: 30000 },
      );
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it("keeps timeout and transport failure unknown with no duplicate request", async () => {
    for (const timeout of [false, true]) {
      const { client, fetcher } = setup();
      fetcher.mockImplementation((_url, options) =>
        timeout
          ? new Promise((_resolve, reject) =>
              options.signal.addEventListener(
                "abort",
                () => reject(new Error("private transport body")),
                { once: true },
              ),
            )
          : Promise.reject(new Error("private transport body")),
      );
      const error = await client
        .schedule(scheduleInput, "key")
        .catch((error) => error);
      expect(error).toMatchObject({
        kind: timeout ? "TIMEOUT" : "TRANSPORT",
        outcome: "UNKNOWN_COMMIT",
      });
      expect(String(error)).not.toContain("private transport body");
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
  });
  it("keeps malformed 2xx response unknown", async () => {
    for (const response of [
      new Response("not JSON"),
      json({ data: { object: "schedule" } }),
    ]) {
      const { client, fetcher } = setup(response);
      await expect(client.schedule(scheduleInput, "key")).rejects.toMatchObject(
        { outcome: "UNKNOWN_COMMIT", kind: "INVALID_RESPONSE" },
      );
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
  });
  it("preserves partial cancellation, and rejects a different content identity", async () => {
    const result = {
      data: {
        object: "cancellation",
        content_id: 9442,
        changed: [
          { id: "instagram_1", platform: "instagram", status: "cancelled" },
        ],
        unchanged: [
          {
            id: "tiktok_7033",
            platform: "tiktok",
            status: "posted",
            reason: "already published",
          },
        ],
        warnings: [{ code: "partially_applied", message: "1 of 2" }],
      },
    };
    expect(
      (await setup(json(result)).client.cancel(9442)).data.unchanged,
    ).toHaveLength(1);
    await expect(setup(json(result)).client.cancel(123)).rejects.toMatchObject({
      outcome: "UNKNOWN_COMMIT",
    });
  });
  it("rejects a PATCH that serializes to an empty body", async () => {
    const { client, fetcher } = setup();
    expect(() => client.patch(9442, { caption: undefined })).toThrow(
      SwelloError,
    );
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("keeps PATCH response unknown and sends only documented fields", async () => {
    const { client, fetcher } = setup(
      json({ new_patch_contract: { partial: true } }),
    );
    expect(
      await client.patch(9442, {
        caption: "new",
        title: "title",
        sound_url: "https://media.example.test/sound.mp3",
      }),
    ).toEqual({ new_patch_contract: { partial: true } });
    expect(fetcher.mock.calls[0][0]).toBe(
      "https://api.swello.ai/v1/schedule/9442",
    );
    expect(fetcher.mock.calls[0][1].method).toBe("PATCH");
  });
});

it("bounds config and parses both Retry-After forms", () => {
  expect(() =>
    validateSwelloConfig({ apiKey: "secret\r\nheader", timeoutMs: 1 }),
  ).toThrow("configuration");
  expect(() =>
    validateSwelloConfig({ apiKey: "secret", timeoutMs: 30001 }),
  ).toThrow("bounds");
  expect(
    swelloRetryAfter(
      "Mon, 07 Sep 2026 08:00:30 GMT",
      Date.parse("2026-09-07T08:00:00Z"),
    ),
  ).toBe(30000);
  expect(swelloRetryAfter("garbage")).toBeNull();
});

it("validates producer payloads without credentials or network and preserves caption whitespace", () => {
  const value = { ...scheduleInput, caption: "  caption #tag  " };
  expect(validateSwelloScheduleInput(value)).toEqual(value);
  for (const invalid of [
    { ...value, caption: " " },
    { ...value, video_url: "http://media.example.test/v.mp4" },
    { ...value, accounts: [287, 287] },
    { ...value, cover_url: "https://media.example.test/cover.jpg" },
  ])
    expect(() => validateSwelloScheduleInput(invalid)).toThrow(SwelloError);
});

it("accepts trial_reel only as true (D8: a false key is never sent)", () => {
  const trial = { ...scheduleInput, trial_reel: true as const };
  expect(validateSwelloScheduleInput(trial)).toEqual(trial);
  expect(validateSwelloScheduleInput({ ...trial, facebook_crosspost: true })).toMatchObject({ trial_reel: true, facebook_crosspost: true });
  for (const invalid of [{ ...scheduleInput, trial_reel: false }, { ...scheduleInput, trial_reel: "true" }, { ...scheduleInput, trial_reel: null }])
    expect(() => validateSwelloScheduleInput(invalid as never)).toThrow(SwelloError);
});
