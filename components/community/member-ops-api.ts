/**
 * The org-scoped API prefix the leader "member ops" cards fetch from.
 *
 * The four cards behind {@link CreatorMemberOpsCard} (roadmap progress,
 * personal to-dos, weekly goals, personal info/notes) are rendered on BOTH the
 * community leader's creator-detail page AND the brand leader's — the two
 * pages are otherwise near-identical twins, and the owner's standing rule is
 * that a feature present on one side should be present on the other unless it
 * is genuinely side-specific (money is brand-only; membership/opportunities is
 * community-only — leader member-ops is neither).
 *
 * Each side has its OWN route family under its OWN auth guard
 * (`requireCommunityLeader` vs `requireBrandSession`), so the cards take the
 * prefix explicitly rather than defaulting: a missing prop must be a type
 * error, never a silent cross-org fetch from the wrong surface.
 */
export type MemberOpsApiPrefix =
  | "/api/community/creators"
  | "/api/brand/creators";
