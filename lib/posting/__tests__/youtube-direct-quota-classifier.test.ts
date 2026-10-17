/**
 * The direct YouTube publisher's REAL error, through the SAME classifier the
 * Post for Me path uses (lib/posts/failure-summary.ts#isYouTubeUploadQuotaError).
 *
 * publishToYouTube (lib/posting/youtube.ts) is driven for real with axios
 * answering the resumable-session init with Google's 429 'Video Uploads per
 * day' body. The error it throws is then composed exactly the way each
 * publish path composes it before classifying:
 *   - worker/index.ts            `${message} ${JSON.stringify(response.data)}`
 *   - lib/posts/retry-publish.ts `Retry failed for YOUTUBE @x: … | HTTP 429 | API: …`
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: { ...actual.default, post: vi.fn(), get: vi.fn(), put: vi.fn() },
  };
});

import axios, { AxiosError, AxiosHeaders } from "axios";
import { publishToYouTube } from "@/lib/posting/youtube";
import { isYouTubeUploadQuotaError } from "@/lib/posts/failure-summary";

const GOOGLE_429 = {
  error: {
    code: 429,
    message:
      "Quota exceeded for quota metric 'Video Uploads' and limit 'Video Uploads per day' of service 'youtube.googleapis.com' for consumer 'project_number:111111111111'.",
    errors: [{ message: "Quota exceeded", domain: "global", reason: "rateLimitExceeded" }],
    status: "RESOURCE_EXHAUSTED",
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("S3_BUCKET_NAME", "test-bucket");
  vi.stubEnv("AWS_REGION", "us-east-1");
  vi.stubEnv("MEDIA_CDN_URL", "");
});

async function directQuotaError(): Promise<AxiosError> {
  const config = { url: "https://www.googleapis.com/upload/youtube/v3/videos", headers: new AxiosHeaders() };
  vi.mocked(axios.post).mockRejectedValueOnce(
    new AxiosError("Request failed with status code 429", "ERR_BAD_REQUEST", config, null, {
      status: 429,
      statusText: "Too Many Requests",
      data: GOOGLE_429,
      headers: {},
      config,
    }),
  );
  try {
    await publishToYouTube(
      "ya29.token",
      "https://test-bucket.s3.us-east-1.amazonaws.com/v/a.mp4",
      "Title",
      "desc",
      { privacyStatus: "public", selfDeclaredMadeForKids: false },
    );
  } catch (e) {
    return e as AxiosError;
  }
  throw new Error("publishToYouTube did not throw");
}

describe("Ripple's own 'Video Uploads per day' 429, as the direct publisher throws it", () => {
  it("fails at the resumable session init: no bytes were streamed, no retry storm", async () => {
    await directQuotaError();
    expect(axios.post).toHaveBeenCalledTimes(1); // 429 is not retried inline
    expect(axios.get).not.toHaveBeenCalled(); // the video was never fetched
    expect(axios.put).not.toHaveBeenCalled(); // nothing uploaded
  });

  it("is a quota error under the worker's composition", async () => {
    const err = await directQuotaError();
    const message = err.message;
    const apiResponse = JSON.stringify(err.response?.data);
    expect(isYouTubeUploadQuotaError(`${message} ${apiResponse}`)).toBe(true);
  });

  it("is a quota error under the retry engine's composition", async () => {
    const err = await directQuotaError();
    const full = `Retry failed for YOUTUBE @chan: ${err.message} | HTTP ${err.response?.status} | API: ${JSON.stringify(err.response?.data)}`;
    expect(isYouTubeUploadQuotaError(full)).toBe(true);
  });

  it("a plain 403 from the same endpoint is NOT a quota error", async () => {
    const config = { url: "https://www.googleapis.com/upload/youtube/v3/videos", headers: new AxiosHeaders() };
    vi.mocked(axios.post).mockRejectedValueOnce(
      new AxiosError("Request failed with status code 403", "ERR_BAD_REQUEST", config, null, {
        status: 403,
        statusText: "Forbidden",
        data: { error: { code: 403, message: "The request is not properly authorized.", status: "PERMISSION_DENIED" } },
        headers: {},
        config,
      }),
    );
    const err = await publishToYouTube(
      "t",
      "https://test-bucket.s3.us-east-1.amazonaws.com/v/a.mp4",
      "T",
      "d",
    ).catch((e: AxiosError) => e);
    expect(
      isYouTubeUploadQuotaError(`${(err as AxiosError).message} ${JSON.stringify((err as AxiosError).response?.data)}`),
    ).toBe(false);
  });
});
