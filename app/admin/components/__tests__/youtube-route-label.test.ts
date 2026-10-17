/**
 * The admin account list names which upload limit each YouTube channel is on,
 * so the owner can watch the move off the shared limit.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

import { youtubeRouteLabel } from "@/app/admin/components/AdminBoostedAccountsTab";

describe("youtubeRouteLabel", () => {
  it("names both YouTube routes", () => {
    expect(youtubeRouteLabel({ platform: "YOUTUBE", provider: "YOUTUBE_DIRECT" })).toBe(
      " · Ripple direct (own limit)",
    );
    expect(youtubeRouteLabel({ platform: "YOUTUBE", provider: "POST_FOR_ME" })).toBe(
      " · Post for Me (shared limit)",
    );
  });

  it("says nothing for partner handles and other platforms", () => {
    expect(youtubeRouteLabel({ platform: "YOUTUBE", provider: "PARTNER" })).toBe("");
    expect(youtubeRouteLabel({ platform: "TIKTOK", provider: "POST_FOR_ME" })).toBe("");
    expect(youtubeRouteLabel({ platform: "YOUTUBE" })).toBe("");
  });
});
