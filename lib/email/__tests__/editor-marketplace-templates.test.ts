/**
 * THE MARKETPLACE EMAIL TEMPLATES — pure builders, asserted as STRINGS.
 *
 * Owner, 2026-08-08, three statements this file covers:
 *   · "implement notifications for each step"
 *   · "also make sure editors get email notifications too"
 *   · "for jobs editors should be able to see when the creator has it scheduled
 *      and it should tell them how much time they have to edit it"
 *
 * ═══ NOTHING IS MOCKED HERE, AND NOTHING CAN BE SENT ═══════════════════════
 * lib/email/editor-marketplace.ts imports no Prisma, no outbox and no provider —
 * that separation is the reason this file can assert COPY directly rather than
 * through a transport spy. `appUrl()` is the only environment-sensitive call and
 * it has a hardcoded production fallback, so the links are deterministic.
 *
 * The properties asserted are the ones a spy count could never see: which of two
 * disagreeing deadlines the copy names, whether an injected `<script>` survives
 * into the HTML, and whether an editor in Tokyo reads the same instant as an
 * editor in Lisbon.
 */
import { describe, expect, it } from "vitest";
import {
  buildCreatorRequestCancelledEmail,
  buildCreatorRequestClaimedEmail,
  buildCreatorRequestDeliveredEmail,
  buildCreatorRequestReturnedEmail,
  buildEditorClaimConfirmedEmail,
  buildEditorClaimReturnedEmail,
  buildEditorJobAvailableEmail,
  describeDeadlines,
  formatInstantUtc,
  formatSpan,
} from "@/lib/email/editor-marketplace";
import { formatDuration } from "@/components/editor/EditorMarketplaceBoard";

const NOW = new Date("2026-08-08T12:00:00Z");
const HOUR = 3_600_000;

