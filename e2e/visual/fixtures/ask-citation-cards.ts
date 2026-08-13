/**
 * Fixtures for the Ask citation-card harness (`/review/harness/ask-citation-cards`).
 *
 * Exists for the 2026-07-29 creator-card change: the card now renders the
 * creator's CAMPAIGN attachment alongside the niche chip, because the owner's
 * report had a "Gambling" creator sitting in a Phrasly answer with nothing on
 * screen contradicting it. The states below are chosen to stress that row:
 * niche + campaign, niche only, campaign only, neither, and a campaign name
 * long enough to prove the chip row truncates instead of blowing the card out.
 */
import type { AskCitation } from "@/lib/inspiration/ask";

export const ASK_CITATION_CARDS: AskCitation[] = [
  {
    kind: "creator",
    index: 1,
    creatorId: "c1",
    platform: "TIKTOK",
    username: "phrasly_yaz",
    displayName: "Phrasly_yaz",
    profilePicUrl: null,
    followerCount: 1589,
    videoCount: 148,
    nicheName: "Study",
    campaignName: "Phrasly",
  },
  {
    kind: "creator",
    index: 2,
    creatorId: "c2",
    platform: "INSTAGRAM",
    username: "savstudies",
    displayName: "Sav Studies",
    profilePicUrl: null,
    followerCount: 16343,
    videoCount: 157,
    nicheName: "Study",
    // Long name — the truncation case.
    campaignName: "Phrasly Q3 Back-To-School Push (Northern Hemisphere)",
  },
  {
    // Niche only — the pre-change shape, which must still render unchanged.
    kind: "creator",
    index: 3,
    creatorId: "c3",
    platform: "INSTAGRAM",
    username: "alfonsostudy",
    displayName: null,
    profilePicUrl: null,
    followerCount: 10733,
    videoCount: 50,
    nicheName: "Study",
    campaignName: null,
  },
  {
    // Campaign but no niche.
    kind: "creator",
    index: 4,
    creatorId: "c4",
    platform: "TIKTOK",
    username: "duststudies",
    displayName: "Dust Studies",
    profilePicUrl: null,
    followerCount: 3490,
    videoCount: 17,
    nicheName: null,
    campaignName: "Phrasly",
  },
  {
    // Neither — the row must collapse entirely, leaving no dead gap.
    kind: "creator",
    index: 5,
    creatorId: "c5",
    platform: "YOUTUBE",
    username: "writingwitheason",
    displayName: null,
    profilePicUrl: null,
    followerCount: null,
    videoCount: 166,
    nicheName: null,
    campaignName: null,
  },
  {
    // A video card alongside, so relative card heights are visible.
    kind: "video",
    index: 6,
    trendVideoId: "v1",
    postUrl: "https://www.tiktok.com/@wendy.studying/video/1",
    platform: "TIKTOK",
    creatorHandle: "wendy.studying",
    hook: "POV: you finally found a study method that sticks",
    format: "POV hook",
    thumbnailUrl: null,
    viewCount: 907_400,
    likeCount: 42_100,
    source: "TREND_VIDEO",
  },
  {
    kind: "format",
    index: 7,
    formatId: "f1",
    name: "Talking-head explainer",
    description:
      "Face to camera, one idea per clip, hard cut every 2-3 seconds with burned-in captions.",
    nicheNames: ["Study", "Productivity"],
    exampleCount: 3,
    exampleVideos: [],
  },
];
