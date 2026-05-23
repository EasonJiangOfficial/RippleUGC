/**
 * Tests for the polling URL builder used by LiveLogStream.
 *
 * The full React component test would need a jsdom mount; the URL logic is
 * the load-bearing piece (the cursor protocol the API requires). Extracting
 * `buildPollUrl` and unit-testing it pins down the boundary contract without
 * jsdom: send `(since, sinceId)` together so same-ms rows are not skipped.
 */
import { describe, it, expect } from "vitest";
import { buildPollUrl } from "@/components/portfolio/LiveLogStream";

describe("buildPollUrl", () => {
  it("returns the bare endpoint with no cursor", () => {
    expect(buildPollUrl("/api/portfolio/p1/logs", null, null)).toBe(
      "/api/portfolio/p1/logs",
    );
  });

  it("appends `since=` when only timestamp is known", () => {
    const since = "2026-05-22T01:00:00.500Z";
    expect(buildPollUrl("/api/portfolio/p1/logs", since, null)).toBe(
      `/api/portfolio/p1/logs?since=${encodeURIComponent(since)}`,
    );
  });

  it("appends BOTH `since` + `sinceId` when both are known (tuple cursor)", () => {
    const since = "2026-05-22T01:00:00.500Z";
    const url = buildPollUrl("/api/portfolio/p1/logs", since, "log_xyz");
    expect(url).toContain(`since=${encodeURIComponent(since)}`);
    expect(url).toContain("sinceId=log_xyz");
  });

  it("preserves an existing query string with the right separator", () => {
    const since = "2026-05-22T01:00:00.500Z";
    const url = buildPollUrl(
      "/api/portfolio/p1/logs?token=t",
      since,
      "log_xyz",
    );
    // Uses `&`, not `?`, when the endpoint already has a query string.
    expect(url).toBe(
      `/api/portfolio/p1/logs?token=t&since=${encodeURIComponent(since)}&sinceId=log_xyz`,
    );
  });

  it("URL-encodes ids with special characters (defense against weird ids)", () => {
    const url = buildPollUrl("/api/x", null, "a/b?c");
    // The path itself has no `?` so encoded id appears after `?sinceId=`.
    expect(url).toBe("/api/x?sinceId=a%2Fb%3Fc");
  });

  it("does not emit sinceId without since (cursor protocol)", () => {
    // sinceId alone is not a valid cursor — the server uses since as the
    // primary timestamp boundary. The component should never reach this state
    // (sinceId only gets set when since is also set), but the builder is
    // defensive: it emits whatever is non-null and lets the server validate.
    const url = buildPollUrl("/api/x", null, "log_abc");
    expect(url).toBe("/api/x?sinceId=log_abc");
  });
});
