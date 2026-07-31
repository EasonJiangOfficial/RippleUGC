/**
 * The ONE shared rule for "does this popular creator already have a niche
 * a human is entitled to keep" — imported by BOTH the single-row campaign
 * assign (`setCreatorPopular`, lib/inspiration/popular-creators.ts) and the
 * bulk "assign derived campaigns" classifier
 * (`classifyBulkAssignCandidates`, app/admin/components/AdminInspirationTab.tsx).
 *
 * Bug #112: the single-row path had NO version of this check at all, so
 * picking a campaign from the per-row "Assign to campaign…" select
 * unconditionally overwrote `popularNicheId` with the campaign's niche —
 * clobbering a niche the admin had picked by hand. The bulk path (#1136) DID
 * have a check like this once, but it was a second, independent
 * implementation living inline in the .tsx file — exactly the kind of
 * duplication that let the two paths drift apart and disagree (see #1151,
 * which changed the server's behavior without anyone touching the bulk
 * classifier, and the bulk classifier's own skip-reason copy going stale as
 * a result). Both call sites now import this one function so they cannot
 * independently redefine what "manually set" means again.
 *
 * Deliberately coarse, matching the fill-if-null convention already used
 * throughout this area (see `derivedNicheId` in listCreatorsForAdmin,
 * scripts/assign-popular-creator-campaigns.ts's `nicheAlreadySet`): there is
 * no separate provenance column distinguishing "the admin typed this in" from
 * "a prior campaign assignment filled this in" — ANY non-null
 * `popularNicheId` counts as set and wins. A creator with no niche at all
 * (`null`) is the only case campaign-assign is allowed to fill.
 */
export function hasManuallySetNiche(
  popularNicheId: string | null | undefined,
): boolean {
  return popularNicheId != null;
}
