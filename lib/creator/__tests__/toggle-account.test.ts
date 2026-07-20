/**
 * Tests for toggleCreatorAccount — the shared dual-account opt-in toggle used by
 * BOTH the settings card and the workspace sidebar.
 *
 * The load-bearing behaviors (round-2 NIT): a SUCCESSFUL write followed by a
 * failing session refresh must NOT read as a failure — the flag persisted, so
 * the caller learns `{ ok: true, sessionRefreshed: false }` and the refresh is
 * retried exactly once. Only a failed WRITE (network error / non-2xx) is `ok:
 * false`. Negative-heavy: every failure branch is pinned. A non-2xx failure also
 * surfaces the HTTP `status` so the /enable-creator bridge can branch on 403.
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
function okMaxResponse(): Response {
  return {
    ok: true,
    json: async () => ({ success: true, isCreatorEnabled: true, maxGranted: true }),
  } as unknown as Response;
}
function okBillingUntouchedResponse(message = "Your existing paid plan is unchanged."): Response {
  return {
    ok: true,
    json: async () => ({
      success: true,
      isCreatorEnabled: true,
      maxGranted: false,
      message,
    }),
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

describe("toggleCreatorAccount — permanent-MAX placement signal (owner directive)", () => {
  it("threads maxGranted through on an enable that placed MAX", async () => {
    fetchMock.mockResolvedValue(okMaxResponse());
    const update = vi.fn().mockResolvedValue(undefined);
    const res = await toggleCreatorAccount(true, update);
    expect(res).toEqual({
      ok: true,
      enabled: true,
      sessionRefreshed: true,
      maxGranted: true,
    });
  });

  it("threads the server message through (real payer, billing untouched)", async () => {
    fetchMock.mockResolvedValue(okBillingUntouchedResponse("Your existing paid plan is unchanged."));
    const res = await toggleCreatorAccount(true, vi.fn().mockResolvedValue(undefined));
    expect(res).toEqual({
      ok: true,
      enabled: true,
      sessionRefreshed: true,
      message: "Your existing paid plan is unchanged.",
    });
    expect(res).not.toHaveProperty("maxGranted");
  });

  it("omits maxGranted when the server did NOT place MAX (plain enable)", async () => {
    fetchMock.mockResolvedValue(okResponse());
    const res = await toggleCreatorAccount(true, vi.fn().mockResolvedValue(undefined));
    expect(res).toEqual({ ok: true, enabled: true, sessionRefreshed: true });
    expect(res).not.toHaveProperty("maxGranted");
  });

  it("never reports a placement/message on DISABLE even if the body carries them", async () => {
    // maxGranted/message are enable-only concepts; disable must ignore them.
    fetchMock.mockResolvedValue(okMaxResponse());
    const res = await toggleCreatorAccount(false, vi.fn().mockResolvedValue(undefined));
    expect(res).toEqual({ ok: true, enabled: false, sessionRefreshed: true });
    expect(res).not.toHaveProperty("maxGranted");
    expect(res).not.toHaveProperty("message");
  });
});

describe("toggleCreatorAccount — write failures (ok: false, refresh NOT attempted)", () => {
  it("surfaces the endpoint error message + status on a non-2xx response", async () => {
    fetchMock.mockResolvedValue(errResponse(500, { error: "Failed to update creator account status" }));
    const update = vi.fn();
    const res = await toggleCreatorAccount(true, update);
    expect(res).toEqual({
      ok: false,
      error: "Failed to update creator account status",
      status: 500,
    });
    // A failed write must NEVER refresh the session (nothing changed).
    expect(update).not.toHaveBeenCalled();
  });

  it("surfaces the 403 role-gate rejection with its status (for the bridge blocked state)", async () => {
    fetchMock.mockResolvedValue(
      errResponse(403, { error: "Only workspace managers and owners can add a creator account." }),
    );
    const res = await toggleCreatorAccount(true, vi.fn());
    expect(res).toEqual({
      ok: false,
      error: "Only workspace managers and owners can add a creator account.",
      status: 403,
    });
  });

  it("falls back to a generic message (with status) when the error body has no `error`", async () => {
    fetchMock.mockResolvedValue(errResponse(403, {}));
    const res = await toggleCreatorAccount(true, vi.fn());
    expect(res).toEqual({
      ok: false,
      error: "Failed to update creator account",
      status: 403,
    });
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
    expect(res).toEqual({
      ok: false,
      error: "Failed to update creator account",
      status: 500,
    });
  });

  it("returns a generic error (never throws, NO status) when fetch rejects", async () => {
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

  it("still threads maxGranted when the refresh persistently failed", async () => {
    fetchMock.mockResolvedValue(okMaxResponse());
    const update = vi.fn().mockRejectedValue(new Error("still down"));
    const res = await toggleCreatorAccount(true, update);
    expect(res).toEqual({
      ok: true,
      enabled: true,
      sessionRefreshed: false,
      maxGranted: true,
    });
  });
});
