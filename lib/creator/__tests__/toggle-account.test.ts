/**
 * Tests for toggleCreatorAccount — the shared dual-account opt-in toggle used by
 * BOTH the settings card and the workspace sidebar.
 *
 * The load-bearing behaviors (round-2 NIT): a SUCCESSFUL write followed by a
 * failing session refresh must NOT read as a failure — the flag persisted, so
 * the caller learns `{ ok: true, sessionRefreshed: false }` and the refresh is
 * retried exactly once. Only a failed WRITE (network error / non-2xx) is `ok:
 * false`. Negative-heavy: every failure branch is pinned.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { toggleCreatorAccount } from "../toggle-account";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

function okResponse(): Response {
  return { ok: true, json: async () => ({ success: true }) } as unknown as Response;
}
function okGrantResponse(trialEndsAt = "2026-07-20T12:00:00.000Z"): Response {
  return {
    ok: true,
    json: async () => ({ success: true, isCreatorEnabled: true, trialGranted: true, trialEndsAt }),
  } as unknown as Response;
}
function errResponse(status: number, body: unknown = {}): Response {
  return {
    ok: false,
    status,
    json: async () => body,
  } as unknown as Response;
}

describe("toggleCreatorAccount — method + URL mapping", () => {
  it("enable POSTs /api/user/enable-creator", async () => {
    fetchMock.mockResolvedValue(okResponse());
    const update = vi.fn().mockResolvedValue(undefined);
    const res = await toggleCreatorAccount(true, update);
    expect(fetchMock).toHaveBeenCalledWith("/api/user/enable-creator", {
      method: "POST",
    });
    expect(res).toEqual({ ok: true, enabled: true, sessionRefreshed: true });
  });

  it("disable DELETEs /api/user/enable-creator", async () => {
    fetchMock.mockResolvedValue(okResponse());
    const update = vi.fn().mockResolvedValue(undefined);
    const res = await toggleCreatorAccount(false, update);
    expect(fetchMock).toHaveBeenCalledWith("/api/user/enable-creator", {
      method: "DELETE",
    });
    expect(res).toEqual({ ok: true, enabled: false, sessionRefreshed: true });
  });
});

describe("toggleCreatorAccount — MAX-trial grant signal (directive #77)", () => {
  it("threads trialGranted + trialEndsAt through on an enable that granted", async () => {
    fetchMock.mockResolvedValue(okGrantResponse("2026-07-20T12:00:00.000Z"));
    const update = vi.fn().mockResolvedValue(undefined);
    const res = await toggleCreatorAccount(true, update);
    expect(res).toEqual({
      ok: true,
      enabled: true,
      sessionRefreshed: true,
      trialGranted: true,
      trialEndsAt: "2026-07-20T12:00:00.000Z",
    });
  });

  it("omits trialGranted when the server did NOT grant (plain enable)", async () => {
    fetchMock.mockResolvedValue(okResponse());
    const res = await toggleCreatorAccount(true, vi.fn().mockResolvedValue(undefined));
    expect(res).toEqual({ ok: true, enabled: true, sessionRefreshed: true });
    expect(res).not.toHaveProperty("trialGranted");
  });

  it("never reports a grant on DISABLE even if the body carries the flag", async () => {
    // Defence-in-depth: a grant is an enable-only concept; disable must ignore it.
    fetchMock.mockResolvedValue(okGrantResponse());
    const res = await toggleCreatorAccount(false, vi.fn().mockResolvedValue(undefined));
    expect(res).toEqual({ ok: true, enabled: false, sessionRefreshed: true });
    expect(res).not.toHaveProperty("trialGranted");
  });
});

describe("toggleCreatorAccount — write failures (ok: false, refresh NOT attempted)", () => {
  it("surfaces the endpoint error message on a non-2xx response", async () => {
    fetchMock.mockResolvedValue(errResponse(500, { error: "Failed to update creator account status" }));
    const update = vi.fn();
    const res = await toggleCreatorAccount(true, update);
    expect(res).toEqual({ ok: false, error: "Failed to update creator account status" });
    // A failed write must NEVER refresh the session (nothing changed).
    expect(update).not.toHaveBeenCalled();
  });

  it("falls back to a generic message when the error body has no `error`", async () => {
    fetchMock.mockResolvedValue(errResponse(403, {}));
    const res = await toggleCreatorAccount(true, vi.fn());
    expect(res).toEqual({ ok: false, error: "Failed to update creator account" });
  });

  it("falls back to a generic message when the error body is not JSON", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => {
        throw new Error("not json");
      },
    } as unknown as Response);
    const res = await toggleCreatorAccount(true, vi.fn());
    expect(res).toEqual({ ok: false, error: "Failed to update creator account" });
  });

  it("returns a generic error (never throws) when fetch rejects", async () => {
    fetchMock.mockRejectedValue(new TypeError("network down"));
    const update = vi.fn();
    const res = await toggleCreatorAccount(true, update);
    expect(res).toEqual({ ok: false, error: "Failed to update creator account" });
    expect(update).not.toHaveBeenCalled();
  });
});

describe("toggleCreatorAccount — refresh retry (round-2 NIT)", () => {
  it("succeeds on the first refresh: sessionRefreshed=true, update called once", async () => {
    fetchMock.mockResolvedValue(okResponse());
    const update = vi.fn().mockResolvedValue(undefined);
    const res = await toggleCreatorAccount(true, update);
    expect(res).toEqual({ ok: true, enabled: true, sessionRefreshed: true });
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("retries ONCE and recovers: sessionRefreshed=true, update called twice", async () => {
    fetchMock.mockResolvedValue(okResponse());
    const update = vi
      .fn()
      .mockRejectedValueOnce(new Error("transient"))
      .mockResolvedValueOnce(undefined);
    const res = await toggleCreatorAccount(true, update);
    // The write landed AND the retry recovered — a success, not a failure.
    expect(res).toEqual({ ok: true, enabled: true, sessionRefreshed: true });
    expect(update).toHaveBeenCalledTimes(2);
  });

  it("persistent refresh failure: ok:true but sessionRefreshed=false (flag still persisted)", async () => {
    fetchMock.mockResolvedValue(okResponse());
    const update = vi.fn().mockRejectedValue(new Error("still down"));
    const res = await toggleCreatorAccount(true, update);
    // NOT a failure — the DB write succeeded; only the refresh stayed down.
    expect(res).toEqual({ ok: true, enabled: true, sessionRefreshed: false });
    expect(update).toHaveBeenCalledTimes(2);
  });
});
