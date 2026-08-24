// @vitest-environment jsdom
/**
 * REGRESSION: a dead image URL must never paint its ALT TEXT.
 *
 * A broken <img> renders its alt string as ordinary inline prose, and that
 * prose obeys neither `border-radius` nor `object-fit` nor the frame's width.
 * In the sidebar footer chip that meant the words "User profile picture"
 * spilling out of the 24px avatar box and sitting ON TOP of the user's name
 * and email — reported as "the avatar overlaps itself".
 *
 * It is not a flexbox bug and it is not hypothetical: on the local copy of
 * production the owner's `User.image` is the bare S3 key
 * `avatars/<id>/profile.jpg` (no leading slash, so it resolves against the
 * current route), and the endpoint the profile API rewrites it to,
 * `/api/user/avatar`, answers 500 when S3 is unreachable. Measured in a real
 * browser: naturalWidth 0.
 *
 * Fixed once, in components/ui/ImageWithFallback.tsx (11ac86b5a, b7486f3d0),
 * NOT per call site. These three tests hold that shape:
 *   1. the primitive swaps to its fallback on error,
 *   2. it forgets that failure when the parent hands down a NEW src,
 *   3. the call sites still route through it instead of drifting back to a
 *      raw <img> one file at a time.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, layoutId, ...rest } = props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    LayoutGroup: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

const mockUseSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth/react", () => ({ useSession: () => mockUseSession() }));
vi.mock("@/lib/auth/logout", () => ({ fullLogout: vi.fn() }));
vi.mock("@/lib/theme-context", () => ({ useTheme: () => ({ theme: "dark", toggle: vi.fn() }) }));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("@/lib/community/use-impersonation", () => ({
  useImpersonationStatus: () => ({ impersonating: false, name: null, image: null }),
}));
vi.mock("@/lib/admin/use-admin-impersonation", () => ({
  useAdminImpersonationStatus: () => ({ impersonating: false, target: null, loading: false }),
}));

import { ImageWithFallback } from "@/components/ui/ImageWithFallback";
import { SidebarContent } from "@/components/layout/Sidebar";

/** The real value on the owner's row in the production copy. */
const DEAD_SRC = "/api/user/avatar?v=1787490000000";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })),
  );
  mockUseSession.mockReturnValue({
    data: {
      user: {
        id: "creator-1",
        role: "CREATOR",
        name: "Eason Jiang",
        email: "owner@example.com",
        image: DEAD_SRC,
      },
    },
    status: "authenticated",
  });
});

describe("a dead image never paints its alt text", () => {
  it("swaps to the fallback when the source fails, leaving no <img> behind", async () => {
    render(
      <ImageWithFallback
        src={DEAD_SRC}
        alt="User profile picture"
        className="h-6 w-6"
        fallback={<div data-testid="glyph">EJ</div>}
      />,
    );

    const img = screen.getByAltText("User profile picture");
    fireEvent.error(img);

    await waitFor(() => expect(screen.getByTestId("glyph")).toBeTruthy());
    // The alt string must be gone from the document entirely — an <img> that
    // is merely hidden still lays its alt text out.
    expect(screen.queryByAltText("User profile picture")).toBeNull();
    expect(document.body.textContent).not.toContain("User profile picture");
  });

  it("forgets the failure when a new src arrives (a fresh upload must render)", async () => {
    const { rerender } = render(
      <ImageWithFallback src={DEAD_SRC} alt="avatar" fallback={<div data-testid="glyph" />} />,
    );
    fireEvent.error(screen.getByAltText("avatar"));
    await waitFor(() => expect(screen.getByTestId("glyph")).toBeTruthy());

    rerender(
      <ImageWithFallback src="/api/user/avatar?v=2" alt="avatar" fallback={<div data-testid="glyph" />} />,
    );
    expect(screen.getByAltText("avatar").getAttribute("src")).toBe("/api/user/avatar?v=2");
  });

  it("sidebar footer chip: a dead picture becomes initials, not prose beside the name", async () => {
    render(<SidebarContent />);

    const chip = await screen.findByLabelText("User menu");
    const img = chip.querySelector("img");
    expect(img, "the chip should start out trying to render the picture").toBeTruthy();
    fireEvent.error(img!);

    await waitFor(() => expect(chip.querySelector("img")).toBeNull());
    // "EJ" from "Eason Jiang", inside the 24px frame.
    expect(chip.textContent).toContain("EJ");
    expect(chip.textContent).not.toContain("User profile picture");
  });
});

describe("the fix has ONE home", () => {
  // Every frame that renders a user-supplied or platform-supplied image URL.
  // Adding a raw <img> for a new one instead of extending this list is the
  // drift this repo has been bitten by before.
  const CALL_SITES = [
    "components/layout/Sidebar.tsx",
    "components/layout/WorkspaceSidebar.tsx",
    "components/campaigns/CampaignStatsCard.tsx",
    "components/marketplace/CreatorProfileView.tsx",
    "components/settings/CreatorSettingsSections.tsx",
    "components/settings/BrandSettingsSections.tsx",
    "components/settings/CommunitySettingsSections.tsx",
  ];

  it.each(CALL_SITES)("%s routes its remote images through ImageWithFallback", (file) => {
    const source = readFileSync(join(process.cwd(), file), "utf8");
    expect(source).toContain("ImageWithFallback");
  });
});
