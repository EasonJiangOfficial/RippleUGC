// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useBannerDismissal } from "../useBannerDismissal";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("profile-only mode never accesses localStorage on read or dismiss", async () => {
  const get = vi.spyOn(Storage.prototype, "getItem");
  const set = vi.spyOn(Storage.prototype, "setItem");
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ tiktokBusinessBannerDismissed: true }) })));
  const { result } = renderHook(() => useBannerDismissal(null, "tiktokBusinessBannerDismissed", true));
  await waitFor(() => expect(result.current.dismissed).toBe(true));
  act(() => result.current.dismiss());
  expect(get).not.toHaveBeenCalled();
  expect(set).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledWith("/api/user/profile", expect.objectContaining({
    method: "PATCH", body: JSON.stringify({ tiktokBusinessBannerDismissed: true }),
  }));
});

it("keeps existing string-key callers' cached-dismissal behavior", async () => {
  localStorage.setItem("existing-banner", "1");
  vi.stubGlobal("fetch", vi.fn());
  const { result } = renderHook(() => useBannerDismissal("existing-banner", "reconnectBannerDismissed", true));
  await waitFor(() => expect(result.current.dismissed).toBe(true));
  expect(fetch).not.toHaveBeenCalled();
});

it("leaves profile-only warnings visible on a failed profile read", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
  const { result } = renderHook(() => useBannerDismissal(null, "tiktokBusinessBannerDismissed", true));
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  expect(result.current.dismissed).toBe(false);
});
