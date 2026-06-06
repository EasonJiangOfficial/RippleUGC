/**
 * Edge-case tests for publishToInstagram's container-poll loop
 * (lib/posting/instagram.ts). The existing instagram.test.ts covers the
 * happy path + a single ERROR/EXPIRED poll. These add the under-tested
 * adversarial branches:
 *
 *   - Timeout after POLL_MAX_ATTEMPTS (36) IN_PROGRESS polls.
 *   - Error detail surfacing: when the free-text `status` differs from
 *     `status_code` it's used as the failure reason; when they're identical
 *     it falls back to the raw JSON.
 *   - The poll requests fields=status_code,status (NOT `error`, which 400s).
 *   - PUBLISHED status code is treated as non-terminal (keeps polling).
 *   - Container creation failure (Meta 400) propagates.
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

describe("publishToInstagram — poll edge cases", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("polls fields=status_code,status (never requests the `error` field which 400s)", async () => {
    mockAxiosPost
      .mockResolvedValueOnce({ data: { id: "c1" } })
      .mockResolvedValueOnce({ data: { id: "m1" } });
    mockAxiosGet.mockResolvedValue({ data: { status_code: "FINISHED" } });

    const p = publishToInstagram("17841405822304914", "tok", "https://x/v.mp4", "c");
    await vi.advanceTimersByTimeAsync(5_000);
    await p;

    const getOpts = mockAxiosGet.mock.calls[0][1] as { params: Record<string, string> };
    expect(getOpts.params.fields).toBe("status_code,status");
    expect(getOpts.params.fields).not.toContain("error");
    expect(getOpts.params.access_token).toBe("tok");
  });

  it("uses the free-text `status` as the failure detail when it differs from status_code", async () => {
    mockAxiosPost.mockResolvedValueOnce({ data: { id: "c_err" } });
    mockAxiosGet.mockResolvedValueOnce({
      data: { status_code: "ERROR", status: "The media could not be processed: video too short" },
    });

    const p = publishToInstagram("17841405822304914", "tok", "https://x/v.mp4", "c");
    const rejection = expect(p).rejects.toThrow(/video too short/);
    await vi.advanceTimersByTimeAsync(5_000);
    await rejection;
  });

  it("falls back to raw JSON when free-text status equals status_code (no extra detail)", async () => {
    mockAxiosPost.mockResolvedValueOnce({ data: { id: "c_err2" } });
    mockAxiosGet.mockResolvedValueOnce({
      data: { status_code: "ERROR", status: "ERROR" },
    });

    const p = publishToInstagram("17841405822304914", "tok", "https://x/v.mp4", "c");
    // No distinct free text → message includes the raw JSON blob (status_code).
    const rejection = expect(p).rejects.toThrow(/status_code/);
    await vi.advanceTimersByTimeAsync(5_000);
    await rejection;
  });

  it("includes the container id in the failure message", async () => {
    mockAxiosPost.mockResolvedValueOnce({ data: { id: "container-abc-99" } });
    mockAxiosGet.mockResolvedValueOnce({ data: { status_code: "EXPIRED" } });

    const p = publishToInstagram("17841405822304914", "tok", "https://x/v.mp4", "c");
    const rejection = expect(p).rejects.toThrow(/container-abc-99/);
    await vi.advanceTimersByTimeAsync(5_000);
    await rejection;
  });

  it("treats PUBLISHED status_code as non-terminal and keeps polling until FINISHED", async () => {
    mockAxiosPost
      .mockResolvedValueOnce({ data: { id: "c_pub" } })
      .mockResolvedValueOnce({ data: { id: "m_pub" } });
    mockAxiosGet
      .mockResolvedValueOnce({ data: { status_code: "PUBLISHED" } })
      .mockResolvedValueOnce({ data: { status_code: "FINISHED" } });

    const p = publishToInstagram("17841405822304914", "tok", "https://x/v.mp4", "c");
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    const r = await p;
    expect(r.platformPostId).toBe("m_pub");
    expect(mockAxiosGet).toHaveBeenCalledTimes(2);
  });

  it("times out after 36 IN_PROGRESS polls (~3 minutes)", async () => {
    mockAxiosPost.mockResolvedValueOnce({ data: { id: "c_slow" } });
    mockAxiosGet.mockResolvedValue({ data: { status_code: "IN_PROGRESS" } });

    const p = publishToInstagram("17841405822304914", "tok", "https://x/v.mp4", "c");
    const rejection = expect(p).rejects.toThrow(/did not finish within timeout/);
    // 36 attempts × 5s = 180s. Add a margin.
    await vi.advanceTimersByTimeAsync(185_000);
    await rejection;
    expect(mockAxiosGet).toHaveBeenCalledTimes(36);
    // Never reached the publish POST (only the container-create POST fired).
    expect(mockAxiosPost).toHaveBeenCalledTimes(1);
  });

  it("propagates a container-creation failure (Meta 400) and never polls", async () => {
    const axErr = Object.assign(new Error("Request failed with status code 400"), {
      response: { status: 400, data: { error: { message: "Invalid video_url" } } },
    });
    mockAxiosPost.mockRejectedValueOnce(axErr);

    await expect(
      publishToInstagram("17841405822304914", "tok", "https://x/v.mp4", "c"),
    ).rejects.toThrow(/status code 400/);
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });
});
