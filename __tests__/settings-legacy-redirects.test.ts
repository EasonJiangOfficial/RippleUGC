/**
 * Legacy settings routes → canonical /settings (feature #71).
 *
 * The old /brand/settings and /community/settings pages are now server-component
 * stubs that redirect() every request to the ONE unified settings page. These
 * tests pin that each stub redirects to EXACTLY "/settings" (not the other's
 * route, not a stale path) and does so unconditionally.
 *
 * MUTATION-SMOKE: change either stub's target to any other path and its test
 * goes RED; delete the redirect() call and the "called once" assertion goes RED.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockRedirect = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  redirect: (url: string) => mockRedirect(url),
}));

import BrandSettingsRedirect from "@/app/brand/settings/page";
import CommunitySettingsRedirect from "@/app/community/settings/page";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("legacy settings routes redirect server-side to /settings", () => {
  it("/brand/settings redirects to /settings", () => {
    BrandSettingsRedirect();
    expect(mockRedirect).toHaveBeenCalledTimes(1);
    expect(mockRedirect).toHaveBeenCalledWith("/settings");
  });

  it("/community/settings redirects to /settings", () => {
    CommunitySettingsRedirect();
    expect(mockRedirect).toHaveBeenCalledTimes(1);
    expect(mockRedirect).toHaveBeenCalledWith("/settings");
  });
});
