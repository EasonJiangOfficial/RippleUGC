/**
 * worker/__tests__/drive-fill-premium-rail.test.ts
 *
 * ⛔ THE DRIVE WATCH INGEST MUST NOT DROP A ROW'S PREMIUM-RAIL OPT-IN.
 *
 * ═══ THE SEAM ══════════════════════════════════════════════════════════════
 * `worker/index.ts` `fillPlannedSlot` attaches a Drive video to an EXISTING,
 * creator-made, videoless planner row and then dispatches it through
 * `dispatchDriveImportedPost` → `enqueueScheduledPublish` →
 * `resolvePublishDestination`. That is the right chain: the rail decision has
 * exactly one home and the Drive path routes through it.
 *
 * But the resolver decides from the INTENT it is handed, and the premium
 * (partner / boosted) rail is a PER-POST OPT-IN carried on the row
 * (`ScheduledPost.premiumRail`, `lib/plan/publish-routing.ts`). A planner row
 * can already hold `premiumRail = true` before any video exists —
 * `POST /api/posts/batch-plan` writes exactly that on a videoless `SCHEDULED`
 * row, which is precisely the shape `openSlotQueryArgs` (lib/drive/slot-fill.ts)
 * selects as a fill candidate.
 *
 * So if the worker's intent OMITS `premiumRail`, `resolvePublishRouting`
 * returns `AUTO_PUBLISH` on its first line and the post is enqueued onto the
 * API rail. On a BOOSTED campaign that is the one outcome the boosted rail
 * exists to prevent: the connected accounts are partner-operated and hand-run
 * on real devices, and auto-publishing through them is the whole failure mode.
 * The `PREMIUM_POST` debit is skipped too, so the post is also unbilled.
 *
 * The NEW-ROW ingest path is unaffected either way — a row the worker just
 * created carries the `false` default (`PREMIUM_RAIL_OPT_IN_DEFAULT`), so
 * threading the column is a no-op there and correct here. One decision, one
 * function, read from the row instead of assumed.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { resolvePublishDestination } from "@/lib/scheduling/destination";
import type { PublishDestinationIntent } from "@/lib/scheduling/destination";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";

// ─── Sheet provisioning (the premium rail activates with its configuration) ──

const SHEET_ENV: Record<string, string> = {
  GOOGLE_CLIENT_ID: "client-id",
  GOOGLE_CLIENT_SECRET: "client-secret",
  HANDOFF_SHEET_REFRESH_TOKEN: "refresh-token",
  HANDOFF_SHEET_ID: "sheet-id",
};

let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = {};
  for (const name of HANDOFF_SHEET_ENV_VARS) saved[name] = process.env[name];
  for (const [k, v] of Object.entries(SHEET_ENV)) process.env[k] = v;
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

type DestinationClient = NonNullable<
  Parameters<typeof resolvePublishDestination>[1]
>;

const proUser = {
  findUnique: async () => ({
    plan: "PRO",
    trialEndsAt: null,
    stripeSubscriptionId: "sub_1",
    trialDecisionMade: true,
  }),
};

/** A boosted campaign + a PRO owner — the only shape that can reach the Sheet. */
function client(fulfilment: "BOOSTED" | "NORMAL"): DestinationClient {
  return {
    campaign: { findUnique: async () => ({ fulfilment }) },
    user: proUser,
  } as unknown as DestinationClient;
}

/**
 * The intent `dispatchDriveImportedPost` builds, minus the rail. `plan` is
 * threaded exactly as the worker threads `loadEffectivePlan(post.userId)`.
 */
function driveWatchIntent(
  overrides: Partial<PublishDestinationIntent> = {},
): PublishDestinationIntent {
  return {
    origin: "DRIVE_WATCH_WORKER",
    userId: "user-1",
    campaignId: "campaign-boosted",
    hasVideo: true,
    willPublish: true,
    plan: "PRO",
    ...overrides,
  } as PublishDestinationIntent;
}

