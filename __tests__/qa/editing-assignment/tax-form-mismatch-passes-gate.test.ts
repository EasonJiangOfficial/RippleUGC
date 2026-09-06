/**
 * editing-assignment-08 — a filed tax form of the WRONG type satisfies the
 * onboarding gate. Black-box on the lane (b3-onboarding-steps.mts step 5): an
 * editor who answered "not a US person" with a FILED W9 on file is admitted to
 * claim ("[200] ok"), and `getEditorTaxFormStatus` reports both
 * `satisfied: true` and `filedFormMismatch: true` for the same row. The
 * residency answer can be changed after filing (`setEditorTaxResidency`,
 * lib/editor/payout-account.ts:202-217, never supersedes the form), so the
 * mismatch is reachable from the product.
 *
 * Suspected cause: lib/editor/tax-form.ts:180 `satisfied: usPerson !== null &&
 * filed !== null` ignores `filedFormMismatch`; lib/editor/withdrawal.ts:617
 * reads the same `satisfied`.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    editorPayoutAccount: {
      findUnique: vi.fn(async () => ({ paypalEmailMasked: "e***@x", version: 1, updatedAt: new Date(), usPerson: false })),
    },
    editorTaxForm: {
      findFirst: vi.fn(async () => ({ id: "tf1", formType: "W9", status: "FILED", contentType: "application/pdf", sizeBytes: 10, uploadedAt: new Date(), supersededAt: null, createdAt: new Date() })),
    },
  },
}));

import { getEditorTaxFormStatus } from "@/lib/editor/tax-form";

describe("editing-assignment-08: W9 on file, non-US declared", () => {
  it("is not a satisfied tax step", async () => {
    const status = await getEditorTaxFormStatus("ed_1");
    expect(status.filedFormMismatch).toBe(true);
    // FAILS TODAY: satisfied is true while the filed form is the wrong one.
    expect(status.satisfied).toBe(false);
  });
});
