/**
 * Adversarial tests for Resend Ultra waitlist segment sync.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const resendMocks = vi.hoisted(() => ({
  create: vi.fn(),
  segmentsAdd: vi.fn(),
}));

vi.mock("resend", () => ({
  Resend: class {
    contacts = {
      create: (...a: unknown[]) => resendMocks.create(...a),
      segments: { add: (...a: unknown[]) => resendMocks.segmentsAdd(...a) },
    };
  },
}));

import {
  syncUltraWaitlistToResend,
  ultraWaitlistSegmentId,
} from "../resend-waitlist";

const SEG = "seg_ultra_waitlist_test";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("RESEND_API_KEY", "re_test_key");
  vi.stubEnv("RESEND_ULTRA_WAITLIST_SEGMENT_ID", SEG);
  resendMocks.create.mockResolvedValue({ data: { id: "contact_1" }, error: null });
  resendMocks.segmentsAdd.mockResolvedValue({ data: { id: "seg_link" }, error: null });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("syncUltraWaitlistToResend", () => {
  it("creates a global contact in the waitlist segment with normalized email", async () => {
    const result = await syncUltraWaitlistToResend({
      email: "Big@Creator.COM",
      userId: "user_9",
    });

    expect(result).toEqual({ synced: true });
    expect(resendMocks.create).toHaveBeenCalledWith({
      email: "big@creator.com",
      segments: [{ id: SEG }],
      properties: { source: "ultra_apply", ripple_user_id: "user_9" },
    });
    expect(resendMocks.segmentsAdd).not.toHaveBeenCalled();
  });

  it("on duplicate contact, adds existing email to the segment instead of failing", async () => {
    resendMocks.create.mockResolvedValue({
      data: null,
      error: { message: "Contact already exists", statusCode: 409 },
    });

    const result = await syncUltraWaitlistToResend({ email: "dup@test.com" });

    expect(result).toEqual({ synced: true });
    expect(resendMocks.segmentsAdd).toHaveBeenCalledWith({
      email: "dup@test.com",
      segmentId: SEG,
    });
  });

  it("returns synced=false when segment id env is unset (no API call)", async () => {
    vi.stubEnv("RESEND_ULTRA_WAITLIST_SEGMENT_ID", "");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await syncUltraWaitlistToResend({ email: "a@b.com" });

    expect(result).toEqual({ synced: false });
    expect(resendMocks.create).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("returns synced=false when RESEND_API_KEY is missing (no throw)", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const result = await syncUltraWaitlistToResend({ email: "a@b.com" });
    expect(result).toEqual({ synced: false });
    expect(resendMocks.create).not.toHaveBeenCalled();
  });

  it("swallows unexpected Resend throws — never rejects", async () => {
    resendMocks.create.mockRejectedValue(new Error("network down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(
      syncUltraWaitlistToResend({ email: "a@b.com" }),
    ).resolves.toEqual({ synced: false });
    warn.mockRestore();
  });

  it("returns synced=false on unrecoverable create error (not duplicate)", async () => {
    resendMocks.create.mockResolvedValue({
      data: null,
      error: { message: "Invalid API key", statusCode: 401 },
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await syncUltraWaitlistToResend({ email: "a@b.com" });

    expect(result).toEqual({ synced: false });
    expect(resendMocks.segmentsAdd).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("ultraWaitlistSegmentId", () => {
  it("reads trimmed segment id from env", () => {
    vi.stubEnv("RESEND_ULTRA_WAITLIST_SEGMENT_ID", "  seg_abc  ");
    expect(ultraWaitlistSegmentId()).toBe("seg_abc");
  });
});
