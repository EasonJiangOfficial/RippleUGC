// @vitest-environment jsdom
/**
 * NewVideoComposer's CampaignStep — the BOOSTED mark (owner, 2026-08-14).
 *
 * "in the planning and posting flow and even the planner rows, the boosted
 * ones should look different like it should have stars or soemthing". The
 * campaign picker is the ONE step shared by the Post fork (posting flow) AND
 * the Plan fork (planning flow) — see NewVideoComposer.tsx: "The CAMPAIGN is
 * picked first, on both paths". Marking it here covers both at once; the
 * planner-rows leg is covered separately in
 * components/posts/__tests__/planner-boosted-mark-ui.test.tsx.
 *
 * The step only renders when there are 2+ campaigns to choose between (a
 * single campaign is auto-selected and the step is skipped), so both
 * fixtures below carry two.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const {
            initial,
            animate,
            exit,
            transition,
            whileTap,
            whileHover,
            variants,
            layout,
            layoutId,
            ...rest
          } = props;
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

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));
vi.mock("@/lib/upload/video-upload", () => ({
  uploadVideoFile: vi.fn(async () => ({ videoId: "vid-1" })),
  isUploadCancelled: () => false,
}));
vi.mock("@/components/posts/InspirationPickerPanel", () => ({
  InspirationPickerPanel: () => null,
}));

import {
  NewVideoComposer,
  type ComposerCampaign,
} from "@/components/posts/composer/NewVideoComposer";

const BOOSTED_CAMPAIGN: ComposerCampaign = {
  id: "camp-boosted",
  name: "Boosted Deal",
  defaultHashtags: null,
  connectedAccounts: [
    { id: "acc-1", platform: "INSTAGRAM", username: "creator", tokenExpiresAt: null },
  ],
  fulfilment: "BOOSTED",
};

/**
 * ⛳ PICKED AS BOOSTED, PARTNER CALL NOT YET MARKED (owner, 2026-08-27:
 * *"this is a boosted campaign yet it says normal posting"*).
 *
 * `fulfilment` is STILL "NORMAL" — nothing has been charged and no included
 * slot has been spent — and `boostRequestedAt` is what makes it boosted to a
 * reader. This fixture is the whole point of the sweep: under the old
 * `fulfilment === "BOOSTED"` check it rendered pixel-identical to a deal the
 * creator never boosted.
 */
const PENDING_CAMPAIGN: ComposerCampaign = {
  id: "camp-pending",
  name: "Pending Deal",
  defaultHashtags: null,
  connectedAccounts: [
    { id: "acc-3", platform: "YOUTUBE", username: "creator", tokenExpiresAt: null },
  ],
  // ⛳ The fixture keeps its stale marker, passed through a cast: the prop
  // type no longer declares it (2026-08-31), and this test asserts that a
  // payload still carrying it draws nothing.
  fulfilment: "NORMAL",
  ...({ boostRequestedAt: "2026-08-26T10:00:00.000Z" } as object),
};

const NORMAL_CAMPAIGN: ComposerCampaign = {
  id: "camp-normal",
  name: "Normal Deal",
  defaultHashtags: null,
  connectedAccounts: [
    { id: "acc-2", platform: "TIKTOK", username: "creator", tokenExpiresAt: null },
  ],
  fulfilment: "NORMAL",
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({}),
      text: async () => "{}",
    })),
  );
});

/** Reach the campaign-picker step on either fork — both share it. */
async function openCampaignStep(
  user: ReturnType<typeof userEvent.setup>,
  fork: "Post" | "Plan",
) {
  render(
    <NewVideoComposer
      campaigns={[BOOSTED_CAMPAIGN, PENDING_CAMPAIGN, NORMAL_CAMPAIGN]}
      onCreated={vi.fn()}
      onConnectAccounts={vi.fn()}
    />,
  );
  await user.click(screen.getByRole("button", { name: new RegExp(`^${fork}`) }));
  await user.click(screen.getByRole("button", { name: /Just one/i }));
}

describe.each([["Post" as const], ["Plan" as const]])(
  "campaign picker boosted mark — %s fork",
  (fork) => {
    it("marks the BOOSTED campaign, not the NORMAL one, and not by colour alone", async () => {
      const user = userEvent.setup();
      await openCampaignStep(user, fork);

      // ⚠️ "UGC Deal", NOT "Campaign". The picker's accessible name was
      // renamed with the product-wide copy change (the owner says "UGC deal";
      // the CODE still says `campaign` — see NewVideoComposer.tsx:4646 and
      // VideosStep's docblock). The mark itself never moved: this selector
      // going stale is what made the boosted feature's only composer coverage
      // red, not a regression in the mark.
      const group = screen.getByRole("radiogroup", { name: "UGC Deal" });
      const boostedOption = screen.getByRole("radio", { name: /Boosted Deal/ });
      const normalOption = screen.getByRole("radio", { name: /Normal Deal/ });
      expect(group.contains(boostedOption)).toBe(true);

      const boostedMark = boostedOption.querySelector('[data-testid="boosted-mark"]');
      expect(boostedMark).not.toBeNull();
      // NOT colour-only: an actual label is present.
      expect(boostedMark!.textContent).toMatch(/boosted/i);

      expect(normalOption.querySelector('[data-testid="boosted-mark"]')).toBeNull();
    });

    /**
     * ⛳⛳ INVERTED 2026-08-31, AND THE INVERSION RESOLVES A CONTRADICTION THIS
     * FILE USED TO CARRY.
     *
     * It asserted that a NORMAL deal with `boostRequestedAt` set wore the
     * BOOSTED mark, while its own warning below said the `premiumRail` flag
     * must keep reading `fulfilment` raw or the post would be billed for a
     * rail that did not exist. One question, two answers, in one picker.
     *
     * Owner, 2026-08-31: *"what is pending boost"*, *"that shoudlnt be a
     * thing"*. Both halves now read `fulfilment`, so the mark and the price
     * cannot disagree and the money warning is no longer needed.
     */
    it("does NOT mark a deal with only a stale boostRequestedAt", async () => {
      const user = userEvent.setup();
      await openCampaignStep(user, fork);

      const pendingOption = screen.getByRole("radio", { name: /Pending Deal/ });
      expect(pendingOption.querySelector('[data-testid="boosted-mark"]')).toBeNull();
    });
  },
);
