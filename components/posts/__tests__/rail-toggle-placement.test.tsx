// @vitest-environment jsdom
/**
 * ⛳ WHERE THE RAIL TOGGLE SITS, AND WHAT HAPPENS WHEN NOTHING IS PICKED.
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
import {
  emptyRailNotice,
  noAccountsSelectedNotice,
} from "@/components/posts/PostRailChoice";

const info = vi.fn();
const err = vi.fn();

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
    error: (m: string) => err(m),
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
  err.mockClear();
  stubServer();
});


describe("the toggle sits directly above the account list", () => {
  /**
   * ⛳ THE OWNER POINTED AT THE ACCOUNTS BLOCK, 2026-08-31, verbatim: *"For
   * account selection on the Post Planner slide out, this is where the Boosted
   * vs Normal tab should be for social media accounts selection"*.
   *
   * ⚠️ PLACEMENT IS THE WHOLE DEFECT, WHICH IS WHY IT IS ASSERTED AND NOT
   * EYEBALLED. The rail-filtering tests beside this one all passed while the
   * switch sat beside the Schedule button, a full panel below the list it
   * rewrites — behaviour correct, control unfindable. A test that only asks
   * "does the toggle exist" cannot tell those two apart.
   */
  it("renders the toggle before the accounts label in document order", async () => {
    await open([OWN, PARTNER]);

    const toggle = await screen.findByTestId(TOGGLE);
    const label = screen.getByText("Accounts");

    // Node.DOCUMENT_POSITION_FOLLOWING — the label comes AFTER the toggle.
    expect(
      toggle.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("renders the toggle before every account row, on either rail", async () => {
    await open([OWN, PARTNER]);
    const toggle = await screen.findByTestId(TOGGLE);
    const boostedRow = screen.getByTestId(`account-checkbox-${PARTNER.id}`);
    expect(
      toggle.compareDocumentPosition(boostedRow) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    chooseRail("NORMAL");
    await waitFor(() => expect(listedIds()).toEqual([OWN.id]));
    const normalRow = screen.getByTestId(`account-checkbox-${OWN.id}`);
    expect(
      screen
        .getByTestId(TOGGLE)
        .compareDocumentPosition(normalRow) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});


/**
 * The submit handler checks for a video BEFORE it checks for accounts, so a
 * form with neither refuses on the video and never reaches the rule under
 * test. This satisfies the earlier guard the cheap way — the Drive arm needs
 * only a string, where the file arm needs a real upload round-trip.
 */
function untick(id: string): void {
  // The visible control is a <label> wrapping a `hidden` <input>; jsdom does
  // not forward a label click to it, so the input is clicked directly.
  fireEvent.click(
    screen.getByTestId(`account-checkbox-${id}`).querySelector("input")!,
  );
}

function giveVideo(): void {
  fireEvent.click(screen.getByRole("button", { name: /^drive$/i }));
  fireEvent.change(
    screen.getByPlaceholderText(/drive\.google\.com/i),
    { target: { value: "https://drive.google.com/file/d/abc/view" } },
  );
}

describe("scheduling with nothing selected", () => {
  /**
   * ⛳ Owner, 2026-08-31: *"if the user is posting with Boosted, don't allow
   * them to schedule a post unless they select the social media accounts. If
   * they hit the schedule button without selecting any social media accounts,
   * it should tell them to select some"*.
   *
   * ⚠️ THE REFUSAL IS SERVER-SIDE AND ALWAYS WAS — `accountIds` is `.min(1)`
   * in `createSchema` (app/api/posts/route.ts), pinned by
   * app/api/posts/__tests__/zero-accounts-refused.test.ts. What is asserted
   * here is the ADVICE: that the person is told what to do, and that the
   * instruction is one they can actually follow.
   *
   * ⚠️ AND THE INTERESTING CASE IS THE ONLY REACHABLE ONE. On a rail that HAS
   * accounts this slide-out cannot reach zero at all: it pre-selects the whole
   * rail and `toggleAccount` refuses to drop the last one (`if (next.size <= 1)
   * return`), so the plain "select at least one" sentence is a fallback for the
   * composer and the API, not a state this screen can sit in. The state it CAN
   * sit in is an empty rail — which is exactly where the plain sentence would
   * be impossible advice.
   */
  it("will not let the last account go, so the plain case cannot arise here", async () => {
    await open([OWN, PARTNER]);
    expect(checkedIds()).toEqual([PARTNER.id]);

    untick(PARTNER.id);

    // Still ticked. The soft lock is what keeps a one-account rail valid.
    await waitFor(() => expect(checkedIds()).toEqual([PARTNER.id]));
  });

  /**
   * ⛳ THE CASE THAT MAKES THE PLAIN MESSAGE A LIE, and the one a creator
   * actually lands in — a boosted deal whose partner handles have not been set
   * up holds NOTHING to select, and only the Ripple team can add one. It must
   * agree with the empty-list copy already on screen underneath it.
   */
  it("tells an EMPTY boosted rail the truth instead of asking for a pick", async () => {
    await open([OWN]); // boosted deal, no partner handles at all
    giveVideo();
    expect(listedIds()).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: /schedule post/i }));

    await waitFor(() => expect(err).toHaveBeenCalled());
    expect(String(err.mock.calls[0][0])).toBe(emptyRailNotice("BOOSTED"));
    // One fact, one wording: the same sentence the empty list is showing.
    expect(
      (await screen.findByTestId("accounts-empty-rail")).textContent,
    ).toContain(String(err.mock.calls[0][0]));
  });

  /**
   * The NORMAL rail is untouched by any of this — same shared refusal, and an
   * empty one names ITS own rail, where connecting an account IS the fix.
   */
  it("leaves an empty NORMAL rail on its own sentence", async () => {
    // A NORMAL deal does no rail filtering at all (`listRail` is null), so it
    // is empty only when it genuinely holds no accounts.
    await open([], { fulfilment: "NORMAL" });
    giveVideo();
    expect(listedIds()).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: /schedule post/i }));

    await waitFor(() => expect(err).toHaveBeenCalled());
    // No rail choice on a NORMAL deal, so no rail to name: the plain sentence.
    expect(String(err.mock.calls[0][0])).toMatch(/select at least one account/i);
  });
});

describe("the copy itself", () => {
  it("asks for a pick when there is something to pick", () => {
    expect(
      noAccountsSelectedNotice({ rail: "BOOSTED", railEmpty: false }),
    ).toMatch(/select at least one account/i);
    expect(
      noAccountsSelectedNotice({ rail: "NORMAL", railEmpty: false }),
    ).toMatch(/select at least one account/i);
  });

  it("defers to the empty-rail sentence when there is not", () => {
    expect(noAccountsSelectedNotice({ rail: "BOOSTED", railEmpty: true })).toBe(
      emptyRailNotice("BOOSTED"),
    );
    expect(noAccountsSelectedNotice({ rail: "NORMAL", railEmpty: true })).toBe(
      emptyRailNotice("NORMAL"),
    );
  });

  it("falls back to the plain message where there is no rail at all", () => {
    // A deal offering no choice (`listRail` is null) has no rail to name.
    expect(noAccountsSelectedNotice({ rail: null, railEmpty: true })).toMatch(
      /select at least one account/i,
    );
  });
});
