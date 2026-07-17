/**
 * HTTP-client tests for the Apify facebook-posts-scraper client.
 *
 * axios is mocked (the real `isAxiosError` is preserved so the client's status
 * narrowing works). Focus: the token is header-only + never leaked, and a
 * failed call resolves to `{ ok:false }` with the HTTP status (never throws).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockAxiosPost = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      post: (...args: unknown[]) => mockAxiosPost(...args),
    },
    isAxiosError: actual.isAxiosError,
  };
});

import { runFacebookPostsScraper } from "../client";

const TOKEN = "apify_api_SUPERSECRET_do_not_leak";
const PAGE = "https://www.facebook.com/BBCEarth";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("runFacebookPostsScraper — auth handling", () => {
  it("passes the token ONLY in the Authorization header, never in the url or body", async () => {
    mockAxiosPost.mockResolvedValueOnce({ data: [] });

    await runFacebookPostsScraper(TOKEN, [PAGE], { resultsLimit: 50 });

    const [url, body, config] = mockAxiosPost.mock.calls[0] as [
      string,
      Record<string, unknown>,
      { headers: Record<string, string>; params?: Record<string, unknown> },
    ];
    expect(url).not.toContain(TOKEN);
    expect(JSON.stringify(body)).not.toContain(TOKEN);
    expect(JSON.stringify(config.params ?? {})).not.toContain(TOKEN);
    expect(config.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("(i) an AxiosError carrying the token in config.headers.Authorization never leaks it into the returned error", async () => {
    // Realistic AxiosError: the token lives on err.config.headers.Authorization
    // (axios attaches the request config to the error), but NOT in err.message.
    const axiosErr = Object.assign(new Error("Request failed with status code 401"), {
      isAxiosError: true,
      response: { status: 401, data: { error: "Unauthorized" } },
      config: {
        url: `https://api.apify.com/v2/acts/x/run-sync-get-dataset-items`,
        headers: { Authorization: `Bearer ${TOKEN}` },
      },
    });
    mockAxiosPost.mockRejectedValueOnce(axiosErr);

    const run = await runFacebookPostsScraper(TOKEN, [PAGE]);

    expect(run.ok).toBe(false);
    expect(run.status).toBe(401);
    // The returned error string must not carry the token substring.
    expect(run.error ?? "").not.toContain(TOKEN);
    expect(run.error ?? "").not.toContain("SUPERSECRET");
    // And nothing writable leaked it anywhere in the result payload.
    expect(JSON.stringify(run)).not.toContain(TOKEN);
  });

  it("a non-axios thrown error resolves to ok:false with no status and no token", async () => {
    mockAxiosPost.mockRejectedValueOnce(new Error("socket hang up"));

    const run = await runFacebookPostsScraper(TOKEN, [PAGE]);

    expect(run.ok).toBe(false);
    expect(run.status).toBeUndefined();
    expect(JSON.stringify(run)).not.toContain(TOKEN);
  });

  it("short-circuits an empty page list without an HTTP call", async () => {
    const run = await runFacebookPostsScraper(TOKEN, []);
    expect(run).toEqual({ ok: true, items: [] });
    expect(mockAxiosPost).not.toHaveBeenCalled();
  });
});
