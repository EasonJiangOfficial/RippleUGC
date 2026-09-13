// @vitest-environment jsdom
/**
 * ⛳ THE ACCOUNT LIST FOLLOWS THE RAIL TOGGLE.
 *
 * Owner, 2026-08-31, verbatim, twice:
 *   *"The account list should switch because boosted campaigns could have a
 *     different amount of accounts or different accounts connected than the
 *     normal posting"*
 *
 * The toggle already moved the rail, the price and the stamp; the LIST did not
 * move with it. So a boosted deal offered the creator's own Instagram as a
 * target for a post the partner was going to publish by hand, and offered the
 * partner's handle as a target for a post Post-for-Me was going to publish
 * through an API it has no token for.
 *
 * ⚠️ THE CASE THIS FILE REALLY GUARDS IS THE FLIP. The rails are DISJOINT
 * (`accountMatchesRail`), so a selection can never survive one: three API
 * handles chosen and then boosted turned on are not targets any more. Keeping
 * them TICKED but INVISIBLE is the defect — a post publishing to an account the
 * creator can no longer see on screen — and it is silent, which is what makes
 * it dangerous rather than merely wrong.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import { accountMatchesRail } from "@/lib/connected-account/rails";
import { emptyRailNotice } from "@/components/posts/PostRailChoice";

const info = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { id: "user-1", email: "u@example.com" } },
    status: "authenticated",
  }),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: (m: string) => info(m),
  }),
}));

vi.mock("next/dynamic", () => ({
  default: () => {
    const DynamicStub = () => null;
    return DynamicStub;
  },
}));

vi.mock("@/components/campaigns/InspirationSection", () => ({
  InspirationSection: () => null,
}));

class FakeEventSource {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close(): void {}
}

const TOGGLE = "post-rail-toggle";

/**
 * ⛳ A SEGMENTED RADIO GROUP SINCE 2026-08-31. Owner, verbatim: *"This is not
 * the type of toggle I want... It should just be like both of them are there
 * and then you switch between them"*. `TOGGLE` is the GROUP; each rail is its
 * own radio under it, so a flip is "pick the other segment".
 */
const chooseRail = (rail: "BOOSTED" | "NORMAL") =>
  fireEvent.click(screen.getByTestId(`${TOGGLE}-${rail}`));


/** The creator's own OAuth account. Non-partner provider ⇒ the NORMAL rail. */
const OWN = {
  id: "acc-own-1",
  platform: "INSTAGRAM",
  username: "iggy",
  tokenExpiresAt: null,
  provider: "POST_FOR_ME",
};

/**
 * An admin-set partner handle ⇒ the BOOSTED rail. `provider: "PARTNER"` is the
 * display marker (`PARTNER_PROVIDER`); the browser never holds `accessToken`,
 * which is why the display predicate reads this field and the SAFETY predicate
 * (`assertApiRail`, on the token) stays at the publish edge.
 */
const PARTNER = {
  id: "acc-partner-1",
  // INSTAGRAM, deliberately the same platform as the creator's own account:
  // the rails are told apart by the marker, never by the platform, and a
  // TikTok row would drag this file into the TikTok settings fetch for nothing.
  platform: "INSTAGRAM",
  username: "iggy.partner",
  tokenExpiresAt: null,
  provider: "PARTNER",
};

function props(
  accounts: ReadonlyArray<typeof OWN>,
  campaignOver: Record<string, unknown> = {},
) {
  return {
    open: true,
    onClose: vi.fn(),
    campaignId: "camp-1",
    campaignName: "Personal Brand",
    campaignColor: "#3b82f6",
    campaignAccounts: accounts,
    campaigns: [
      {
        id: "camp-1",
        name: "Personal Brand",
        color: "#3b82f6",
        connectedAccounts: accounts,
        brandId: null,
        requiredPlatforms: [],
        fulfilment: "BOOSTED" as const,
        ...campaignOver,
      },
    ],
    prefillDate: "2030-06-09",
    onPostCreated: vi.fn(),
  } as unknown as React.ComponentProps<typeof PlannerSlideout>;
}

function stubServer() {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, json: async () => ({}) }) as Response),
  );
}

/** Every account row currently offered, by id. */
function listedIds(): string[] {
  return screen
    .queryAllByTestId(/^account-checkbox-/)
    .map((el) => el.getAttribute("data-testid")!.replace("account-checkbox-", ""));
}

function checkedIds(): string[] {
  return screen
    .queryAllByTestId(/^account-checkbox-/)
    .filter((el) => (el.querySelector("input") as HTMLInputElement).checked)
    .map((el) => el.getAttribute("data-testid")!.replace("account-checkbox-", ""));
}

async function open(
  accounts: ReadonlyArray<typeof OWN>,
  campaignOver: Record<string, unknown> = {},
) {
  render(<PlannerSlideout {...props(accounts, campaignOver)} />);
  await screen.findByRole("button", { name: /schedule post/i });
}

beforeEach(() => {
  vi.unstubAllGlobals();
  info.mockClear();
  stubServer();
});

