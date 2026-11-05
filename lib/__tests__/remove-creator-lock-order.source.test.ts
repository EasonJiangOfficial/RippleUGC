/**
 * J9-d — SOURCE-ORDER guard for the roster-removal transaction
 * (lib/remove-creator.ts).
 *
 * removeCreatorFromOrg deletes the creator's `BrandMembership(orgId)` row, so it is
 * a per-creator lifecycle writer and MUST take the creator-lifecycle advisory lock
 * as the FIRST statement of its transaction — BEFORE the community `User` FOR SHARE
 * row lock and BEFORE the membership deleteMany — or its membership delete can
 * interleave with a concurrent reassign/delete of the same creator and leave a
 * stale cross-org membership (the J8-1 class).
 *
 * ORDER: the advisory lock (a DIFFERENT lock space than the community → membership
 * → opportunity ROW locks) is taken first, matching lib/user-delete.ts's
 * {advisory(creator) → row locks} acquisition order, so no new deadlock is
 * introduced and the one-advisory-lock-per-tx invariant holds (no va-slot/pay-cycle
 * advisory lock on this path).
 *
 * REGEX guard over raw source (no live-DB harness). Real two-connection
 * serialization / deadlock elimination remains a DEFERRED sim-vs-live CONCERN.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const SRC_PATH = path.resolve(__dirname, "..", "remove-creator.ts");
const raw = readFileSync(SRC_PATH, "utf8");

const code = raw
  .split("\n")
  .filter((line) => {
    const t = line.trim();
    return (
      !t.startsWith("//") &&
      !t.startsWith("*") &&
      !t.startsWith("/*") &&
      !t.startsWith("/**")
    );
  })
  .join("\n");

const iTxOpen = code.indexOf("prisma.$transaction(");
const iLifecycleLock = code.indexOf("acquireCreatorLifecycleLock(");
const iCommunityLock = code.indexOf("lockCommunityRow(");
const iMembershipDelete = code.indexOf("tx.brandMembership.deleteMany(");

describe("J9-d remove-creator — lifecycle lock FIRST", () => {
  it("takes the creator-lifecycle advisory lock exactly once, inside the tx", () => {
    expect(iLifecycleLock).toBeGreaterThan(-1);
    expect(code.indexOf("acquireCreatorLifecycleLock(", iLifecycleLock + 1)).toBe(-1);
    expect(iTxOpen).toBeGreaterThan(-1);
    expect(iTxOpen).toBeLessThan(iLifecycleLock);
  });

  it("the lifecycle advisory lock precedes the community FOR SHARE row lock AND the membership deleteMany (advisory-before-row-locks, aligned with user-delete)", () => {
    expect(iCommunityLock).toBeGreaterThan(-1);
    expect(iMembershipDelete).toBeGreaterThan(-1);
    expect(iLifecycleLock).toBeLessThan(iCommunityLock);
    expect(iLifecycleLock).toBeLessThan(iMembershipDelete);
  });

  it("(J10-4) the lock is the FIRST non-comment statement of the tx callback EXACTLY — nothing runs between `=> {` and the lock (an inserted read before it now FAILS here)", () => {
    // Tighter than "before the community + membership anchors": the stripped code
    // must run straight from the callback body-open `=> {` into `await
    // acquireCreatorLifecycleLock`. A statement inserted before the lock would put
    // non-whitespace between `{` and `await`, breaking this match.
    const between = code.slice(iTxOpen, iLifecycleLock);
    expect(between).toMatch(/=>\s*\{\s*await\s+$/);
  });
});

// 2026-11-04 (verifier): ONE lock convention, Campaign BEFORE ConnectedAccount
// (lib/org/member-account-edit.ts moveStudentAccount, lib/swello/drive-settings.ts,
// the analytics link, the Swello paths). This removal used to detach the
// creator's accounts and only then UPDATE their campaigns, which deadlocked
// (40P01) against a coach bind that locks the deal first. It now locks the
// campaigns it unlinks right after the community row, before the membership
// claim (campaign before membership: the join / absorb / group / invite order)
// and before any ConnectedAccount write.
describe("remove-creator — Campaign rows before ConnectedAccount rows", () => {
  const iCampaignLock = code.indexOf(`SELECT id FROM "Campaign"`);
  const iAccountDetach = code.indexOf("tx.connectedAccount.updateMany(");
  const iCampaignUnlink = code.indexOf("tx.campaign.updateMany(");

  it("locks the creator's campaigns this org unlinks, ORDER BY id, with the lock the unlink UPDATE takes", () => {
    expect(iCampaignLock).toBeGreaterThan(-1);
    const sql = code.slice(iCampaignLock, code.indexOf("`", iCampaignLock)).replace(/\s+/g, " ");
    expect(sql).toContain(`WHERE "brandId" = \${orgId} AND "userId" = \${creatorId}`);
    expect(sql).toContain("ORDER BY id FOR NO KEY UPDATE");
  });

  it("after the lifecycle and community locks, before the membership claim, the account detach and the unlink", () => {
    expect(iLifecycleLock).toBeLessThan(iCampaignLock);
    expect(iCommunityLock).toBeLessThan(iCampaignLock);
    expect(iCampaignLock).toBeLessThan(iMembershipDelete);
    expect(iAccountDetach).toBeGreaterThan(-1);
    expect(iCampaignLock).toBeLessThan(iAccountDetach);
    expect(iAccountDetach).toBeLessThan(iCampaignUnlink);
  });
});
