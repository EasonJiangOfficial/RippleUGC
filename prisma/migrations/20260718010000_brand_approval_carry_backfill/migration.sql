-- Backfill Auto Feedback approval config + posting cadence onto EXISTING
-- replica campaigns whose master is brand-sponsored (task #53, owner
-- 2026-07-18: "Approval before posting should only be on brand Campaigns" +
-- explicit backfill approval: "Yeah do the backfill"). This is a DATA
-- migration only — no schema change. It closes the CREATE-TIME gap: before
-- this task, both join paths (lib/campaign/finish-join-campaign.ts,
-- lib/campaign/join-campaign.ts) omitted requireApproval/approvalMode/
-- postIntervalMin from the replica create data, so every replica created
-- before this migration landed on the column schema defaults regardless of
-- what its master had configured. New joins are already fixed by this PR's
-- code change (lib/campaign/brand-approval-carry.ts) — this migration is
-- ONLY for rows that predate it.
--
-- FORWARD-LOOKING ONLY: the Auto Feedback gate (lib/approval/gate.ts,
-- postNeedsApproval) evaluates requireApproval/approvalMode at
-- post-creation / re-hold time (app/api/posts/route.ts,
-- app/api/videos/from-drive-batch/route.ts, worker/index.ts,
-- app/api/posts/[id]/route.ts reHoldForApproval) — it reads a POST row's
-- OWN snapshot state or re-evaluates against the live Campaign row at the
-- moment a NEW post is created. No code path re-scans EXISTING posts and
-- re-holds them when a Campaign's requireApproval flips, so this backfill
-- can never retroactively pull an already-scheduled/published post back
-- into approval — it only changes what posts CREATED AFTER this migration
-- see (owner-approved posture: forward-looking enforcement, not
-- retroactive holds).
--
-- Target (mirrors isBrandSponsoredCampaign, lib/posts/warmup-gate.ts, and
-- the join-time carry helper, lib/campaign/brand-approval-carry.ts):
--   replica campaigns (masterCampaignId IS NOT NULL) whose MASTER has
--   brandId IS NOT NULL AND that brand's User.orgType <> 'COMMUNITY'.
--   The INNER JOIN to "User" is itself the fail-closed guard: a master row
--   whose brandId doesn't resolve to a real User row (should be impossible —
--   Campaign.brand has onDelete: SetNull, so a deleted brand clears
--   master.brandId to null) is excluded, never defaulted to "carry".
--
-- Field semantics:
--   requireApproval / approvalMode -> ALWAYS align to the master. No
--     creator-facing or admin surface has EVER set these on a replica
--     (app/api/brand/campaign/route.ts is brand-only + COMMUNITY-rejects;
--     app/api/admin/campaigns/[id]/route.ts's BRAND_CONTROLLED_KEYS has no
--     approval entries) — an unconditional align can never stomp anything
--     legitimate.
--   postIntervalMin -> aligned to the master ONLY WHERE the master's value
--     IS NOT NULL AND the replica's own value is "never deliberately carried":
--     either NULL, or exactly 120 (the schema DB default,
--     prisma/schema.prisma postIntervalMin Int? @default(120)). The OLD join
--     writers never set postIntervalMin on a replica, so every real pre-fix
--     brand replica holds the non-null DB default 120 — an IS NULL-only guard
--     would have been a NO-OP on all production-shaped rows (codex delta-gate
--     P1, CONFIRMED). Using "NULL OR 120" as the "never deliberately carried"
--     heuristic makes the backfill actually align production rows while still
--     preserving a DELIBERATE admin override of any OTHER value (an admin PATCH
--     already propagates admin-edit -> replica via BRAND_CONTROLLED_KEYS), so a
--     non-null, non-120 replica value survives untouched even under a
--     brand-sponsored master.
--     ACCEPTED RESIDUAL (owner-approved, codex P1 disposition): a DELIBERATE
--     admin per-replica override of EXACTLY 120 under a non-120 master is
--     indistinguishable from the untouched default, so it gets aligned to the
--     master's cadence. Brand rules travel; the admin can simply re-set the
--     replica's cadence after the backfill. This is the sole false-positive of
--     the 120 heuristic and is intentional.
--
--   ULTRA-OWNER CADENCE SKIP — TOTAL, BOTH DIRECTIONS (codex delta-gate r3,
--     CONFIRMED; supersedes the r2 shortening-only skip): the postIntervalMin
--     alignment is capacity-blind, but the live admin edit path is NOT — PATCH
--     /api/admin/campaigns/[id] (app/api/admin/campaigns/[id]/route.ts:388-430)
--     guards EVERY postIntervalMin change (in BOTH directions) with a VA-capacity
--     preflight (checkVaCapacity) for campaigns whose OWNER is on the
--     ULTRA-managed plan (lib/ultra/managed.ts ULTRA_MANAGED_PLAN = "ULTRA"; the
--     guard's own predicate is `user: { plan: ULTRA_MANAGED_PLAN }` keyed on the
--     campaign's OWNER, i.e. Campaign.userId -> User.plan). The r2 skip assumed
--     LENGTHENING was capacity-neutral; the r3 delta-gate DISPROVED that:
--     capacityGuard phaseFeasible is slot-PLACEMENT feasibility, not a simple
--     post-count check — LENGTHENING a cadence (e.g. 120 -> 240) MOVES slots and
--     can collide on a mixed-interval ULTRA roster, exactly like shortening can.
--     Both directions are therefore capacity-relevant, and both are guarded by
--     the admin PATCH. This backfill runs NO capacity check, so it must perform
--     NEITHER direction. Therefore the alignment SKIPS the cadence change for ANY
--     row whose replica OWNER (replica.userId -> owner."plan") is 'ULTRA'
--     (mirrors route.ts's checkVaCapacity gate exactly). requireApproval /
--     approvalMode alignment stays UNCONDITIONAL for all brand rows including
--     ULTRA — approval mode has NO slot-placement semantics, so there is no
--     VA-capacity coupling to guard.
--     CONSEQUENCE (owner-approved): an ULTRA-owned replica's cadence is NEVER
--     touched by this migration in EITHER direction. Every ULTRA cadence change
--     must instead go through the admin PATCH path that runs checkVaCapacity
--     (route.ts:388-430); until an admin does that, ULTRA rows keep their CURRENT
--     cadence (status quo — no regression). Brand-floor and capacity safety are
--     both preserved: the backfill never silently violates VA capacity. The owner
--     plan is resolved with a CORRELATED SUBQUERY (SELECT plan FROM "User" WHERE
--     id = replica.userId) rather than a FROM-list JOIN, because Postgres
--     UPDATE ... FROM cannot reference the UPDATE target (replica) inside a FROM
--     join's ON clause. The subquery is wrapped in COALESCE(... = 'ULTRA', false)
--     so it is fail-OPEN on the alignment: if a replica's userId somehow did not
--     resolve to a User (impossible — Campaign.userId is a required FK), the ULTRA
--     skip does not fire and the row aligns exactly as the non-ULTRA logic would.
--     Approval-field alignment (unconditional SET) is untouched by this
--     cadence-only skip.
--
-- Never touches: standalone replicas (master.brandId IS NULL) or
-- COMMUNITY-org replicas (brand.orgType = 'COMMUNITY') — both fail the JOIN/
-- WHERE and are excluded from the UPDATE entirely (proof:
-- scripts/backfill-brand-approval-carry-proof.ts, local docker Postgres).

UPDATE "Campaign" AS replica
SET
  "requireApproval" = master."requireApproval",
  "approvalMode" = master."approvalMode",
  "postIntervalMin" = CASE
    WHEN master."postIntervalMin" IS NOT NULL
         AND (replica."postIntervalMin" IS NULL OR replica."postIntervalMin" = 120)
         -- ULTRA-owner cadence skip (codex r3 delta-gate, CONFIRMED): NEVER touch
         -- an ULTRA-managed creator's cadence in EITHER direction. Lengthening is
         -- NOT capacity-neutral either — capacityGuard phaseFeasible is slot-
         -- PLACEMENT feasibility, so lengthening 120->240 moves slots and can
         -- collide on a mixed-interval ULTRA roster. The live admin PATCH
         -- (app/api/admin/campaigns/[id]/route.ts:388-430) guards EVERY
         -- postIntervalMin change for ULTRA-managed owners in BOTH directions via
         -- checkVaCapacity; this backfill runs no such preflight, so it excludes
         -- ALL ULTRA cadence changes and leaves ULTRA rows at their current
         -- cadence (status quo) until an admin runs the real capacity check.
         -- Correlated subquery (not a FROM join) because Postgres UPDATE ... FROM
         -- cannot reference the target `replica` in a FROM-list ON clause;
         -- COALESCE(..., false) makes it fail-OPEN (align) if the owner is
         -- somehow unresolved.
         AND NOT COALESCE(
           (SELECT owner."plan" FROM "User" AS owner WHERE owner."id" = replica."userId") = 'ULTRA',
           false
         )
      THEN master."postIntervalMin"
    ELSE replica."postIntervalMin"
  END
FROM "Campaign" AS master
INNER JOIN "User" AS brand ON brand."id" = master."brandId"
WHERE replica."masterCampaignId" = master."id"
  AND master."brandId" IS NOT NULL
  AND brand."orgType" <> 'COMMUNITY';
