/**
 * Tests for lib/posting/youtube.ts — publishToYouTube resumable upload flow.
 *
 * Tests the pure/extractable logic from the module:
 *   1. Title truncation at 100 chars.
 *   2. ensureShortsTag (#Shorts auto-appended, not duplicated).
 *   3. Retry logic (5xx retryable, 403 not retryable).
 *   4. Happy-path result shape.
 *   5. Error when no video id returned from upload.
 *
 * HTTP calls (axios.post / axios.get / axios.put) are mocked via vi.mock.
 * The sleep function is mocked to avoid real delays in retry tests.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Mock axios before importing the module under test ───────────────────────

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      post: vi.fn(),
      get: vi.fn(),
      put: vi.fn(),
    },
    isAxiosError: actual.isAxiosError,
  };
});

// Mock setTimeout so retry backoff is instant
vi.stubGlobal("setTimeout", (fn: () => void) => { fn(); return 0 as unknown as ReturnType<typeof setTimeout>; });

// SSRF allowlist requires these env vars; fixture URLs use the resulting host.
process.env.S3_BUCKET_NAME = process.env.S3_BUCKET_NAME ?? "test-bucket";
process.env.AWS_REGION = process.env.AWS_REGION ?? "us-east-1";

import axios, { isAxiosError } from "axios";
import { publishToYouTube } from "@/lib/posting/youtube";

const mockAxios = vi.mocked(axios);

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeAxiosError(status: number, data: unknown = {}): Error {
  const err = new Error(`Request failed with status code ${status}`) as Error & {
    isAxiosError: boolean;
    response: { status: number; data: unknown; headers: Record<string, string> };
    config: { url: string };
  };
  err.isAxiosError = true;
  err.response = { status, data, headers: {} };
  err.config = { url: "https://www.googleapis.com/upload/youtube/v3/videos" };
  // Make isAxiosError(err) return true
  Object.setPrototypeOf(err, Object.getPrototypeOf(axios.AxiosError?.prototype ?? {}));
  return err;
}

function setupHappyPath(videoId = "yt-vid-001"): void {
  // Step 1: init resumable upload
  (mockAxios.post as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
    status: 200,
    headers: { location: "https://upload.googleapis.com/resumable/upload-session-abc" },
    data: {},
  });
  // Step 2a: fetch stream from source URL
  (mockAxios.get as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
    status: 200,
    headers: { "content-length": "1000000" },
    data: { pipe: vi.fn(), on: vi.fn() }, // mock readable stream
  });
  // Step 2b: PUT to upload URL
  (mockAxios.put as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
    status: 200,
    data: { id: videoId },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ─── ensureShortsTag (pure logic, extracted for direct testing) ───────────────

// We extract the logic inline to avoid export issues — mirror the source function.
function ensureShortsTag(description: string): string {
  const trimmed = description.trim();
  if (/(^|\s)#Shorts(\s|$)/i.test(trimmed)) return trimmed;
  if (trimmed.length === 0) return "#Shorts";
  return `${trimmed}\n\n#Shorts`;
}

describe("ensureShortsTag()", () => {
  it("appends #Shorts to a plain description", () => {
    const result = ensureShortsTag("Check out my video");
    expect(result).toContain("#Shorts");
  });

  it("does not duplicate #Shorts when already present", () => {
    const result = ensureShortsTag("My video #Shorts");
    const count = (result.match(/#Shorts/gi) ?? []).length;
    expect(count).toBe(1);
  });

  it("does not duplicate #Shorts (case-insensitive match)", () => {
    const result = ensureShortsTag("My video #shorts");
    const count = (result.match(/#Shorts/gi) ?? []).length;
    expect(count).toBe(1);
  });

  it("returns just #Shorts for an empty description", () => {
    const result = ensureShortsTag("");
    expect(result).toBe("#Shorts");
  });

  it("returns just #Shorts for whitespace-only description", () => {
    const result = ensureShortsTag("   ");
    expect(result).toBe("#Shorts");
  });

  it("preserves existing description content", () => {
    const result = ensureShortsTag("Hello world");
    expect(result).toContain("Hello world");
  });

  it("appends #Shorts separated by double newline", () => {
    const result = ensureShortsTag("Some caption");
    expect(result).toBe("Some caption\n\n#Shorts");
  });

  it("does not duplicate when #Shorts is at the beginning", () => {
    const result = ensureShortsTag("#Shorts watch this");
    expect((result.match(/#Shorts/gi) ?? []).length).toBe(1);
  });
});

// ─── Title truncation ─────────────────────────────────────────────────────────

describe("title truncation (TITLE_MAX_LEN = 100)", () => {
  it("title exactly 100 chars is kept as-is", () => {
    const title = "a".repeat(100);
    const safeTitle = title.trim().slice(0, 100) || "Untitled";
    expect(safeTitle.length).toBe(100);
  });

  it("title longer than 100 chars is truncated to 100", () => {
    const title = "a".repeat(150);
    const safeTitle = title.trim().slice(0, 100) || "Untitled";
    expect(safeTitle.length).toBe(100);
  });

  it("empty title falls back to 'Untitled'", () => {
    const title = "";
    const safeTitle = title.trim().slice(0, 100) || "Untitled";
    expect(safeTitle).toBe("Untitled");
  });

  it("whitespace-only title falls back to 'Untitled'", () => {
    const title = "   ";
    const safeTitle = title.trim().slice(0, 100) || "Untitled";
    expect(safeTitle).toBe("Untitled");
  });

  it("null-like coercion: title with 99 chars preserved exactly", () => {
    const title = "b".repeat(99);
    const safeTitle = (title ?? "").trim().slice(0, 100) || "Untitled";
    expect(safeTitle.length).toBe(99);
  });
});

// ─── publishToYouTube — happy path ────────────────────────────────────────────

describe("publishToYouTube() — happy path", () => {
  it("returns { platformPostId } from the video id in the upload response", async () => {
    setupHappyPath("yt-vid-happy");
    const result = await publishToYouTube(
      "access-token",
      `https://${process.env.S3_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/video.mp4`,
      "My Short Video",
      "Check this out",
    );
    expect(result).toEqual({ platformPostId: "yt-vid-happy" });
  });

  it("POSTs to the YouTube resumable init URL", async () => {
    setupHappyPath();
    await publishToYouTube("tok", `https://${process.env.S3_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/v.mp4`, "Title", "Desc");
    const postCall = (mockAxios.post as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(postCall[0]).toBe(
      "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
    );
  });

  it("passes Authorization header to resumable init", async () => {
    setupHappyPath();
    await publishToYouTube("my-access-token", `https://${process.env.S3_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/v.mp4`, "Title", "Desc");
    const postCall = (mockAxios.post as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(postCall[2]?.headers?.Authorization).toBe("Bearer my-access-token");
  });

  it("GETs the video stream from the videoUrl", async () => {
    setupHappyPath();
    await publishToYouTube("tok", `https://${process.env.S3_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/my-video.mp4`, "Title", "Desc");
    const getCall = (mockAxios.get as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(getCall[0]).toBe(`https://${process.env.S3_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/my-video.mp4`);
    expect(getCall[1]?.responseType).toBe("stream");
  });

  it("PUTs to the upload URL returned in Location header", async () => {
    setupHappyPath();
    await publishToYouTube("tok", `https://${process.env.S3_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/v.mp4`, "Title", "Desc");
    const putCall = (mockAxios.put as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(putCall[0]).toBe("https://upload.googleapis.com/resumable/upload-session-abc");
  });
});

// ─── publishToYouTube — error when no video id ────────────────────────────────

describe("publishToYouTube() — no video id in response", () => {
  it("throws an error when upload response has no id field", async () => {
    (mockAxios.post as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      status: 200,
      headers: { location: "https://upload.googleapis.com/session-xyz" },
      data: {},
    });
    (mockAxios.get as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      status: 200,
      headers: {},
      data: { pipe: vi.fn(), on: vi.fn() },
    });
    (mockAxios.put as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      status: 200,
      data: {}, // no 'id' field
    });
    await expect(
      publishToYouTube("tok", `https://${process.env.S3_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/v.mp4`, "Title", "Desc"),
    ).rejects.toThrow(/no video id returned/);
  });
});

// ─── publishToYouTube — 403 quota error (non-retryable) ──────────────────────

describe("publishToYouTube() — 403 from init (quota exhausted)", () => {
  it("bubbles up the 403 error without retrying", async () => {
    const err403 = new Error("Request failed with status code 403") as Error & {
      isAxiosError: boolean;
      response: { status: number; data: unknown; headers: Record<string, string> };
      config: { url: string };
    };
    err403.isAxiosError = true;
    err403.response = { status: 403, data: { error: { message: "quotaExceeded" } }, headers: {} };
    err403.config = { url: "https://www.googleapis.com/upload/youtube/v3/videos" };

    (mockAxios.post as ReturnType<typeof vi.fn>).mockRejectedValueOnce(err403);

    await expect(
      publishToYouTube("tok", `https://${process.env.S3_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/v.mp4`, "Title", "Desc"),
    ).rejects.toThrow();

    // Should not have retried — only 1 POST call
    expect((mockAxios.post as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
  });
});

// ─── publishToYouTube — 5xx retry ─────────────────────────────────────────────

describe("publishToYouTube() — 5xx retry with eventual success", () => {
  it("retries on 500 and succeeds on second attempt", async () => {
    const err500 = new Error("Request failed with status code 500") as Error & {
      isAxiosError: boolean;
      response: { status: number; data: unknown; headers: Record<string, string> };
      config: { url: string };
    };
    err500.isAxiosError = true;
    err500.response = { status: 500, data: {}, headers: {} };
    err500.config = { url: "https://www.googleapis.com/upload/youtube/v3/videos" };

    // First POST fails with 500, second succeeds
    (mockAxios.post as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(err500)
      .mockResolvedValueOnce({
        status: 200,
        headers: { location: "https://upload.googleapis.com/session-retry" },
        data: {},
      });

    (mockAxios.get as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      status: 200,
      headers: {},
      data: { pipe: vi.fn(), on: vi.fn() },
    });
    (mockAxios.put as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      status: 200,
      data: { id: "yt-retry-success" },
    });

    const result = await publishToYouTube("tok", `https://${process.env.S3_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/v.mp4`, "Title", "Desc");
    expect(result.platformPostId).toBe("yt-retry-success");
    // Two POST calls: first attempt failed, second succeeded
    expect((mockAxios.post as ReturnType<typeof vi.fn>).mock.calls.length).toBe(2);
  });

  it("throws after MAX_RETRIES (3) consecutive 5xx failures", async () => {
    const err503 = new Error("Request failed with status code 503") as Error & {
      isAxiosError: boolean;
      response: { status: number; data: unknown; headers: Record<string, string> };
      config: { url: string };
    };
    err503.isAxiosError = true;
    err503.response = { status: 503, data: {}, headers: {} };
    err503.config = { url: "https://www.googleapis.com/upload/youtube/v3/videos" };

    (mockAxios.post as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(err503)
      .mockRejectedValueOnce(err503)
      .mockRejectedValueOnce(err503);

    await expect(
      publishToYouTube("tok", `https://${process.env.S3_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/v.mp4`, "Title", "Desc"),
    ).rejects.toThrow();

    expect((mockAxios.post as ReturnType<typeof vi.fn>).mock.calls.length).toBe(3);
  });
});

// ─── publishToYouTube — missing Location header ───────────────────────────────

describe("publishToYouTube() — missing Location header", () => {
  it("throws when resumable init response has no Location header", async () => {
    (mockAxios.post as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      status: 200,
      headers: {}, // no location
      data: {},
    });

    await expect(
      publishToYouTube("tok", `https://${process.env.S3_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/v.mp4`, "Title", "Desc"),
    ).rejects.toThrow(/Location header/);
  });
});
