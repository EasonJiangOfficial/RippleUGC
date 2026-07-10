/**
 * Tests for publishToInstagram — the core of the IG Reels posting flow.
 *
 * Three-step flow on graph.instagram.com:
 *   1. POST /{ig-user-id}/media → returns container ID
 *   2. GET /{container_id}?fields=status_code → poll until FINISHED
 *   3. POST /{ig-user-id}/media_publish → returns published media ID
 *
 * These tests verify the exact API surface RippleUGC will demonstrate
 * during Meta App Review (instagram_business_content_publish).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockAxiosPost = vi.fn();
const mockAxiosGet = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      post: (...args: unknown[]) => mockAxiosPost(...args),
      get: (...args: unknown[]) => mockAxiosGet(...args),
    },
  };
});

import { publishToInstagram } from "../instagram";

describe("publishToInstagram — Reels publishing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("calls graph.instagram.com (NOT graph.facebook.com)", async () => {
    mockAxiosPost
      .mockResolvedValueOnce({ data: { id: "container-123" } })
      .mockResolvedValueOnce({ data: { id: "media-789" } });
    mockAxiosGet.mockResolvedValue({
      data: { status_code: "FINISHED" },
    });

    const promise = publishToInstagram(
      "17841405822304914",
      "decrypted-token",
      "https://example.com/video.mp4",
      "Demo caption",
    );

    // Advance through poll interval
    await vi.advanceTimersByTimeAsync(5_000);
    await promise;

    const containerCall = mockAxiosPost.mock.calls[0];
    const publishCall = mockAxiosPost.mock.calls[1];
    expect(containerCall[0]).toContain("graph.instagram.com");
    expect(containerCall[0]).not.toContain("graph.facebook.com");
    expect(publishCall[0]).toContain("graph.instagram.com");
  });

  it("creates container with media_type=REELS, video_url, caption", async () => {
    mockAxiosPost
      .mockResolvedValueOnce({ data: { id: "container-123" } })
      .mockResolvedValueOnce({ data: { id: "media-789" } });
    mockAxiosGet.mockResolvedValue({ data: { status_code: "FINISHED" } });

    const promise = publishToInstagram(
      "17841405822304914",
      "decrypted-token",
      "https://example.com/video.mp4",
      "Demo caption",
    );
    await vi.advanceTimersByTimeAsync(5_000);
    await promise;

    const [, body] = mockAxiosPost.mock.calls[0];
    expect(body).toEqual({
      media_type: "REELS",
      video_url: "https://example.com/video.mp4",
      caption: "Demo caption",
    });
  });

  it("uses Bearer auth header (not access_token query param)", async () => {
    mockAxiosPost
      .mockResolvedValueOnce({ data: { id: "container-123" } })
      .mockResolvedValueOnce({ data: { id: "media-789" } });
    mockAxiosGet.mockResolvedValue({ data: { status_code: "FINISHED" } });

    const promise = publishToInstagram(
      "17841405822304914",
      "decrypted-token-abc",
      "https://example.com/video.mp4",
      "caption",
    );
    await vi.advanceTimersByTimeAsync(5_000);
    await promise;

    const [, , config] = mockAxiosPost.mock.calls[0];
    expect((config as { headers: Record<string, string> }).headers.Authorization).toBe(
      "Bearer decrypted-token-abc",
    );
  });

  it("polls container status until FINISHED, then publishes", async () => {
    mockAxiosPost
      .mockResolvedValueOnce({ data: { id: "container-123" } })
      .mockResolvedValueOnce({ data: { id: "media-789" } });
    // First poll: IN_PROGRESS, second poll: FINISHED
    mockAxiosGet
      .mockResolvedValueOnce({ data: { status_code: "IN_PROGRESS" } })
      .mockResolvedValueOnce({ data: { status_code: "FINISHED" } });

    const promise = publishToInstagram(
      "17841405822304914",
      "token",
      "https://example.com/video.mp4",
      "caption",
    );
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    const result = await promise;

    expect(mockAxiosGet).toHaveBeenCalledTimes(2);
    expect(result.platformPostId).toBe("media-789");
  });

  it("throws when container status is ERROR", async () => {
    mockAxiosPost.mockResolvedValueOnce({ data: { id: "container-123" } });
    mockAxiosGet.mockResolvedValueOnce({
      data: { status_code: "ERROR", error: { message: "video too short" } },
    });

    const promise = publishToInstagram(
      "17841405822304914",
      "token",
      "https://example.com/video.mp4",
      "caption",
    );
    const assertion = expect(promise).rejects.toThrow(/ERROR/);
    await vi.advanceTimersByTimeAsync(5_000);
    await assertion;
  });

  it("throws when container status is EXPIRED", async () => {
    mockAxiosPost.mockResolvedValueOnce({ data: { id: "container-123" } });
    mockAxiosGet.mockResolvedValueOnce({
      data: { status_code: "EXPIRED" },
    });

    const promise = publishToInstagram(
      "17841405822304914",
      "token",
      "https://example.com/video.mp4",
      "caption",
    );
    const assertion = expect(promise).rejects.toThrow(/EXPIRED/);
    await vi.advanceTimersByTimeAsync(5_000);
    await assertion;
  });

  it("publishes via POST /{ig-user-id}/media_publish with creation_id", async () => {
    mockAxiosPost
      .mockResolvedValueOnce({ data: { id: "container-xyz" } })
      .mockResolvedValueOnce({ data: { id: "media-final" } });
    mockAxiosGet.mockResolvedValue({ data: { status_code: "FINISHED" } });

    const promise = publishToInstagram(
      "17841405822304914",
      "token",
      "https://example.com/video.mp4",
      "caption",
    );
    await vi.advanceTimersByTimeAsync(5_000);
    await promise;

    const [url, body] = mockAxiosPost.mock.calls[1];
    expect(url).toContain("/17841405822304914/media_publish");
    expect(body).toEqual({ creation_id: "container-xyz" });
  });

  it("returns the published media ID as platformPostId", async () => {
    mockAxiosPost
      .mockResolvedValueOnce({ data: { id: "container-1" } })
      .mockResolvedValueOnce({ data: { id: "media-final-id" } });
    mockAxiosGet.mockResolvedValue({ data: { status_code: "FINISHED" } });

    const promise = publishToInstagram(
      "17841405822304914",
      "token",
      "https://example.com/video.mp4",
      "caption",
    );
    await vi.advanceTimersByTimeAsync(5_000);
    const result = await promise;

    expect(result).toEqual({ platformPostId: "media-final-id" });
  });

  it("preserves a 17-digit IG user ID without precision loss in the URL", async () => {
    // 17841405822304914 exceeds MAX_SAFE_INTEGER. The user ID flows through
    // as a string from OAuth → ConnectedAccount → publishToInstagram, so as
    // long as we never coerce it to Number along the way, the URL is exact.
    mockAxiosPost
      .mockResolvedValueOnce({ data: { id: "c1" } })
      .mockResolvedValueOnce({ data: { id: "m1" } });
    mockAxiosGet.mockResolvedValue({ data: { status_code: "FINISHED" } });

    const promise = publishToInstagram(
      "17841405822304914",
      "token",
      "https://example.com/video.mp4",
      "caption",
    );
    await vi.advanceTimersByTimeAsync(5_000);
    await promise;

    const containerUrl = mockAxiosPost.mock.calls[0][0] as string;
    expect(containerUrl).toContain("17841405822304914");
    // sanity: the precision-safe string did not get rounded to 17841405822304912 or similar
    expect(containerUrl).not.toContain("17841405822304912");
  });
});
