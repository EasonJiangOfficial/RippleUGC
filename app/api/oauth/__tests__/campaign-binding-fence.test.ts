/**
 * ⛳ STRUCTURAL GUARD: every OAuth callback that campaign-binds an account must
 * go through the ONE shared fence.
 *
 * Three callbacks (Instagram, TikTok, YouTube) each carried their own inline
 * copy of the campaign-ownership check:
 *
 *   prisma.campaign.findFirst({ where: { id: campaignId, userId }, select: { id: true } })
 *
 * Admin-controlled connection adds a second condition to that decision (a
 * BOOSTED campaign's account is bound by an admin, not the creator). Three
 * copies of a two-condition rule is three chances to update two of them — and
 * the one that gets missed is a boosted campaign the creator can still
 * re-point through OAuth, which is the whole feature defeated by an omission
 * nobody reviews.
 *
 * So: the inline query is GONE from all three, and each one CALLS the shared
 * helper.
 *
 * ⚠️ ASSERTS THE CALL, NOT THE IMPORT. A leftover `import { … }` line satisfies
 * a naive `src.includes("creatorBindableCampaignId")` while the call site has
 * been reverted to an inline query — the guard would be green against exactly
 * the regression it exists to catch. Both halves are checked, and the
 * import-only case is asserted to FAIL below.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const CALLBACKS = [
  ["instagram", "../../oauth/instagram/callback/route.ts", "creatorBindableCampaignId"],
  ["tiktok", "../../oauth/tiktok/callback/route.ts", "creatorBindableCampaignId"],
  // YouTube needs the richer outcome: it hard-fails NOT_OWNED but must NOT
  // hard-fail ADMIN_CONTROLLED (see its inline comment).
  ["youtube", "../../oauth/youtube/callback/route.ts", "resolveCreatorCampaignBinding"],
] as const;

/**
 * The inline ownership query this feature replaced, whitespace-insensitive.
 * Matching `campaign.findFirst` alone would be wrong — the callbacks
 * legitimately query campaigns for other reasons — so this pins the specific
 * `{ id: <something>, userId: … }` + `select: { id: true }` shape.
 */
const INLINE_OWNERSHIP_QUERY =
  /campaign\s*\.\s*findFirst\s*\(\s*\{\s*where:\s*\{\s*id:\s*\w+\s*,\s*userId:[^}]*\}\s*,\s*select:\s*\{\s*id:\s*true\s*\}/;

describe("the campaign-binding fence is shared, not copied", () => {
  it.each(CALLBACKS)("%s CALLS the shared helper", (_name, path, helper) => {
    const src = read(path);
    // `await helper(` — the CALL, not the import line.
    expect(src).toMatch(new RegExp(`await\\s+${helper}\\s*\\(`));
  });

  it.each(CALLBACKS)("%s no longer carries the inline ownership query", (_n, path) => {
    expect(read(path)).not.toMatch(INLINE_OWNERSHIP_QUERY);
  });

  it("⛔ the CALL assertion is not satisfied by an import alone", () => {
    // Mutation proof, inline: this is what a reverted call site looks like.
    const importOnly = `
      import { creatorBindableCampaignId } from "@/lib/connected-account/admin-connect";
      const ownedCampaignId = campaignId &&
        (await prisma.campaign.findFirst({ where: { id: campaignId, userId: userId! }, select: { id: true } }))
          ? campaignId : null;
    `;
    expect(importOnly).toContain("creatorBindableCampaignId"); // the naive guard passes
    expect(importOnly).not.toMatch(/await\s+creatorBindableCampaignId\s*\(/); // this one does not
    expect(importOnly).toMatch(INLINE_OWNERSHIP_QUERY); // and the query check catches it too
  });

  it("the shared helper is the module the policy lives next to", () => {
    for (const [, path] of CALLBACKS.map((c) => [c[0], c[1]] as const)) {
      expect(read(path)).toMatch(
        /from "@\/lib\/connected-account\/admin-connect"/,
      );
    }
  });
});
