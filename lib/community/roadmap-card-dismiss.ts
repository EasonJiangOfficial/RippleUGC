/**
 * localStorage key for a community/brand roadmap card's dismissal.
 *
 * Shared by RoadmapNextUpCard (writes/reads it per card) and
 * CreatorWorkspaceHub (hides the whole Roadmap tab when every card is
 * dismissed or absent) — the two must agree on what "visible" means.
 * Lives in lib/ so component-level test mocks can't sever the contract.
 */
export const roadmapCardDismissKey = (communityId: string) =>
  `ripple:roadmapCardDismissed:${communityId}`;
