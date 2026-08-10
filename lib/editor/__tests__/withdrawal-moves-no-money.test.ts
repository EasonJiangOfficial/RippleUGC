/**
 * lib/editor/__tests__/withdrawal-moves-no-money.test.ts
 *
 * ⛔ THE GUARD THAT THIS WHOLE LANE IS SAFE: an editor-initiated withdrawal
 * REQUEST cannot become a payment.
 *
 * ═══ WHY THIS FILE EXISTS, AND WHY IT IS STRUCTURAL ════════════════════════
 * The owner ASKED for an auto-send first, on 2026-08-09: "editors should be
 * able to attach their wise or paypal or something and it should be able to
 * send it without admin approval". He WITHDREW that the same day: "dont make it
 * automatically then just have it send a notification to my email, have them
 * input their paypal email though".
 *
 * So the auto-send is a design that was WANTED, was SPECIFIED, and was then
 * cancelled — which makes "just wire it to sendEditorPayout, that was the plan
 * anyway" a two-line edit somebody will genuinely be tempted to make, in a
 * module that already knows the amount, the editor and the destination. No
 * behavioural test can catch that: a new call site would simply be new
 * behaviour, and every test here would stay green.
 *
 * This file is what makes it fail. It scans the SOURCE of the withdrawal lane
 * and asserts, structurally, that none of it can move money — and it derives
 * the set of files from the tree rather than hard-coding a list, so a new
 * module dropped into the lane is covered the moment it is written.
 *
 * ⚠️ COMMENTS ARE STRIPPED BEFORE MATCHING. Every file in this lane discusses
 * `sendEditorPayout`, escrow and `PAYMENT_MODE` at length in its header,
 * precisely so a future reader does not wire them together — and a naive text
 * search would flag that prose as the violation it warns against. (That exact
 * bug has bitten this repo four times.)
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

/** Repo root — this file lives at <root>/lib/editor/__tests__/. */
const ROOT = join(__dirname, "..", "..", "..");

/**
 * THE LANE. Every runtime file the editor-withdrawal feature added, DERIVED
 * from the tree by name rather than listed, so a `withdrawal-<anything>.ts`
 * added tomorrow is scanned without anyone remembering to add it here.
 */
const LANE_FILES: readonly string[] = [
  ...readdirSync(join(ROOT, "lib/editor"))
    .filter(
      (name) =>
        (name.startsWith("withdrawal") || name.startsWith("payout-account") ||
          name.startsWith("payout-destination") ||
          // The TAX CERTIFICATE lane (owner 2026-08-09, "can I just send them a
          // form through ripple"). It gates the withdrawal request, so it is
          // part of this lane and must be held to the same "no money moves
          // here" standard — `tax-form.ts` knows the editor, the amount is one
          // join away, and "just pay them now that the form is in" is exactly
          // the tempting two-line edit this file exists to fail.
          name.startsWith("tax-form")) &&
        name.endsWith(".ts"),
    )
    .map((name) => `lib/editor/${name}`),
  "lib/email/editor-withdrawal.ts",
  "app/api/editor/withdrawals/route.ts",
  "app/api/editor/payout-account/route.ts",
  "app/api/editor/tax-form/route.ts",
  "app/api/editor/tax-form/upload-url/route.ts",
  "app/api/admin/editor-withdrawals/route.ts",
  "app/api/admin/editor-tax-forms/route.ts",
];

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function laneCode(rel: string): string {
  return stripComments(readFileSync(join(ROOT, rel), "utf8"));
}

