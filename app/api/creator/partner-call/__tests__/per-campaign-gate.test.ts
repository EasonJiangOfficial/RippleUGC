/**
 * app/api/creator/partner-call/__tests__/per-campaign-gate.test.ts
 *
 * ═══ THE ONE BEHAVIOUR CHANGE, PINNED ══════════════════════════════════════
 * Owner, verbatim (2026-08-15): *"Also require a booked meeting for each new
 * boosted campaigns set up, book a call each time to connect accounts on
 * boosted campaigns"*.
 *
 * Before this change the self-attestation lived on `User.partnerCallBookedAt`
 * — ONE booking per creator, for life. A creator who attested once, for
 * campaign A, satisfied the gate for every boosted campaign they would ever
 * create afterwards. Campaign B, boosted a month later with nothing attached
 * to it and never discussed with the partner, inherited A's booking and was
 * never offered a call. That is exactly the promise the landing page makes
 * ("He connects all your accounts on the call") going unkept.
 *
 * ⚠️ THIS FILE IS THE RED-FIRST PROOF AND IT IS WRITTEN TO RUN UNCHANGED
 * AGAINST BOTH IMPLEMENTATIONS. `campaign.count` is not a call-order stub — it
 * is a WHERE-AWARE fake that answers any predicate the route cares to ask from
 * one fixture set of campaigns. That matters: the old route issued two counts
 * and the new one issues three, so an ordered `mockResolvedValueOnce` chain
 * would have failed on plumbing rather than on behaviour, and proved nothing.
 * Answering from a fixture means the ONLY difference between red and green is
 * the domain rule.
 *
 * Against the OLD code these cases go GREEN-when-they-should-be-RED:
 * `selfAttestedBooked` is true (the user attested once), so the gate reports
 * `satisfied: true` for a creator whose brand-new boosted campaign has never
 * been touched. Against the new code the gate counts boosted campaigns still
 * AWAITING a call and correctly reports `satisfied: false`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  requireAdmin: vi.fn(),
  prisma: {
    user: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    campaign: { count: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
  },
  getPartnerCallBookingUrl: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: () => mocks.requireSession() }));
// POST/DELETE moved behind the PARTNER_CALLS capability (owner 2026-08-26).
// These cases are about the DOMAIN semantics of the marker, not about who may
// set it, so the gate is stubbed OPEN here and the refusal itself is pinned in
// __tests__/admin-capabilities/partner-call-creator-refused.test.ts.
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: () => mocks.requireAdmin(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/site-settings", () => ({
  getPartnerCallBookingUrl: () => mocks.getPartnerCallBookingUrl(),
}));

import { GET, POST } from "@/app/api/creator/partner-call/route";

const USER_ID = "creator-1";
const BOOKING_URL = "https://calendar.app.google/qxYquvptmbEYugkJA";

/** One row of the fixture world the where-aware fake answers from. */
interface FixtureCampaign {
  id: string;
  name: string;
  /** A live ConnectedAccount is bound to this campaign. */
  hasLiveAccount: boolean;
  /** The PER-CAMPAIGN self-attestation (`Campaign.partnerCallBookedAt`). */
  bookedAt: Date | null;
}

/**
 * Seed the route's world.
 *
 * `userBookedAt` is the LEGACY user-level marker. Every case below sets it to a
 * real date on purpose: the whole point is that a creator who already booked
 * once is STILL gated on a campaign that call never covered.
 */
