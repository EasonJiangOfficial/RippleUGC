/**
 * lib/email/__tests__/editor-withdrawal.test.ts
 *
 * THE EMAIL THE OWNER ASKED FOR. Owner, 2026-08-09: "dont make it automatically
 * then just have it send a notification to my email".
 *
 * This email IS the feature — nothing else tells the owner an editor is waiting
 * to be paid. So the assertions here are about CONTENT, not markup: anything
 * missing is something he has to go and look up before he can act.
 *
 * ⚠️ PURE BUILDER. No outbox, no provider, no Prisma — nothing to mock.
 */
import { describe, it, expect } from "vitest";
import {
  buildEditorWithdrawalRequestEmail,
  formatMoneyBothUnits,
} from "../editor-withdrawal";

const BASE = {
  requestId: "wr_abc123",
  editorName: "Ed Itor",
  editorEmail: "ed@example.com",
  amountCents: 1050,
  paypalEmail: "ed.itor@paypal-account.example.com",
  requestedAt: new Date("2026-08-09T14:00:00Z"),
  appBaseUrl: "https://www.rippleugc.com",
};

describe("the owner can act on this email without looking anything up", () => {
  const { subject, html } = buildEditorWithdrawalRequestEmail(BASE);

  it("says WHO", () => {
    expect(html).toContain("Ed Itor");
    // The account email too — a display name is not unique and may be blank.
    expect(html).toContain("ed@example.com");
    expect(subject).toContain("Ed Itor");
  });

  it("says HOW MUCH, in BOTH units, labelled", () => {
    // ⚠️ 1 credit = $1.00, so "10.50" is ten dollars fifty — but an editor
    // earns 3.5 CREDITS per edit and the owner types DOLLARS into PayPal. A
    // bare figure is read in whichever unit the reader was already thinking in,
    // and the moment a credit is re-valued that misread costs real money.
    expect(html).toContain("$10.50");
    expect(html).toContain("10.50 credits");
    expect(subject).toContain("$10.50");
  });

  it("says WHERE — the REAL PayPal address, in full", () => {
    // The one place the address appears unmasked, because the owner has to
    // type it into PayPal. A mask is unusable for actually sending money.
    expect(html).toContain("ed.itor@paypal-account.example.com");
  });

  it("says WHEN, as an unambiguous UTC instant", () => {
    // The sending process's timezone is whatever Railway region it landed in,
    // so an unpinned local time renders differently per replica.
    expect(html).toContain("UTC");
    expect(html).toContain("Aug 9");
  });

  it("carries the request id, so he can find the row", () => {
    expect(html).toContain("wr_abc123");
  });

  it("LINKS to where he acts on it, absolutely", () => {
    expect(html).toContain("https://www.rippleugc.com/admin?tab=editors");
    // Never a relative href: Apple Mail rewrites a scheme-less link to
    // `x-webdoc://…`, which opens nothing. (lib/email/app-url.ts's whole point.)
    expect(html).not.toMatch(/href="\/admin/);
  });

  it("says plainly that NOTHING HAS BEEN SENT", () => {
    // An owner who believes the system already paid will not open PayPal.
    expect(html).toContain("Nothing has been sent");
    expect(html).toMatch(/does not pay editors automatically/i);
    expect(html).toMatch(/by hand/i);
  });

  it("tells him to mark it paid afterwards, and that doing so contacts nobody", () => {
    expect(html).toMatch(/mark the request as paid|mark it paid/i);
    expect(html).toMatch(/does not send money/i);
  });

  it("says this is contractor pay, not escrow and not a brand payout", () => {
    // Spec Q13's legal distinction, restated where a human will actually read
    // it — the owner is the person who could otherwise conflate them.
    expect(html).toMatch(/not escrow/i);
    expect(html).toMatch(/1 credit = \$1\.00/);
  });
});

describe("escaping", () => {
  it("escapes a hostile display name rather than rendering it", () => {
    const { html, subject } = buildEditorWithdrawalRequestEmail({
      ...BASE,
      editorName: '<script>alert("x")</script>',
    });
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(subject).toContain("<script>"); // subject is plain text, not HTML
  });

  it("escapes the address too — defence in depth behind parsePayPalEmail", () => {
    const { html } = buildEditorWithdrawalRequestEmail({
      ...BASE,
      paypalEmail: 'a"><b>@x.com',
    });
    expect(html).not.toContain('"><b>');
    expect(html).toContain("&quot;&gt;&lt;b&gt;");
  });

  it("falls back to the account email when the display name is blank", () => {
    const { html } = buildEditorWithdrawalRequestEmail({
      ...BASE,
      editorName: "   ",
    });
    expect(html).toContain("ed@example.com");
  });
});

describe("formatMoneyBothUnits", () => {
  it.each([
    [1000, "$10.00 (10.00 credits)"],
    [1050, "$10.50 (10.50 credits)"],
    [350, "$3.50 (3.50 credits)"],
    [123456, "$1234.56 (1234.56 credits)"],
  ])("renders %d cents as %s", (cents, expected) => {
    // Dollars FIRST because the action is denominated in dollars; credits
    // second because that is the unit the threshold is expressed in.
    expect(formatMoneyBothUnits(cents)).toBe(expected);
  });

  it("uses integer arithmetic, never toFixed on a float", () => {
    // `formatCredits` is exact for every safe integer; `/100` is not.
    expect(formatMoneyBothUnits(1)).toBe("$0.01 (0.01 credits)");
    expect(formatMoneyBothUnits(1005)).toBe("$10.05 (10.05 credits)");
  });
});

describe("the builder is pure", () => {
  it("returns the same output for the same input, with no I/O", () => {
    const a = buildEditorWithdrawalRequestEmail(BASE);
    const b = buildEditorWithdrawalRequestEmail(BASE);
    expect(a).toEqual(b);
  });

  it("normalises a trailing slash on the base URL", () => {
    const { html } = buildEditorWithdrawalRequestEmail({
      ...BASE,
      appBaseUrl: "https://www.rippleugc.com/",
    });
    expect(html).toContain("https://www.rippleugc.com/admin?tab=editors");
    expect(html).not.toContain("rippleugc.com//admin");
  });
});

it("tells the owner to pay Wise when the request snapshot chose Wise", () => {
  const {html}=buildEditorWithdrawalRequestEmail({...BASE,payoutMethod:"WISE",paypalEmail:"wise@example.invalid"});
  expect(html).toContain("Send to (Wise)");
  expect(html).toContain("Wise by hand");
  expect(html).toContain("wise@example.invalid");
  expect(html).not.toContain("Send to (PayPal)");
});
