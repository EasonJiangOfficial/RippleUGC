import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  submitScan,
  getScan,
  getSapientApiKey,
  SapientApiError,
  SCAN_COST_CENTS,
} from "@/lib/sapient/client";

const realFetch = global.fetch;

beforeEach(() => {
  process.env.SAPIENT_API_KEY = "sk_live_test123";
});
afterEach(() => {
  global.fetch = realFetch;
  vi.restoreAllMocks();
  delete process.env.SAPIENT_API_KEY;
});

describe("getSapientApiKey", () => {
  it("returns a valid sk_ key", () => {
    expect(getSapientApiKey()).toBe("sk_live_test123");
  });
  it("throws when the key is missing or not an sk_ key", () => {
    delete process.env.SAPIENT_API_KEY;
    expect(() => getSapientApiKey()).toThrow(SapientApiError);
    process.env.SAPIENT_API_KEY = "nope";
    expect(() => getSapientApiKey()).toThrow(/missing or invalid/i);
  });
});

describe("submitScan", () => {
  it("POSTs the validated request shape and returns the scan id", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ scan_id: "sc_abc" }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const { scanId } = await submitScan({
      videoUrl: "https://cdn.example.com/v.mp4",
      model: "mary",
      webhookUrl: "https://app/api/webhooks/sapient",
    });

    expect(scanId).toBe("sc_abc");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://www.thesapientcompany.com/api/v1/scans");
    expect(init.headers.Authorization).toBe("Bearer sk_live_test123");
    const body = JSON.parse(init.body);
    expect(body.input).toEqual({
      type: "video",
      video_url: "https://cdn.example.com/v.mp4",
    });
    expect(body.model).toBe("mary");
    expect(body.lenses).toHaveLength(7);
    expect(body.options.include_raw).toBe(true);
    expect(body.options.include_benchmark).toBe(true);
    expect(body.webhook_url).toBe("https://app/api/webhooks/sapient");
  });

  it("throws SapientApiError on a non-OK response", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 402,
      text: async () => "out of credits",
    }) as unknown as typeof fetch;

    await expect(
      submitScan({ videoUrl: "https://x/v.mp4" }),
    ).rejects.toMatchObject({ name: "SapientApiError", status: 402 });
  });

  it("throws when the API returns no scan_id", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({}),
    }) as unknown as typeof fetch;
    await expect(submitScan({ videoUrl: "https://x/v.mp4" })).rejects.toThrow(
      /no scan_id/i,
    );
  });
});

describe("getScan", () => {
  it("fetches + zod-validates a scan", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        scan_id: "sc_abc",
        status: "complete",
        overall_score: 71,
        grade: "B",
        timeline: [{ second: 0, scores: { attention: 60 } }],
      }),
    }) as unknown as typeof fetch;

    const scan = await getScan("sc_abc");
    expect(scan.scan_id).toBe("sc_abc");
    expect(scan.status).toBe("complete");
    expect(scan.overall_score).toBe(71);
  });

  it("throws SapientApiError on a non-OK response", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
    }) as unknown as typeof fetch;
    await expect(getScan("sc_x")).rejects.toMatchObject({ status: 404 });
  });
});

describe("SCAN_COST_CENTS", () => {
  it("prices Mary at 50¢ and Qualia at $1", () => {
    expect(SCAN_COST_CENTS.mary).toBe(50);
    expect(SCAN_COST_CENTS.qualia).toBe(100);
  });
});