describe("Drive watch dispatch — the row's premium-rail opt-in", () => {
  // SPEC CHANGE (owner 2026-10-21: "turn off boosted posting across the board
  // for everyone"): a boosted-campaign row, opted in or not, never reaches the
  // staff Sheet again. These two used to expect EXTERNAL_SHEET.
  it("keeps a filled boosted-campaign row on the API rail even with the opt-in threaded", async () => {
    const destination = await resolvePublishDestination(
      driveWatchIntent({ premiumRail: true }),
      client("BOOSTED"),
    );
    expect(destination).toBe("PUBLISH_QUEUE");
  });

  it("keeps a boosted-campaign row on the API rail when the stamp is dropped", async () => {
    const destination = await resolvePublishDestination(
      driveWatchIntent(),
      client("BOOSTED"),
    );
    expect(destination).toBe("PUBLISH_QUEUE");
  });

  it("keeps a NON-boosted campaign on the API rail even with the opt-in", async () => {
    const destination = await resolvePublishDestination(
      driveWatchIntent({ premiumRail: true }),
      client("NORMAL"),
    );
    expect(destination).toBe("PUBLISH_QUEUE");
  });
});

// ─── The source sentinel ─────────────────────────────────────────────────────

/**
 * Strip comments so this file's own subject matter, discussed at length in
 * `worker/index.ts`'s prose, cannot make the guard pass vacuously.
 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function dispatchBody(): string {
  const src = stripComments(
    fs.readFileSync(
      path.resolve(__dirname, "..", "index.ts"),
      "utf8",
    ),
  );
  const start = src.indexOf("async function dispatchDriveImportedPost(");
  expect(start, "dispatchDriveImportedPost was renamed or removed").toBeGreaterThan(-1);
  const end = src.indexOf("\n}\n", start);
  expect(end, "could not find the end of dispatchDriveImportedPost").toBeGreaterThan(start);
  return src.slice(start, end);
}

describe("worker/index.ts dispatchDriveImportedPost — source sentinel", () => {
  it("threads the ROW's `premiumRail` into the publish intent", () => {
    const body = dispatchBody();
    expect(
      /premiumRail:\s*post\.premiumRail/.test(body),
      "dispatchDriveImportedPost must pass `premiumRail: post.premiumRail` into " +
        "enqueueScheduledPublish's intent. Without it a Drive-filled planner row " +
        "that opted into the premium/boosted rail auto-publishes through the " +
        "creator's connected accounts and is never charged.",
    ).toBe(true);
  });

  it("declares `premiumRail` on the post argument it reads it from", () => {
    const body = dispatchBody();
    expect(
      /premiumRail:\s*boolean/.test(body),
      "the `post` parameter of dispatchDriveImportedPost must declare " +
        "`premiumRail: boolean`, so both ingest call sites are forced to supply it",
    ).toBe(true);
  });
});

/**
 * ⛳ THE FOLDER DEFAULT (owner, 2026-08-14): *"For Google Drive I should be able
 * to choose whether post should be posted normally or boosted depending on the
 * campaign status, boosted or normal."* — with boosted as the DEFAULT on a
 * boosted campaign.
 *
 * A row the Drive poller CREATES has no creator opt-in to inherit, so the
 * campaign is what decides it. On a NORMAL campaign the premium rail is not
 * available at all, and `resolvePublishRouting` would refuse it anyway — so the
 * stamp must be the campaign's own answer, not an unconditional `true`.
 */