describe("the withdrawal lane is a lane of ROWS, not of payments", () => {
  it("the lane is non-empty and includes every module it should", () => {
    // ⚠️ NON-VACUITY. If the glob above ever stopped matching (a rename, a
    // move), every assertion below would iterate an EMPTY list and this guard
    // would silently stop enforcing anything.
    expect(LANE_FILES.length).toBeGreaterThanOrEqual(11);
    for (const rel of [
      "lib/editor/withdrawal.ts",
      "lib/editor/withdrawal-notify.ts",
      "lib/editor/payout-account.ts",
      "lib/editor/payout-destination.ts",
      "lib/editor/tax-form.ts",
      "lib/editor/tax-form-catalog.ts",
      "app/api/editor/withdrawals/route.ts",
      "app/api/editor/tax-form/route.ts",
      "app/api/editor/tax-form/upload-url/route.ts",
      "app/api/admin/editor-withdrawals/route.ts",
      "app/api/admin/editor-tax-forms/route.ts",
    ]) {
      expect(LANE_FILES, `${rel} must be scanned`).toContain(rel);
    }
  });

  it.each(LANE_FILES)("%s calls no payout rail and no provider", (rel) => {
    const code = laneCode(rel);

    // ⛔ THE ONE THE OWNER CANCELLED. Not "does not enable it" — does not
    // MENTION it in code. `lib/editor/payout.ts` keeps exactly the one admin
    // caller it had before this lane existed.
    expect(code, `${rel} must not call sendEditorPayout`).not.toMatch(
      /sendEditorPayout/,
    );
    expect(code, `${rel} must not import the payout rail`).not.toMatch(
      /@\/lib\/editor\/payout"|from "\.\/payout"/,
    );

    // ⛔ AND NO PROVIDER, DIRECTLY OR OTHERWISE.
    expect(code, `${rel} must not contact Wise`).not.toMatch(
      /wise-payouts|wise-client|sendWisePayout/,
    );
    expect(code, `${rel} must not contact PayPal's API`).not.toMatch(
      /paypal-payouts|paypal-client|sendPayPalPayout/,
    );
    expect(code, `${rel} must not use Stripe`).not.toMatch(
      /@\/lib\/stripe|createTransfer|new Stripe\(/,
    );
    expect(
      code,
      `${rel} must not read Ripple's own provider credentials`,
    ).not.toMatch(/platform-credentials|PLATFORM_WISE|PLATFORM_PAYPAL/);
  });

  it.each(LANE_FILES)("%s is not escrow and does not touch it", (rel) => {
    const code = laneCode(rel);
    // Spec Q13: escrow models BRAND-FUNDED CREATOR earnings — Ripple holding a
    // THIRD PARTY's money, the verified California escrow-licensing exposure
    // behind the standing "never flip PAYMENT_MODE" block. Paying an editor out
    // of Ripple's OWN revenue is an ordinary contractor payment and a legally
    // different thing. Mixing them corrupts BOTH audits.
    expect(code, `${rel} must not import escrow`).not.toMatch(/lib\/escrow/);
    expect(code, `${rel} must not read PAYMENT_MODE`).not.toMatch(/PAYMENT_MODE/);
    expect(code, `${rel} must not touch an escrow table`).not.toMatch(
      /escrowAccount|escrowLedgerEntry|escrowDeposit/i,
    );
    expect(code, `${rel} must not write Payment rows`).not.toMatch(
      /prisma\.payment\b|prisma\.paymentTransaction\b|\.payment\.create|\.paymentTransaction\./,
    );
    expect(code, `${rel} must not touch pay cycles`).not.toMatch(
      /payCycle|pay-cycle-service/,
    );
  });

  it.each(LANE_FILES)("%s never WRITES the EditorEarning table", (rel) => {
    const code = laneCode(rel);
    // `payout-write-ownership.test.ts` reserves that table to exactly two
    // modules (the accrual path and the payout rail). This lane derives its
    // balance by READING it and writes nothing, which is why that guard stays
    // true and unmodified.
    expect(code, `${rel} must not write EditorEarning`).not.toMatch(
      /\.editorEarning\s*\.\s*(create|createMany|update|updateMany|upsert|delete|deleteMany)\b/,
    );
  });

  it.each(LANE_FILES)("%s never names an EditorEarning paid state", (rel) => {
    const code = laneCode(rel);
    // 'PAID'/'FAILED' belong to EditorEarning and mean "a provider accepted a
    // send and the row carries its reference". This lane's own terminal states
    // are SETTLED / CANCELLED precisely so the two vocabularies cannot be
    // confused into a false join.
    expect(code, `${rel} must not write "PAID"`).not.toMatch(/"PAID"|'PAID'/);
    expect(code, `${rel} must not write "FAILED"`).not.toMatch(
      /"FAILED"|'FAILED'/,
    );
  });

  it("the comment-stripper is not vacuous — it still sees real code", () => {
    // If `stripComments` ever ate real code, every assertion above would pass
    // over an empty string. Prove it does not by checking lines that ARE code.
    const withdrawal = laneCode("lib/editor/withdrawal.ts");
    expect(withdrawal).toMatch(/export async function requestEditorWithdrawal/);
    expect(withdrawal).toMatch(/from "@\/lib\/prisma"/);

    const notify = laneCode("lib/editor/withdrawal-notify.ts");
    expect(notify).toMatch(/from "@\/lib\/email\/outbox"/);

    // And prove the matcher itself BITES: the payout rail — which is NOT in
    // this lane — does contain what we are forbidding here. A guard that
    // cannot fail is worse than no guard.
    const rail = stripComments(
      readFileSync(join(ROOT, "lib/editor/payout.ts"), "utf8"),
    );
    expect(rail).toMatch(/sendWisePayoutWithCredentials/);
    expect(rail).toMatch(/"PAID"/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * `sendEditorPayout` HAS EXACTLY ONE CALLER, and this lane is not it.
 *
 * The parent brief for this unit is explicit: lib/editor/payout.ts stays
 * "written, tested, disabled" and the withdrawal lane "must not become its
 * first caller". The set of callers is DERIVED from the tree — not asserted
 * against a remembered list — so a new one anywhere in the runtime surface
 * fails here.
 */
const SOURCE_DIRS = ["lib", "app", "worker", "components"] as const;
const SKIP_DIRS = new Set([
  "node_modules",
  ".next",
  ".git",
  ".claude",
  "__tests__",
]);

function walk(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    let s;
    try {
      s = statSync(full);
    } catch {
      continue;
    }
    if (s.isDirectory()) walk(full, out);
    else if (
      (name.endsWith(".ts") || name.endsWith(".tsx")) &&
      !name.endsWith(".test.ts") &&
      !name.endsWith(".test.tsx")
    ) {
      out.push(full);
    }
  }
  return out;
}

describe("the payout rail keeps exactly its one pre-existing caller", () => {
  const callers = SOURCE_DIRS.flatMap((d) => walk(join(ROOT, d)))
    .filter((f) => {
      const rel = relative(ROOT, f).split(sep).join("/");
      // The rail itself declares the function; it is not a caller of itself.
      if (rel === "lib/editor/payout.ts") return false;
      return /sendEditorPayout\s*\(/.test(
        stripComments(readFileSync(f, "utf8")),
      );
    })
    .map((f) => relative(ROOT, f).split(sep).join("/"))
    .sort();

  it("is called ONLY from the admin editor-earnings route", () => {
    expect(callers).toEqual(["app/api/admin/editor-earnings/route.ts"]);
  });

  it("the scan is not vacuous — it does find that one caller", () => {
    // If the regex ever stopped matching (a rename, a wrapper), the assertion
    // above would pass over an EMPTY list and the invariant would silently stop
    // being enforced.
    expect(callers.length).toBe(1);
  });

  it("nothing in the editor-facing surface reaches the rail at all", () => {
    // A stricter statement of the same thing, aimed at the direction of travel:
    // /api/editor/** is the EDITOR's own surface, and no editor-authenticated
    // route may reach a payout.
    const editorRoutes = walk(join(ROOT, "app/api/editor"))
      .filter((f) =>
        /sendEditorPayout|isEditorPayoutEnabled|EDITOR_PAYOUT_ENABLED/.test(
          stripComments(readFileSync(f, "utf8")),
        ),
      )
      .map((f) => relative(ROOT, f).split(sep).join("/"));
    expect(editorRoutes).toEqual([]);
    // Non-vacuity: there ARE editor routes to scan.
    expect(walk(join(ROOT, "app/api/editor")).length).toBeGreaterThan(5);
  });
});
