/**
 * worker/__tests__/drive-fill-approval-hold.test.ts
 *
 * ⛔ A DRIVE FILL MUST HONOUR THE ROW'S OWN "HOLD FOR MY APPROVAL".
 *
 * ═══ THE DEFECT ════════════════════════════════════════════════════════════
 * `worker/index.ts` computed `needsApproval = postNeedsApproval(folder.campaign)`
 * ONCE PER FOLDER, with NO second `post` argument, and shared that answer with
 * both ingest paths. `lib/approval/gate.ts`'s creator branch is
 * `post?.creatorRequireApproval === true`, so an omitted post makes it
 * `undefined === true` → **false**, always.
 *
 * For the NEW-ROW path that is correct and deliberate — the poller is an
 * unattended import with no per-post user intent, and `lib/approval/gate.ts`
 * says so explicitly.
 *
 * For the SLOT-FILL path it is a bug, because that path does not create a row:
 * it attaches the video to a row THE CREATOR ALREADY MADE. Those rows carry an
 * explicit `creatorRequireApproval: true` — `POST /api/posts/draft:270` and
 * `POST /api/posts/batch-plan` both write it on creation — and the planner's
 * slide-out renders the toggle ON from that persisted column. So the creator
 * was shown "this will wait for me", and the Drive fill published it anyway.
 *
 * The candidate select (`lib/drive/slot-fill.ts`) did not even FETCH the
 * column, so the fill could not have honoured it.
 *
 * ═══ WHAT THIS PINS ════════════════════════════════════════════════════════
 *   1. the fill candidate carries `creatorRequireApproval`, so the decision is
 *      answerable at all;
 *   2. the real gate holds such a row on a creator-owned campaign, and still
 *      refuses to hold on a brand/community one (the brand branch wins, and a
 *      `brandId` campaign never arms the creator branch);
 *   3. `fillPlannedSlot` asks the gate PER ROW rather than reusing the
 *      folder-level answer, and stamps that row's status onto its targets.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { openSlotQueryArgs, type SlotCandidate } from "@/lib/drive/slot-fill";
import { postNeedsApproval } from "@/lib/approval/gate";

const NOW = new Date("2026-08-14T12:00:00.000Z");

function candidate(overrides: Partial<SlotCandidate> = {}): SlotCandidate {
  return {
    id: "slot-1",
    description: "my clip",
    hashtags: null,
    scheduledAt: NOW,
    targets: [],
    creatorRequireApproval: true,
    ...overrides,
  };
}

describe("Drive slot-fill — the candidate can answer the approval question", () => {
  it("selects `creatorRequireApproval` on the open-slot query", () => {
    const args = openSlotQueryArgs({
      campaignId: "c1",
      userId: "u1",
      now: NOW,
    });
    expect(
      (args.select as Record<string, unknown>).creatorRequireApproval,
      "the fill candidate must fetch `creatorRequireApproval`, or the fill " +
        "cannot honour a creator's explicit pre-publish hold",
    ).toBe(true);
  });
});

describe("Drive slot-fill — the real approval gate, per row", () => {
  /** A creator-owned campaign: no brand, so the creator branch is live. */
  const creatorCampaign = {
    brandId: null,
    requireApproval: false,
    approvalMode: "ON_SITE",
  };

  it("HOLDS a creator row that asked to be held", () => {
    expect(postNeedsApproval(creatorCampaign, candidate())).toBe(true);
  });

  it("does NOT hold a row that did not ask", () => {
    expect(
      postNeedsApproval(
        creatorCampaign,
        candidate({ creatorRequireApproval: false }),
      ),
    ).toBe(false);
    expect(
      postNeedsApproval(
        creatorCampaign,
        candidate({ creatorRequireApproval: null }),
      ),
    ).toBe(false);
  });

  it("reproduces the defect: omitting the row can never hold", () => {
    // This is exactly what the worker did — the folder-level call.
    expect(postNeedsApproval(creatorCampaign)).toBe(false);
  });

  it("leaves a BRAND-owned campaign alone — the creator flag is not consulted", () => {
    const brandCampaign = {
      brandId: "brand-1",
      brand: { orgType: "BRAND" },
      requireApproval: false,
      approvalMode: "ON_SITE",
    };
    expect(postNeedsApproval(brandCampaign, candidate())).toBe(false);
  });
});

// ─── The source sentinel ─────────────────────────────────────────────────────

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function fillPlannedSlotBody(): string {
  const src = stripComments(
    fs.readFileSync(path.resolve(__dirname, "..", "index.ts"), "utf8"),
  );
  const start = src.indexOf("async function fillPlannedSlot(args: {");
  expect(start, "fillPlannedSlot was renamed or removed").toBeGreaterThan(-1);
  const end = src.indexOf("\n}\n", start);
  expect(end, "could not find the end of fillPlannedSlot").toBeGreaterThan(start);
  return src.slice(start, end);
}

describe("worker/index.ts fillPlannedSlot — source sentinel", () => {
  it("asks the approval gate about the CLAIMED ROW, not just the folder", () => {
    expect(
      /postNeedsApproval\(\s*(?:args\.)?folder\.campaign\s*,\s*claimed\s*\)/.test(
        fillPlannedSlotBody(),
      ),
      "fillPlannedSlot must call `postNeedsApproval(folder.campaign, claimed)`. " +
        "Reusing the folder-level answer ignores the creator's explicit " +
        "per-post hold on the row it is filling.",
    ).toBe(true);
  });

  it("does not take a pre-computed `status` / `needsApproval` from its caller", () => {
    const body = fillPlannedSlotBody();
    // The args block ends at the first `}): Promise<`.
    const argsBlock = body.slice(0, body.indexOf("}): Promise<"));
    expect(
      /needsApproval\s*:\s*boolean/.test(argsBlock),
      "fillPlannedSlot must not accept a folder-level `needsApproval` — it has " +
        "to derive the answer from the row it claimed, or the two can drift",
    ).toBe(false);
    expect(
      /status\s*:\s*"PENDING_APPROVAL"/.test(argsBlock),
      "fillPlannedSlot must not accept a folder-level `status` — it derives it " +
        "from its own per-row approval answer",
    ).toBe(false);
  });

  it("stamps the ROW's status onto the target seeds it creates", () => {
    expect(
      /\.\.\.seed,[\s\S]{0,120}?status:\s*rowStatus/.test(fillPlannedSlotBody()),
      "seeds are built once per folder with the folder-level status; the fill " +
        "must override it with the row's own, or a held row gets SCHEDULED targets",
    ).toBe(true);
  });
});