// ═══════════════════════════════════════════════════════════════════════════
describe("time is rendered so a reader in ANY timezone reads it correctly", () => {
  it("always labels the instant UTC, and always renders it in UTC", () => {
    const s = formatInstantUtc(new Date("2026-08-09T14:00:00Z"));
    expect(s).toContain("UTC");
    expect(s).toContain("14:00");
  });

  it("⚠️ does NOT depend on the sending process's timezone", () => {
    // A worker replica in any region must render the same string. If
    // `timeZone: "UTC"` were dropped, this instant would render as 14:00 in
    // London, 07:00 in Denver and 23:00 in Tokyo — three different emails about
    // one deadline, and every one of them wrong for most readers.
    const s = formatInstantUtc(new Date("2026-08-09T14:00:00Z"));
    expect(s).not.toContain("07:00");
    expect(s).not.toContain("23:00");
  });

  it("a NaN date degrades to a sentence instead of 'Invalid Date'", () => {
    expect(formatInstantUtc(new Date("nonsense"))).toBe("an unknown time");
  });

  it("the relative span matches the BOARD's formatter character for character", () => {
    // The email and the board are two renderings of one number. If they drift,
    // an editor reads "2d 6h" in their inbox and "54h" on screen and has to work
    // out which is right.
    for (const ms of [90_000, 25 * 60_000, 4 * HOUR + 20 * 60_000, 54 * HOUR]) {
      expect(formatSpan(ms)).toBe(formatDuration(ms));
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the BINDING deadline — the answer to 'how much time do I have?'", () => {
  it("with neither clock, says the clock has not started — never invents one", () => {
    const d = describeDeadlines({}, NOW);
    expect(d.binding).toBeNull();
    expect(d.bindingAt).toBeNull();
    expect(d.sentence).toMatch(/no delivery clock running yet/i);
  });

  it("with only the SLA, the SLA binds and the missing schedule is stated", () => {
    const sla = new Date(NOW.getTime() + 48 * HOUR);
    const d = describeDeadlines({ deliveryDeadlineAt: sla }, NOW);
    expect(d.binding).toBe("SLA");
    expect(d.bindingAt).toEqual(sla);
    // ⚠️ "has not scheduled" is its own claim. Silence would read as "unknown".
    expect(d.sentence).toMatch(/has not scheduled a post time/i);
  });

  it("with only the creator's time, that binds", () => {
    const sched = new Date(NOW.getTime() + 6 * HOUR);
    const d = describeDeadlines({ scheduledAt: sched }, NOW);
    expect(d.binding).toBe("SCHEDULED");
    expect(d.bindingAt).toEqual(sched);
    expect(d.sentence).toMatch(/scheduled to go live/i);
  });

  it("when they DISAGREE, the EARLIER one binds — schedule sooner than SLA", () => {
    const d = describeDeadlines(
      {
        deliveryDeadlineAt: new Date(NOW.getTime() + 66 * HOUR),
        scheduledAt: new Date(NOW.getTime() + 8 * HOUR),
      },
      NOW,
    );
    expect(d.binding).toBe("SCHEDULED");
    expect(d.sentence).toMatch(/sooner than your/i);
  });

  it("when they DISAGREE the other way, the SLA binds and says so explicitly", () => {
    const d = describeDeadlines(
      {
        deliveryDeadlineAt: new Date(NOW.getTime() + 12 * HOUR),
        scheduledAt: new Date(NOW.getTime() + 90 * HOUR),
      },
      NOW,
    );
    expect(d.binding).toBe("SLA");
    expect(d.sentence).toMatch(/after your delivery deadline/i);
  });

  it("⚠️ a passed post time is HELD, never 'expired' or 'lost'", () => {
    // The edit gates hold the post rather than publishing it late, and the
    // creator is asked to re-time it. Telling an editor the work is worthless
    // would make them abandon a job that is still worth finishing.
    const d = describeDeadlines(
      {
        deliveryDeadlineAt: new Date(NOW.getTime() + 40 * HOUR),
        scheduledAt: new Date(NOW.getTime() + 2 * HOUR),
      },
      NOW,
    );
    expect(d.sentence).toMatch(/held rather than published late/i);
    expect(d.sentence).not.toMatch(/\bexpire|\blost\b|\bworthless\b/i);
  });

  it("an invalid date is treated as ABSENT, not as epoch zero", () => {
    const d = describeDeadlines(
      { deliveryDeadlineAt: new Date("nonsense"), scheduledAt: null },
      NOW,
    );
    // A NaN coerced to a number would make every comparison false and silently
    // pick the wrong binding clock.
    expect(d.binding).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("user-controlled strings are ESCAPED at the point of interpolation", () => {
  const XSS = '<script>alert("x")</script>';

  it("a request title cannot inject markup into the editor confirmation", () => {
    const mail = buildEditorClaimConfirmedEmail({
      editorName: XSS,
      title: XSS,
      creatorName: XSS,
      clocks: {},
      activeClaims: 1,
      maxActiveClaims: 6,
      assetCount: 0,
      marketplacePath: "/editor/marketplace",
      now: NOW,
    });
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).toContain("&lt;script&gt;");
  });

  it("an editor's delivery NOTE cannot inject markup into the creator email", () => {
    // The note is free text an EDITOR writes and a CREATOR reads — a
    // cross-account path, which is the one that actually matters.
    const mail = buildCreatorRequestDeliveredEmail({
      creatorName: "Nova",
      title: "A cut",
      editorName: "Sam",
      deliveryNote: XSS,
      scheduledAt: null,
      linkPath: "/posts/create?tab=planner",
      now: NOW,
    });
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).toContain("&lt;script&gt;");
  });

  it("a creator name cannot inject markup into the new-job editor email", () => {
    const mail = buildEditorJobAvailableEmail({
      editorName: null,
      title: XSS,
      creatorName: XSS,
      clocks: {},
      marketplacePath: "/editor/marketplace",
      now: NOW,
    });
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).toContain("&lt;script&gt;");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the copy says the right thing for each state", () => {
  it("names the job and the creator, and invites a claim", () => {
    const mail = buildEditorJobAvailableEmail({
      editorName: "Sam Rivera",
      title: "Gym bag essentials",
      creatorName: "Nova Fitness",
      clocks: {},
      marketplacePath: "/editor/marketplace",
      now: NOW,
    });
    expect(mail.subject).toBe('New edit job: “Gym bag essentials”');
    expect(mail.html).toContain("Gym bag essentials");
    expect(mail.html).toContain("Nova Fitness");
    expect(mail.html).toContain("Claim this job");
  });

  it("falls back to honest defaults when the job has no title and the creator has no name", () => {
    const mail = buildEditorJobAvailableEmail({
      editorName: null,
      title: null,
      creatorName: null,
      clocks: {},
      marketplacePath: "/editor/marketplace",
      now: NOW,
    });
    expect(mail.subject).toBe("New edit job: “an edit request”");
    expect(mail.html).toContain("a Ripple creator");
    expect(mail.html).toContain("Hi there,");
  });

  it("renders the binding deadline sentence, same as every other job-clock email", () => {
    const mail = buildEditorJobAvailableEmail({
      editorName: "Sam",
      title: "A cut",
      creatorName: "Nova",
      clocks: { scheduledAt: new Date("2026-08-16T09:00:00Z") },
      marketplacePath: "/editor/marketplace",
      now: NOW,
    });
    expect(mail.html).toContain("09:00 UTC");
    expect(mail.html).toMatch(/scheduled to go live/i);
  });

  it("the footer names the opt-out that ACTUALLY exists, and scopes it", () => {
    const mail = buildEditorJobAvailableEmail({
      editorName: null,
      title: "A cut",
      creatorName: null,
      clocks: {},
      marketplacePath: "/editor/marketplace",
      now: NOW,
    });
    // Promising an unsubscribe the product does not have is worse than none —
    // and the scope matters: turning new-job emails off must not read as
    // turning off messages about jobs the editor already holds.
    expect(mail.html).toMatch(/turn these new-job emails off/i);
    expect(mail.html).toMatch(/jobs you already hold will keep coming/i);
  });

  it("the CLAIM CONFIRMATION is NOT presented as opt-out-able", () => {
    const mail = buildEditorClaimConfirmedEmail({
      editorName: "Sam",
      title: "A cut",
      creatorName: "Nova",
      clocks: { deliveryDeadlineAt: new Date(NOW.getTime() + 72 * HOUR) },
      activeClaims: 6,
      maxActiveClaims: 6,
      assetCount: 3,
      marketplacePath: "/editor/marketplace",
      now: NOW,
    });
    expect(mail.html).not.toMatch(/turn these new-job emails off/i);
    expect(mail.html).toMatch(/about a job you claimed/i);
    // At the cap after this claim ⇒ say so, rather than letting them find out
    // on the next row.
    expect(mail.html).toMatch(/That's your limit/i);
  });

  it("⚠️ with NO count, the confirmation makes no capacity claim at all", () => {
    // Defaulting an absent count to the max would tell an editor "that's your
    // limit" on their very first job. Saying nothing is the only honest
    // fallback, and it has to be asserted or the default creeps back.
    const mail = buildEditorClaimConfirmedEmail({
      editorName: "Sam",
      title: "A cut",
      creatorName: "Nova",
      clocks: {},
      maxActiveClaims: 6,
      assetCount: 0,
      marketplacePath: "/editor/marketplace",
      now: NOW,
    });
    expect(mail.html).not.toMatch(/That's your limit/i);
    expect(mail.html).not.toMatch(/active jobs/i);
    expect(mail.html).not.toMatch(/undefined/);
  });

  it("the two Q14 timeout causes produce DIFFERENT subjects and different copy", () => {
    const claim = buildCreatorRequestCancelledEmail({
      creatorName: "Nova",
      title: "Sauna hook",
      refundedCredits: 4,
      cause: "CLAIM_TIMEOUT",
      linkPath: "/posts/create?tab=planner",
    });
    const delivery = buildCreatorRequestCancelledEmail({
      creatorName: "Nova",
      title: "Sauna hook",
      refundedCredits: 4,
      cause: "DELIVERY_TIMEOUT",
      linkPath: "/posts/create?tab=planner",
    });
    // "Nobody wanted it" and "somebody took it and vanished" lead a creator to
    // two different next actions. Collapsing them is the mistake the in-app
    // notification is already required not to make.
    expect(claim.subject).not.toBe(delivery.subject);
    expect(claim.html).toMatch(/no editor took it/i);
    expect(delivery.html).toMatch(/delivery window ran out/i);
  });

  it("a zero refund has NO refund paragraph at all (2026-10-23)", () => {
    const mail = buildCreatorRequestCancelledEmail({
      creatorName: null,
      title: null,
      refundedCredits: 0,
      cause: "CLAIM_TIMEOUT",
      linkPath: "/p",
    });
    expect(mail.html).not.toMatch(/nothing was charged|nothing to refund/i);
    expect(mail.html).not.toMatch(/0 credits|went straight back/);
  });

  it("a creator withdrawal that refunded nothing is titled 'Edit request withdrawn'", () => {
    const free = buildCreatorRequestCancelledEmail({
      creatorName: null, title: null, refundedCredits: 0, cause: "CREATOR", linkPath: "/p",
    });
    expect(free.subject).toBe("Edit request withdrawn");
    expect(free.html).not.toMatch(/refund/i);
    const paid = buildCreatorRequestCancelledEmail({
      creatorName: null, title: null, refundedCredits: 4, cause: "CREATOR", linkPath: "/p",
    });
    expect(paid.subject).toBe("Edit request withdrawn, and refunded");
    expect(paid.html).toContain("4 credits</strong>");
  });

  it("claimed and returned emails promise credits back only when credits were charged", () => {
    const base = {
      creatorName: null,
      title: null,
      editorName: "Sam",
      clocks: { deliveryDeadlineAt: new Date("2026-08-02T00:00:00Z"), scheduledAt: null },
      linkPath: "/p",
      now: new Date("2026-08-01T12:00:00Z"),
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const claimedFree = buildCreatorRequestClaimedEmail(base as any);
    expect(claimedFree.html).not.toMatch(/credits go back/);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const claimedPaid = buildCreatorRequestClaimedEmail({ ...base, creditsCharged: 4 } as any);
    expect(claimedPaid.html).toMatch(/your credits go back/);

    const returnedFree = buildCreatorRequestReturnedEmail({ creatorName: null, title: null, linkPath: "/p" });
    expect(returnedFree.html).not.toMatch(/credit|charged/i);
    const returnedPaid = buildCreatorRequestReturnedEmail({ creatorName: null, title: null, linkPath: "/p", creditsCharged: 4 });
    expect(returnedPaid.html).toMatch(/not charged again/);
    expect(returnedPaid.html).toMatch(/credits go back/);
  });

  it("a single credit is singular", () => {
    const mail = buildCreatorRequestCancelledEmail({
      creatorName: null,
      title: null,
      refundedCredits: 1,
      cause: "CLAIM_TIMEOUT",
      linkPath: "/p",
    });
    expect(mail.html).toContain("1 credit</strong>");
  });

  it("the editor's 'claim expired' copy differs for re-offered vs cancelled", () => {
    const reopened = buildEditorClaimReturnedEmail({
      editorName: "Sam",
      title: "A cut",
      cancelled: false,
      marketplacePath: "/editor/marketplace",
    });
    const cancelled = buildEditorClaimReturnedEmail({
      editorName: "Sam",
      title: "A cut",
      cancelled: true,
      marketplacePath: "/editor/marketplace",
    });
    // "You can claim it again" is FALSE for a cancelled request.
    expect(reopened.html).toMatch(/you can claim it again/i);
    expect(cancelled.html).not.toMatch(/you can claim it again/i);
    expect(cancelled.html).toMatch(/nothing further to deliver/i);
    // Both must mention the freed slot — losing a claim changes capacity, and an
    // unexplained slot change is what makes a cap feel arbitrary.
    expect(reopened.html).toMatch(/frees one of your active job slots/i);
    expect(cancelled.html).toMatch(/frees one of your active job slots/i);
  });

  it("the delivered email tells a creator whose post time has PASSED to re-time it", () => {
    const mail = buildCreatorRequestDeliveredEmail({
      creatorName: "Nova",
      title: "A cut",
      editorName: "Sam",
      deliveryNote: null,
      scheduledAt: new Date(NOW.getTime() - 4 * HOUR),
      linkPath: "/p",
      now: NOW,
    });
    expect(mail.html).toMatch(/pick a new time/i);
    expect(mail.html).toMatch(/held rather than published without the edit/i);
  });

  it("a missing title never renders as 'null' or an empty element", () => {
    const mail = buildCreatorRequestClaimedEmail({
      creatorName: null,
      title: null,
      editorName: null,
      clocks: {},
      linkPath: "/p",
      now: NOW,
    });
    expect(mail.html).not.toMatch(/>null</);
    expect(mail.html).toContain("an edit request");
    expect(mail.html).toContain("a Ripple editor");
    // No name ⇒ "Hi there,", not "Hi ,".
    expect(mail.html).toContain("Hi there,");
  });

  it("every email links ABSOLUTELY — a relative href is dead in Apple Mail", () => {
    const mails = [
      buildCreatorRequestClaimedEmail({
        creatorName: "N", title: "T", editorName: "E", clocks: {},
        linkPath: "/posts/create?tab=planner", now: NOW,
      }),
      buildEditorClaimConfirmedEmail({
        editorName: "E", title: "T", creatorName: "N", clocks: {},
        activeClaims: 1, maxActiveClaims: 6, assetCount: 0,
        marketplacePath: "/editor/marketplace", now: NOW,
      }),
      buildEditorJobAvailableEmail({
        editorName: "E", title: "T", creatorName: "N", clocks: {},
        marketplacePath: "/editor/marketplace", now: NOW,
      }),
    ];
    for (const m of mails) {
      const href = m.html.match(/href="([^"]+)"/g) ?? [];
      const appLinks = href.filter((h) => !h.includes("fonts.googleapis.com"));
      expect(appLinks.length).toBeGreaterThan(0);
      for (const h of appLinks) {
        expect(h, `relative href in email: ${h}`).toMatch(/href="https?:\/\//);
      }
    }
  });
});
