// @vitest-environment jsdom
/**
 * The browser's zone reaches User.timezone once, and an unchanged zone costs
 * no request at all.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { TimezoneSync } from "@/components/layout/TimezoneSync";

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const fetchMock = vi.fn();

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  fetchMock.mockReset().mockResolvedValue({ ok: true });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("TimezoneSync", () => {
  it("PATCHes the browser zone when none is remembered, then remembers it", async () => {
    render(<TimezoneSync userId="u1" />);
    await waitFor(() => expect(localStorage.getItem("ripple.tz.u1")).toBe(zone));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/user/profile");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body)).toEqual({ timezone: zone });
  });

  it("sends nothing when the remembered zone matches", () => {
    localStorage.setItem("ripple.tz.u1", zone);
    render(<TimezoneSync userId="u1" />);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends again when the zone changed, and per user", () => {
    localStorage.setItem("ripple.tz.u1", "Not/This_Zone");
    localStorage.setItem("ripple.tz.u2", zone);
    render(<TimezoneSync userId="u1" />);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("stops asking in this tab after the read-only 403 (preview a role, student view)", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 403 });
    const first = render(<TimezoneSync userId="u1" />);
    await waitFor(() => expect(sessionStorage.getItem("ripple.tz.readonly")).toBe("1"));
    first.unmount();
    render(<TimezoneSync userId="u1" />);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem("ripple.tz.u1")).toBeNull();
  });

  it("does not re-send, from this tab, a zone the server refused (400)", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 400 });
    const first = render(<TimezoneSync userId="u1" />);
    await waitFor(() => expect(sessionStorage.getItem("ripple.tz.refused")).toBe(zone));
    first.unmount();
    render(<TimezoneSync userId="u1" />);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem("ripple.tz.u1")).toBeNull();
  });

  it("does not remember a refused save", async () => {
    fetchMock.mockResolvedValue({ ok: false });
    render(<TimezoneSync userId="u1" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(localStorage.getItem("ripple.tz.u1")).toBeNull();
  });
});