function seed(campaigns: FixtureCampaign[], userBookedAt: Date | null) {
  mocks.requireAdmin.mockResolvedValue({ userId: "partner-1", error: null });
  mocks.requireSession.mockResolvedValue({ userId: USER_ID, error: null });
  mocks.prisma.user.findUnique.mockResolvedValue({ partnerCallBookedAt: userBookedAt });
  mocks.getPartnerCallBookingUrl.mockResolvedValue(BOOKING_URL);

  // WHERE-AWARE, not call-ordered. Reads the same three predicates the route
  // builds and answers each from the fixture, so the count the route gets is a
  // consequence of the fixture rather than of the order it happens to ask in.
  mocks.prisma.campaign.count.mockReset();
  mocks.prisma.campaign.count.mockImplementation(async (args: unknown) => {
    const where = (args as { where?: Record<string, unknown> } | undefined)?.where ?? {};
    // Every predicate the route uses is scoped to the session user. If that
    // ever stops being true this fake stops matching and the test fails, which
    // is the correct outcome — see the tenancy case at the bottom.
    expect(where.userId).toBe(USER_ID);

    const wantsMissingAccount = "connectedAccounts" in where;
    const wantsAwaitingCall = where.partnerCallBookedAt === null;

    return campaigns.filter((c) => {
      if (wantsMissingAccount && c.hasLiveAccount) return false;
      if (wantsAwaitingCall && c.bookedAt !== null) return false;
      return true;
    }).length;
  });

  mocks.prisma.campaign.findMany.mockResolvedValue(
    campaigns.map((c) => ({
      id: c.id,
      name: c.name,
      partnerCallBookedAt: c.bookedAt,
      connectedAccounts: c.hasLiveAccount ? [{ id: `acct-${c.id}` }] : [],
    })),
  );
}

const BOOKED_LONG_AGO = new Date("2026-07-01T10:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("a SECOND boosted campaign is gated even though the USER already booked once", () => {
  /**
   * ⚠️⚠️⚠️ THE TEST THIS WHOLE UNIT EXISTS FOR.
   *
   * Campaign A: boosted, set up on a real call, has a live account.
   * Campaign B: boosted LAST NIGHT. Nothing attached. Nobody has spoken to the
   *             partner about it.
   * The user attested MONTHS ago — for A.
   *
   * OLD behaviour: `selfAttestedBooked: true` ⇒ satisfied. B is invisible.
   * NEW behaviour: B is still awaiting a call ⇒ NOT satisfied.
   */
  it("holds the gate for a brand-new boosted campaign the old user-level booking never covered", async () => {
    seed(
      [
        { id: "camp-a", name: "Campaign A", hasLiveAccount: true, bookedAt: BOOKED_LONG_AGO },
        { id: "camp-b", name: "Campaign B", hasLiveAccount: false, bookedAt: null },
      ],
      BOOKED_LONG_AGO,
    );

    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.required).toBe(true);
    // THE ASSERTION. Under the user-level rule this was `true` / "self-attested".
    expect(body.satisfied).toBe(false);
    expect(body.satisfiedBy).toBeNull();
  });

  it("names the campaign that is waiting, so the creator knows WHICH call to book", async () => {
    seed(
      [
        { id: "camp-a", name: "Campaign A", hasLiveAccount: true, bookedAt: BOOKED_LONG_AGO },
        { id: "camp-b", name: "Campaign B", hasLiveAccount: false, bookedAt: null },
      ],
      BOOKED_LONG_AGO,
    );

    const body = await (await GET()).json();
    const awaiting = body.campaigns.filter((c: { awaitingCall: boolean }) => c.awaitingCall);
    expect(awaiting).toHaveLength(1);
    expect(awaiting[0]).toMatchObject({ id: "camp-b", name: "Campaign B" });
  });

  it("a THIRD campaign re-arms the gate again after the second one was booked", async () => {
    // Two booked, one brand new. "Book a call each time" means each time.
    seed(
      [
        { id: "camp-a", name: "A", hasLiveAccount: true, bookedAt: BOOKED_LONG_AGO },
        { id: "camp-b", name: "B", hasLiveAccount: false, bookedAt: BOOKED_LONG_AGO },
        { id: "camp-c", name: "C", hasLiveAccount: false, bookedAt: null },
      ],
      BOOKED_LONG_AGO,
    );

    const body = await (await GET()).json();
    expect(body.satisfied).toBe(false);
    expect(body.campaigns.filter((c: { awaitingCall: boolean }) => c.awaitingCall)).toHaveLength(1);
  });
});