describe("worker/index.ts new-row ingest — the folder's rail default", () => {
  it("stamps `premiumRail` from the campaign's fulfilment on rows it creates", () => {
    const src = stripComments(
      fs.readFileSync(path.resolve(__dirname, "..", "index.ts"), "utf8"),
    );
    // `INITIAL_TOP_SORT_ORDER + fileIndex` appears only in the Drive
    // new-row create's data block — anchor on it and read that block.
    const anchor = src.indexOf("INITIAL_TOP_SORT_ORDER + fileIndex");
    expect(anchor, "the Drive new-row create was restructured").toBeGreaterThan(-1);
    const block = src.slice(Math.max(0, anchor - 2500), anchor);

    expect(
      /premiumRail:/.test(block),
      "the Drive new-row create must write `premiumRail` onto the row it makes, " +
        "or a boosted campaign's Drive auto-posts silently stay on the API rail",
    ).toBe(true);
    expect(
      /CAMPAIGN_FULFILMENT\.BOOSTED/.test(block),
      "the stamp must be derived from the CAMPAIGN's fulfilment — an " +
        "unconditional true would put a normal campaign's posts on a rail it " +
        "cannot use",
    ).toBe(true);
  });

  // ⚠️ SUPERSEDED 2026-08-29. `folder.premiumRail` is the FOLDER'S CHOICE, not
  // a "leftover" — the owner asked for it on 2026-08-14 and the 2026-08-15
  // campaign-owns-the-rail ruling made it dead. It is honoured again, still
  // gated by fulfilment, and NULL (every folder that exists) is unchanged.
  it("honours the folder's choice, gated by the campaign, via the shared helper", () => {
    const src = stripComments(
      fs.readFileSync(path.resolve(__dirname, "..", "index.ts"), "utf8"),
    );
    const anchor = src.indexOf("INITIAL_TOP_SORT_ORDER + fileIndex");
    expect(
      /premiumRail: driveStampedPremiumRail/.test(
        src.slice(Math.max(0, anchor - 3500), anchor),
      ),
      "the new-row stamp must come from the shared helper, not a local expression",
    ).toBe(true);
    expect(
      /const driveCampaignBoosted =[\s\S]{0,80}?fulfilment === CAMPAIGN_FULFILMENT\.BOOSTED/.test(src),
      "the campaign must still GATE the stamp",
    ).toBe(true);
    expect(
      /stampPremiumRail\(\s*driveCampaignBoosted,\s*folder\.premiumRail/.test(src),
      "the folder's three-state choice must be the helper's second input",
    ).toBe(true);
  });
});

describe("worker/index.ts fillPlannedSlot — source sentinel", () => {
  function fillBody(): string {
    const src = stripComments(
      fs.readFileSync(path.resolve(__dirname, "..", "index.ts"), "utf8"),
    );
    const start = src.indexOf("async function fillPlannedSlot(");
    expect(start, "fillPlannedSlot was renamed or removed").toBeGreaterThan(-1);
    const end = src.indexOf("\n}\n", start);
    expect(end, "could not find the end of fillPlannedSlot").toBeGreaterThan(start);
    return src.slice(start, end);
  }

  /**
   * ⚠️ SUPERSEDED 2026-08-31. This used to assert the fill stamps from
   * `fulfilment` ALONE, and that was correct for exactly as long as
   * `WatchFolder.premiumRail` was dead. Owner, 2026-08-31, verbatim: *"For every
   * campaign, for Boosted campaigns on the Google Drive thing, the user should
   * be able to select if they want it normally posted or Boosted"* — so the
   * folder's toggle is live, and `fulfilment` alone would stamp BOOSTED on a
   * fill whose PostTargets were built from a folder the creator switched to
   * NORMAL: partner-rate billing against the creator's own API accounts.
   *
   * The reasoning the old assertion rested on is UNCHANGED and still in the
   * source comment: the CLAIMED ROW's own `premiumRail` is still not read,
   * because `ScheduledPost.premiumRail` is non-nullable `@default(false)` and a
   * videoless shell cannot express "never chose". What changed is only which
   * FOLDER-side answer is used — `stampPremiumRail(campaignBoosted,
   * folder.premiumRail)` instead of `fulfilment` on its own — so the targets
   * and the rail come from one answer.
   */
  it("stamps premiumRail from the folder's rail on the claimed row", () => {
    const body = fillBody();
    expect(
      /premiumRail: driveFolderRail\(folder\)/.test(body),
      "fill must overwrite the claimed row's premiumRail from the FOLDER's rail " +
        "(campaign gates, folder chooses), or a leftover-false row on a boosted " +
        "campaign skips the 3-hour freeze and delete refund — and a boosted stamp " +
        "on a normal-rail folder bills the partner rate for the creator's own accounts",
    ).toBe(true);
    expect(
      /premiumRail:\s*claimed\./.test(body),
      "fill must NOT read the claimed shell's own premiumRail — that column is " +
        "non-nullable @default(false), so a shell cannot express 'never chose'",
    ).toBe(false);
  });

  // SPEC CHANGE (owner 2026-10-21): the folder rail is always the normal one.
  it("driveFolderRail answers the normal rail for every folder", () => {
    const src = stripComments(
      fs.readFileSync(path.resolve(__dirname, "..", "index.ts"), "utf8"),
    );
    expect(/function driveFolderRail\([^)]*\): boolean \{\s*void folder;\s*return false;/.test(src)).toBe(true);
  });
});
