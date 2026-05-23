/**
 * Tests for the admin client-side response helper.
 *
 * Regression target: the admin "Sync now / refetch" toast used to show
 * "network error" whenever the success branch threw a TypeError on a
 * missing response field. This suite locks in the new behaviour:
 *
 * - real connectivity failures: report "Network error"
 * - server `{ error }` envelope: report the SERVER message verbatim
 * - non-JSON error body (HTML 502 page, plain text): include the body
 * - 2xx with valid JSON: return parsed payload
 * - 2xx with un-parseable body: throw AdminApiError, not return junk
 */
import { describe, it, expect } from "vitest";
import {
  readAdminApiResponse,
  describeAdminApiError,
  AdminApiError,
} from "@/lib/admin/api-fetch";

const jsonResponse = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const textResponse = (status: number, body: string): Response =>
  new Response(body, {
    status,
    headers: { "Content-Type": "text/html" },
  });

const emptyResponse = (status: number): Response =>
  new Response(null, { status });

describe("readAdminApiResponse", () => {
  it("returns the parsed JSON payload on 2xx", async () => {
    const res = jsonResponse(200, { queued: true, creatorId: "abc" });
    await expect(
      readAdminApiResponse<{ queued: boolean; creatorId: string }>(res),
    ).resolves.toEqual({ queued: true, creatorId: "abc" });
  });

  it("regression: PATCH /inspiration's `{ queued, creatorId }` shape does not throw on parse", async () => {
    // The original bug: admin/page.tsx assumed PATCH returned
    // `{ result: { username, videosFound } }` and threw TypeError on every
    // successful click. This test pins the contract that the actual queued
    // payload is what callers must work with.
    const res = jsonResponse(200, {
      queued: true,
      creatorId: "cmp...id",
    });
    const data = await readAdminApiResponse<{
      queued?: boolean;
      creatorId?: string;
    }>(res);
    expect(data?.queued).toBe(true);
    // Crucially: there is no `data.result` — callers must NOT depend on it.
    expect((data as Record<string, unknown> | null)?.result).toBeUndefined();
  });

  it("returns null on 204 with an empty body", async () => {
    const res = emptyResponse(204);
    await expect(readAdminApiResponse(res)).resolves.toBeNull();
  });

  it("throws AdminApiError carrying the server's `error` field on 4xx", async () => {
    const res = jsonResponse(404, { error: "Creator not found" });
    await expect(readAdminApiResponse(res)).rejects.toThrow(
      "Creator not found",
    );
    await expect(readAdminApiResponse(jsonResponse(404, { error: "x" })))
      .rejects.toBeInstanceOf(AdminApiError);
  });

  it("preserves the upstream status code on AdminApiError", async () => {
    const res = jsonResponse(502, { error: "Couldn't enqueue rescrape: ECONNREFUSED" });
    try {
      await readAdminApiResponse(res);
      throw new Error("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(AdminApiError);
      expect((err as AdminApiError).status).toBe(502);
      expect((err as AdminApiError).message).toContain("ECONNREFUSED");
    }
  });

  it("falls back to the raw body when the server returns non-JSON on error", async () => {
    const res = textResponse(
      502,
      "<html><body>Bad Gateway</body></html>",
    );
    try {
      await readAdminApiResponse(res);
      throw new Error("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(AdminApiError);
      expect((err as AdminApiError).message).toContain("Bad Gateway");
    }
  });

  it("truncates oversized non-JSON bodies", async () => {
    const huge = "A".repeat(5000);
    const res = textResponse(500, huge);
    try {
      await readAdminApiResponse(res);
      throw new Error("should have thrown");
    } catch (err) {
      // Message should NOT contain the full 5000 chars.
      expect((err as AdminApiError).message.length).toBeLessThan(400);
    }
  });

  it("throws AdminApiError on 2xx with un-parseable body", async () => {
    const res = new Response("not json", {
      status: 200,
      headers: { "Content-Type": "text/plain" },
    });
    await expect(readAdminApiResponse(res)).rejects.toThrow(
      /Unexpected response body/,
    );
  });

  it("uses statusText when 4xx has no body at all", async () => {
    const res = new Response(null, {
      status: 401,
      statusText: "Unauthorized",
    });
    await expect(readAdminApiResponse(res)).rejects.toThrow(/Unauthorized|401/);
  });
});

describe("describeAdminApiError", () => {
  it("returns the server message verbatim for AdminApiError", () => {
    const err = new AdminApiError("Invalid OAuth access token", 502);
    expect(describeAdminApiError(err)).toBe("Invalid OAuth access token");
  });

  it("reports 'Network error' ONLY for true fetch TypeErrors", () => {
    // The real-world TypeError thrown by fetch() on connectivity failure.
    expect(describeAdminApiError(new TypeError("Failed to fetch"))).toMatch(
      /Network error/,
    );
    expect(describeAdminApiError(new TypeError("Load failed"))).toMatch(
      /Network error/,
    );
    expect(
      describeAdminApiError(
        new TypeError("NetworkError when attempting to fetch resource."),
      ),
    ).toMatch(/Network error/);
  });

  it("does NOT misclassify a normal TypeError as a network error", () => {
    // This is what USED to happen: success path threw
    // "Cannot read properties of undefined (reading 'username')",
    // which the old catch label-swapped into "Network error".
    const codeBug = new TypeError(
      "Cannot read properties of undefined (reading 'username')",
    );
    const msg = describeAdminApiError(codeBug);
    expect(msg).not.toMatch(/Network error/);
    expect(msg).toBe(
      "Cannot read properties of undefined (reading 'username')",
    );
  });

  it("does NOT misclassify other TypeErrors whose message contains 'fetch' or 'network'", () => {
    // Tightened predicate: codex flagged that the old regex `/fetch|network/`
    // would treat these as connectivity issues, which is wrong.
    expect(
      describeAdminApiError(new TypeError("fetch is not a function")),
    ).toBe("fetch is not a function");
    expect(
      describeAdminApiError(
        new TypeError("Cannot read property 'network' of undefined"),
      ),
    ).toBe("Cannot read property 'network' of undefined");
  });

  it("falls back to String(err) for non-Error throws", () => {
    expect(describeAdminApiError("some string")).toBe("some string");
    expect(describeAdminApiError(42)).toBe("42");
  });

  it("returns plain Error messages unchanged", () => {
    expect(describeAdminApiError(new Error("boom"))).toBe("boom");
  });
});