describe("the predicate", () => {
  it("puts a partner handle on BOOSTED and everything else on NORMAL", () => {
    expect(accountMatchesRail(PARTNER, "BOOSTED")).toBe(true);
    expect(accountMatchesRail(PARTNER, "NORMAL")).toBe(false);
    expect(accountMatchesRail(OWN, "NORMAL")).toBe(true);
    expect(accountMatchesRail(OWN, "BOOSTED")).toBe(false);
  });

  it("reads a payload with no provider at all as the NORMAL rail", () => {
    // A cached response or an older fixture must not be silently promoted onto
    // the partner rail — absent evidence is "not a partner handle".
    expect(accountMatchesRail({}, "NORMAL")).toBe(true);
    expect(accountMatchesRail({}, "BOOSTED")).toBe(false);
  });
});

describe("the planner slide-out's account list", () => {
  it("excludes standalone Facebook on Boosted but keeps native Facebook on Normal", async () => {
    const legacy = { ...PARTNER, id: "legacy-fb", platform: "FACEBOOK", username: "legacy.page" };
    const native = { ...OWN, id: "native-fb", platform: "FACEBOOK", username: "native.page" };
    await open([OWN, PARTNER, legacy, native]);
    expect(listedIds()).not.toContain("legacy-fb");
    expect(checkedIds()).toEqual([PARTNER.id]);
    chooseRail("NORMAL");
    expect(listedIds()).toContain("native-fb");
    chooseRail("BOOSTED");
    expect(checkedIds()).toEqual([PARTNER.id]);
  });

  it("shows only the boosted rail's accounts while boosted is on", async () => {
    await open([OWN, PARTNER]);
    expect(listedIds()).toEqual([PARTNER.id]);
  });

  it("shows only the creator's own accounts once boosted is switched off", async () => {
    await open([OWN, PARTNER]);
    chooseRail("NORMAL");
    await waitFor(() => expect(listedIds()).toEqual([OWN.id]));
  });

  it("never carries a selection across the flip, and says so", async () => {
    await open([OWN, PARTNER]);
    // Arrived on the boosted rail with the partner handle ticked.
    expect(checkedIds()).toEqual([PARTNER.id]);

    chooseRail("NORMAL");

    // ⛳ THE WHOLE POINT: the partner handle is not merely hidden, it is
    // DESELECTED. A ticked-but-invisible target is the bug.
    await waitFor(() => expect(checkedIds()).toEqual([OWN.id]));
    expect(checkedIds()).not.toContain(PARTNER.id);
    // …and it was announced rather than done quietly.
    expect(info).toHaveBeenCalledTimes(1);
    expect(String(info.mock.calls[0][0])).toMatch(/normal posting/i);
  });

  /**
   * ⛳ THE ASYMMETRY, PINNED (owner, verbatim: *"nomral campagins can only post
   * normally"*). Reported against the UGC Deal page on 2026-08-31; these two
   * cases are the compose surfaces' half of the same rule.
   *
   * ⚠️ THE GATE IS `fulfilment === BOOSTED` AND NOTHING ELSE — the same test
   * `stampPremiumRail` stamps with, which is why `boostLive` exists separately
   * from `isPartnerRailCampaign`. A PENDING boost (`boostRequestedAt` set,
   * `fulfilment` still NORMAL) has been charged nothing and has no partner rail
   * behind it, so `POST /api/posts` stamps it onto the free API rail whatever
   * this form sends. A switch there would be a control with no effect, and a
   * FILTERED LIST there would be worse than useless: it would hide the only
   * accounts the deal can actually post to.
   */
  it("gives a NORMAL deal no rail choice, and hides none of its accounts", async () => {
    await open([OWN], { fulfilment: "NORMAL" });
    expect(screen.queryByTestId(TOGGLE)).toBeNull();
    expect(listedIds()).toEqual([OWN.id]);
  });

  it("treats a boost that is only REQUESTED as normal, on both counts", async () => {
    await open([OWN, PARTNER], {
      fulfilment: "NORMAL",
      boostRequestedAt: "2026-08-24T00:00:00.000Z",
    });
    // No switch…
    expect(screen.queryByTestId(TOGGLE)).toBeNull();
    // …and therefore no filtering. Both accounts stay reachable, because
    // nothing on this screen can move the rail they would be filtered by.
    expect(listedIds().sort()).toEqual([OWN.id, PARTNER.id].sort());
  });

  it("names the empty rail, and offers no connect link the creator cannot use", async () => {
    // A boosted deal whose partner handles have not been set up yet.
    await open([OWN]);
    const empty = await screen.findByTestId("accounts-empty-rail");
    expect(empty.textContent).toContain(emptyRailNotice("BOOSTED"));
    // Only the Ripple team can add a partner handle, so "Connect accounts"
    // would be a false affordance here.
    expect(empty.textContent).not.toMatch(/connect accounts/i);
  });

  it("names the OTHER empty rail, and there the connect link IS the fix", async () => {
    // The reverse: partner handles set up, none of the creator's own.
    await open([PARTNER]);
    chooseRail("NORMAL");
    const empty = await screen.findByTestId("accounts-empty-rail");
    await waitFor(() =>
      expect(empty.textContent).toContain(emptyRailNotice("NORMAL")),
    );
    expect(empty.textContent).toMatch(/connect accounts/i);
  });
});
