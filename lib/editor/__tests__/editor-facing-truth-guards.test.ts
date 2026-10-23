/**
 * THREE STATEMENTS THAT HAD TO MATCH THE CODE THEY DESCRIBE —
 * editing-assignment-07, -16, -17.
 *
 * None of these has a runtime seam worth mocking: one is a page's call
 * signature, one is a `console.log` in the Railway worker, and one is a string
 * in the i18n catalogue. Source guards are the honest instrument for all three
 * — the same instrument `__tests__/qa/editing-assignment/editor-pages-source-guards.test.ts`
 * uses for the same reason.
 *
 * ⚠️ Reads through `process.cwd()`, so it audits THIS worktree. Never run a
 * source guard with a cross-worktree `--root`: it fabricates failures.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { marketplace } from "@/lib/i18n/en/marketplace";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("editing-assignment-07 — the course page honours the layout's onboarding exemption", () => {
  it("/editor/course is exempt in the layout AND asks requireEditor to skip the gate", () => {
    // The layout puts the training course outside the onboarding lock ON
    // PURPOSE: a NEW editor is exactly who it is for. The page then called
    // `requireEditor()` with no options, got the 403 the layout had just
    // exempted them from, and turned it into `notFound()` — so an approved
    // editor who had done all three onboarding steps but not pressed confirm
    // got Next's 404 on the one page the layout let them open.
    const layout = read("app/editor/layout.tsx");
    expect(layout).toMatch(
      /ONBOARDING_LOCK_EXEMPT_PATHS = \[[^\]]*"\/editor\/course"/,
    );

    const page = read("app/editor/course/page.tsx");
    expect(page).toMatch(
      /requireEditor\(\s*\{[^}]*allowIncompleteOnboarding:\s*true/,
    );
    // ⚠️ AND THE REAL GATE IS STILL THERE. This must not read as "the course
    // page stopped checking anything": a PENDING applicant or a REVOKED editor
    // has no `approvedEditorSince` and still gets the 404.
    expect(page).toMatch(/approvedEditorSince/);
    expect(page).toMatch(/notFound\(\)/);
  });
});

describe("editing-assignment-16 — the sweep log accounts for every credit it reports", () => {
  const worker = read("worker/index.ts");
  const sweepBlock = worker.slice(
    worker.indexOf("edit-request-timeout-sweep: "),
    worker.indexOf("edit-request-timeout-sweep: ") + 900,
  );

  it("prints reclaimedRefunds beside the other outcomes", () => {
    // The stranded-refund pass gave credits back and was folded into
    // `refundedCredits` with no term to explain it, so "1 unclaimed-cancelled,
    // 8 credits refunded" on a 4-credit job read as a double refund.
    expect(sweepBlock).toContain("summary.reclaimedRefunds");
  });

  it("a tick that ONLY reclaims still logs", () => {
    // The gate is the other half: without `reclaimedRefunds` in the condition,
    // the one event that means a cancel/refund split actually broke produced no
    // line at all.
    const gate = worker.slice(
      worker.indexOf("summary.cancelledUnclaimed > 0"),
      worker.indexOf("edit-request-timeout-sweep: "),
    );
    expect(gate).toContain("summary.reclaimedRefunds > 0");
  });
});

describe("editing-assignment-17 — the Jobs page states the true deadline rule", () => {
  const note = marketplace["claimed.deadlineNote"];

  it("does not promise an automatic return to the pool", () => {
    // MEASURED: missing the delivery deadline does nothing by itself — the
    // CREATOR then chooses re-pool or refund — and the 48h backstop CANCELS and
    // refunds, never re-pools (`sweepAbandonedClaims`, whose `returnedToPool`
    // is a hard-coded 0). The old sentence promised the opposite of both.
    expect(note).not.toMatch(/goes back to the pool, refunded/);
  });

  it("names the creator's choice and the editor's loss", () => {
    expect(note).toMatch(/creator/i);
    expect(note).toMatch(/lose the pay/i);
  });

  it("carries no em dash — it is user-facing copy", () => {
    expect(note).not.toContain("—");
  });
});
