/**
 * SOURCE GUARD — "every write path that can move an account onto or off a
 * campaign asks the boosted question".
 *
 * The defect this pins was not any single missing check. It was the SHAPE: the
 * invariant lived at 4 of 7 creator-reachable write paths because each new path
 * wrote its own campaign lookup and the connect-mode question never came up.
 * Patching three call sites would rebuild the same shape one release later, so
 * the deliverable is this scan, not the patches.
 *
 * It reads the SOURCE TREE from disk and fails when a file that writes
 * `ConnectedAccount.campaignId` neither routes through the shared guard nor
 * appears below with a written reason. Adding an eighth writer therefore fails
 * the suite until its author states which one applies.
 *
 * ponytail: the writer detector is a windowed regex, not a TS parser — it looks
 * for `campaignId` within 600 chars of a `connectedAccount.<mutation>(` call.
 * That over-matches (harmless: an extra file just has to justify itself) far
 * more readily than it under-matches. Upgrade to ts-morph only if a real writer
 * ever slips past the window.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import { join, relative, sep } from "path";

const ROOT = process.cwd();
const SEARCH_DIRS = ["app", "lib", "worker"];

/** The shared asking-point, and the pure predicate it wraps. Either counts. */
const GUARD_MODULES = [
  "@/lib/connected-account/campaign-bind-guard",
  "@/lib/connected-account/admin-connect-policy",
  // The admin bind/unbind driver is itself the ADMIN path — it imports the
  // policy transitively and enforces the inverse rule (BOOSTED only).
  "@/lib/connected-account/admin-connect",
];

/**
 * Writers that are correct WITHOUT the guard, each with the reason. A new entry
 * here is a claim someone has to defend in review — which is the point.
 */
const JUSTIFIED_WITHOUT_GUARD: Record<string, string> = {
  "lib/connected-account/admin-connect.ts":
    "IS the admin path. Enforces the inverse rule (refuses anything NOT boosted) " +
    "and deliberately allows an admin DETACH from a since-un-boosted campaign.",
  "lib/campaign-delete.ts":
    "The campaign is being deleted. Detaching its accounts is the deletion, not a " +
    "re-point — there is no campaign left for the invariant to protect.",
  "lib/remove-creator.ts":
    "Operator removes the creator wholesale. Same reasoning as campaign-delete: the " +
    "owning side is going away, and this is not a creator-reachable path.",
  "lib/accounts/retire-superseded.ts":
    "Not a re-point and not a detach. On a reconnect it CARRIES THE SAME campaign " +
    "forward from a superseded row to its survivor — same user, same normalized " +
    "@handle — and only when `survivor.campaignId` is null, so it can adopt an " +
    "orphaned link but can never move an account onto a DIFFERENT campaign or off " +
    "one. The retirement write itself stamps `disconnectedAt` ONLY and deliberately " +
    "leaves `campaignId` in place (clearing it was a real money bug, 2026-08-20: " +
    "both pay paths scope the earnings basis by `connectedAccount.campaign.brandId`).",
  "lib/connected-account/youtube-direct-connect.ts":
    "Persistence only. Its one caller, app/api/oauth/youtube/callback/route.ts, " +
    "passes the `bind` that resolveCreatorCampaignBinding (admin-connect) returned, " +
    "which is null for an ADMIN_CONTROLLED (boosted) campaign; with no campaign it " +
    "writes `campaignId: undefined`, which leaves the row's binding untouched.",
  "lib/campaign/attach-wizard-accounts.ts":
    "Structurally out of reach. It only ever writes onto the REPLICA the join wizard " +
    "just created (masterCampaignId non-null ⇒ campaignConnectMode returns " +
    "CREATOR_CONNECTED, never ADMIN_CONTROLLED), and its claim is fenced on " +
    "`campaignId: null`, so it can adopt an orphan but can never detach anything.",
};

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".next" || entry === "__tests__") {
      continue;
    }
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) out.push(full);
  }
  return out;
}

const MUTATION = /connectedAccount\s*\.\s*(update|updateMany|upsert|create|createMany)\s*\(/g;
const PAYLOAD_KEY = /\b(data|create|update)\s*:\s*\{/g;

/** The balanced `{...}` starting at `open`, or "" if it never closes. */
function balancedObject(source: string, open: number): string {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(open, i + 1);
  }
  return "";
}

/**
 * Does this source write `campaignId` through a ConnectedAccount mutation?
 *
 * Reads the mutation's WRITE PAYLOAD, not a character window. The window
 * version reported three false positives — `batch-publish`, `retry-publish` and
 * the worker all write `{ updatedAt: new Date() }` as a row-lock touch and then
 * call `verifyTargetCampaignIntact(campaignId, …)` a few lines below, which a
 * proximity match cannot tell apart from an actual campaign write. A guard that
 * cries wolf gets its allowlist padded until it guards nothing.
 */
function writesCampaignId(source: string): boolean {
  MUTATION.lastIndex = 0;
  for (let m = MUTATION.exec(source); m !== null; m = MUTATION.exec(source)) {
    const args = balancedObject(source, source.indexOf("{", m.index));
    PAYLOAD_KEY.lastIndex = 0;
    for (let k = PAYLOAD_KEY.exec(args); k !== null; k = PAYLOAD_KEY.exec(args)) {
      const payload = balancedObject(args, args.indexOf("{", k.index));
      if (payload.includes("campaignId")) return true;
    }
  }
  return false;
}

function findCampaignIdWriters(): string[] {
  const writers: string[] = [];
  for (const dir of SEARCH_DIRS) {
    let files: string[];
    try {
      files = walk(join(ROOT, dir));
    } catch {
      continue; // directory absent in this checkout
    }
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      if (writesCampaignId(source)) {
        writers.push(relative(ROOT, file).split(sep).join("/"));
      }
    }
  }
  return writers.sort();
}

describe("every ConnectedAccount.campaignId writer asks the boosted question", () => {
  const writers = findCampaignIdWriters();

  it("finds writers at all — a scan that matches nothing proves nothing", () => {
    expect(writers.length).toBeGreaterThan(5);
  });

  it.each(findCampaignIdWriters())(
    "%s routes through the shared guard (or is justified)",
    (file) => {
      const reason = JUSTIFIED_WITHOUT_GUARD[file];
      if (reason) {
        // A justification must actually say something.
        expect(reason.length).toBeGreaterThan(40);
        return;
      }
      const source = readFileSync(join(ROOT, file), "utf8");
      const guarded = GUARD_MODULES.some((mod) => source.includes(mod));
      expect(
        guarded,
        `${file} writes ConnectedAccount.campaignId but never asks whether the ` +
          `campaign is admin-controlled (boosted). Either import ` +
          `refuseAdminControlledCampaignWrite from ` +
          `@/lib/connected-account/campaign-bind-guard, or add ${file} to ` +
          `JUSTIFIED_WITHOUT_GUARD in this test with the reason it is safe.`,
      ).toBe(true);
    },
  );

  it("the three paths the report named are all covered now", () => {
    // Named explicitly so a refactor that drops one is a loud failure rather
    // than a silently shorter `it.each` list.
    for (const file of [
      "app/api/accounts/[id]/route.ts",
      "app/api/campaigns/[id]/accounts/[accountId]/route.ts",
      "app/api/webhooks/post-for-me/route.ts",
    ]) {
      expect(writers).toContain(file);
      const source = readFileSync(join(ROOT, file), "utf8");
      expect(source).toContain("@/lib/connected-account/campaign-bind-guard");
    }
  });
});