describe("the gate still CLEARS — this is a per-campaign requirement, not a permanent block", () => {
  it("every boosted campaign attested ⇒ satisfied, self-attested", async () => {
    seed(
      [
        { id: "camp-a", name: "A", hasLiveAccount: false, bookedAt: BOOKED_LONG_AGO },
        { id: "camp-b", name: "B", hasLiveAccount: false, bookedAt: BOOKED_LONG_AGO },
      ],
      null, // ⚠️ the legacy user marker is NULL and it makes no difference any more
    );

    const body = await (await GET()).json();
    expect(body.satisfied).toBe(true);
    expect(body.satisfiedBy).toBe("self-attested");
  });

  it("every boosted campaign already has an account ⇒ satisfied, nothing left for a call to arrange", async () => {
    seed(
      [
        { id: "camp-a", name: "A", hasLiveAccount: true, bookedAt: null },
        { id: "camp-b", name: "B", hasLiveAccount: true, bookedAt: null },
      ],
      null,
    );

    const body = await (await GET()).json();
    expect(body.satisfied).toBe(true);
    expect(body.satisfiedBy).toBe("accounts-already-attached");
  });

  it("a mix — one campaign has accounts, the other was attested — still clears", async () => {
    seed(
      [
        { id: "camp-a", name: "A", hasLiveAccount: true, bookedAt: null },
        { id: "camp-b", name: "B", hasLiveAccount: false, bookedAt: BOOKED_LONG_AGO },
      ],
      null,
    );

    const body = await (await GET()).json();
    expect(body.satisfied).toBe(true);
  });

  it("no boosted campaign at all ⇒ the step is ABSENT, not blocked", async () => {
    seed([], BOOKED_LONG_AGO);
    const body = await (await GET()).json();
    expect(body.required).toBe(false);
    expect(body.satisfied).toBe(true);
  });
});

describe("the legacy user-level marker no longer decides anything", () => {
  /**
   * The clean statement of the re-key: hold the campaigns fixed, flip ONLY
   * `User.partnerCallBookedAt`, and the answer must not move. Under the old
   * rule this pair disagreed — that WAS the rule.
   */
  it("flipping User.partnerCallBookedAt does not change the verdict", async () => {
    const campaigns: FixtureCampaign[] = [
      { id: "camp-b", name: "B", hasLiveAccount: false, bookedAt: null },
    ];

    seed(campaigns, BOOKED_LONG_AGO);
    const withUserMarker = await (await GET()).json();

    seed(campaigns, null);
    const withoutUserMarker = await (await GET()).json();

    expect(withUserMarker.satisfied).toBe(false);
    expect(withUserMarker.satisfied).toBe(withoutUserMarker.satisfied);
    expect(withUserMarker.satisfiedBy).toBe(withoutUserMarker.satisfiedBy);
  });

  it("still reports the legacy timestamp on `bookedAt` for support, without acting on it", async () => {
    seed([{ id: "camp-b", name: "B", hasLiveAccount: false, bookedAt: null }], BOOKED_LONG_AGO);
    const body = await (await GET()).json();
    // Readable by staff correlating an old attestation, but the verdict above
    // is already `false` — the value is a record, not an input.
    expect(body.bookedAt).toBe(BOOKED_LONG_AGO.toISOString());
    expect(body.satisfied).toBe(false);
  });
});

describe("POST attests a named campaign that is still NORMAL — the call unlocks the charge", () => {
  function postReq(body: unknown) {
    return { json: async () => body } as unknown as Parameters<typeof POST>[0];
  }

  it("writes Campaign.partnerCallBookedAt on a named row the session user owns, without requiring BOOSTED", async () => {
    seed([{ id: "camp-new", name: "New", hasLiveAccount: false, bookedAt: null }], null);
    mocks.prisma.campaign.updateMany.mockResolvedValue({ count: 1 });

    const res = await POST(postReq({ campaignId: "camp-new" }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "camp-new",
          userId: USER_ID,
          partnerCallBookedAt: null,
        }),
      }),
    );
    const where = mocks.prisma.campaign.updateMany.mock.calls[0][0].where;
    expect(where.fulfilment).toBeUndefined();
  });
});
